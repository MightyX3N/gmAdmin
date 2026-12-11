import { portFree } from '@lib/host/portFree';
import crypto from 'node:crypto';
import { all, one, run, tx } from './db';
import { checkVariable, getGame, parseGameVariables, type GameRow, type GameVariable } from './games';
import { watchInstall, clearInstallLog } from './installWatch';
import { loadServerFull, wingsRequest, WingsError, type NodeRow, type ServerRow } from './wings';
import { emitEvent } from './webhooks';
import { logActivity } from './activity';
import { recipeFitsGame, type Recipe } from './recipes';
import { checkPoolStart, checkRoomForOne, hasClass, withPool, classOfNode } from './pools';

/**
 * Servers and the account pools.
 * Pool rule: RAM and CPU count only while a server is running; storage and ports always count.
 */
export class UserError extends Error { }

export type UserRow = {
    id: number;
    uuid: string;
    username: string;
    email: string;
    password_hash: string;
    is_admin: number;
    limit_memory: number | null;
    limit_disk: number | null;
    limit_cpu: number | null;
    limit_ports: number | null;
    can_create: number;
    external_id: string | null;
    created_at: number;
};

const RUNNING_STATES = ['starting', 'running', 'stopping'];
const runningSql = `state IN (${RUNNING_STATES.map((s) => `'${s}'`).join(',')})`;

/**
 * What one of an account's pools has in use: its servers and apps (apps always run).
 * poolId null is the main pool: what is in it, plus what was moved from it into a test pool (that keeps its place
 * here, at the size it had: main_*). Another pool counts what is in it. The host's own servers count nowhere.
 */
export const getPoolUsage = (userId: number, excludeServerId = 0, excludeAppId = 0, poolId: number | null = null) => {
    const inPool = poolId === null ? '(pool_id IS NULL OR main_memory IS NOT NULL)' : 'pool_id = ?';
    const col = (c: string) => poolId === null ? `CASE WHEN pool_id IS NULL THEN ${c} ELSE main_${c} END` : c;
    const args = poolId === null ? [] : [poolId];
    const row = one<any>(`SELECT
            COALESCE(SUM(CASE WHEN ${runningSql} THEN ${col('memory')} ELSE 0 END), 0) AS memory,
            COALESCE(SUM(CASE WHEN ${runningSql} THEN ${col('cpu')} ELSE 0 END), 0) AS cpu,
            COALESCE(SUM(${col('disk')}), 0) AS disk,
            COUNT(*) AS servers
        FROM servers WHERE owner_id = ? AND host_owned = 0 AND id != ? AND ${inPool}`, userId, excludeServerId, ...args);
    const apps = one<any>(`SELECT COALESCE(SUM(${col('memory')}), 0) AS memory, COALESCE(SUM(${col('cpu')}), 0) AS cpu, COALESCE(SUM(${col('disk')}), 0) AS disk,
            COUNT(*) AS n
        FROM apps WHERE owner_id = ? AND host_owned = 0 AND id != ? AND ${inPool}`, userId, excludeAppId, ...args);
    const ports = one<any>(`SELECT COUNT(*) AS n FROM allocations a JOIN servers s ON s.id = a.server_id
        WHERE s.owner_id = ? AND s.host_owned = 0 AND s.id != ? AND ${inPool.replace(/pool_id|main_memory/g, (m) => 's.' + m)}`, userId, excludeServerId, ...args)?.n ?? 0;
    return {
        memory: (row.memory + apps.memory) as number, cpu: (row.cpu + apps.cpu) as number, disk: (row.disk + apps.disk) as number,
        ports: ports as number, servers: row.servers as number, items: (row.servers + apps.n) as number,
    };
};

export const getPool = (account: UserRow, poolId: number | null = null) => {
    const user = withPool(account, poolId);
    const used = getPoolUsage(user.id, 0, 0, poolId);
    return {
        limits: { memory: user.limit_memory, disk: user.limit_disk, cpu: user.limit_cpu, ports: user.limit_ports, servers: user.limit_servers },
        used,
    };
};

const nodeUsage = (nodeId: number, excludeServerId = 0) => one<any>(`SELECT
        COALESCE(SUM(CASE WHEN ${runningSql} THEN memory ELSE 0 END), 0) AS memory,
        COALESCE(SUM(disk), 0) AS disk
    FROM servers WHERE node_id = ? AND id != ?`, nodeId, excludeServerId);

const fmtMb = (mb: number) => mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`;

/**
 * The minimums of a game: what its docs state or the host set. null: nobody knows it (no made-up number)
 */
export const gameMinimums = (game: GameRow) => ({
    memory: game.min_memory ?? null,
    disk: game.min_disk ?? null,
    cpu: game.min_cpu ?? 0,
});
/** Below this nothing runs at all (Wings needs some RAM and storage to start a container) */
const FLOOR = { memory: 64, disk: 64 };

type SizeInput = { memory: number, disk: number, cpu: number };
const checkSize = (game: GameRow, size: SizeInput) => {
    const min = gameMinimums(game);
    for (const key of ['memory', 'disk', 'cpu'] as const) {
        if (!Number.isInteger(size[key]) || size[key] < 0) throw new UserError(`Invalid ${key}.`);
    }
    if (min.memory !== null && size.memory < min.memory) throw new UserError(`${game.name} needs at least ${fmtMb(min.memory)} of RAM.`);
    if (min.disk !== null && size.disk < min.disk) throw new UserError(`${game.name} needs at least ${fmtMb(min.disk)} of storage.`);
    if (size.memory < FLOOR.memory) throw new UserError(`A server needs at least ${FLOOR.memory} MB of RAM.`);
    if (size.disk < FLOOR.disk) throw new UserError(`A server needs at least ${FLOOR.disk} MB of storage.`);
    if (min.cpu && (size.cpu === 0 ? false : size.cpu < min.cpu)) throw new UserError(`${game.name} needs at least ${min.cpu}% CPU.`);
};

/**
 * Checks the storage and ports a server takes from its owner's pool (these always count)
 */
const checkStoragePool = (account: UserRow, size: SizeInput, ports: number, excludeServerId = 0, poolId: number | null = null) => {
    const user = withPool(account, poolId);
    if (!excludeServerId) checkRoomForOne(account, poolId);
    const used = getPoolUsage(user.id, excludeServerId, 0, poolId);
    if (user.limit_disk !== null && used.disk + size.disk > user.limit_disk) {
        const left = Math.max(0, user.limit_disk - used.disk);
        throw new UserError(`Not enough storage left: ${fmtMb(left)} free of ${fmtMb(user.limit_disk)}.`);
    }
    if (user.limit_ports !== null && used.ports + ports > user.limit_ports) {
        throw new UserError(`Not enough ports left: ${Math.max(0, user.limit_ports - used.ports)} free of ${user.limit_ports}.`);
    }
    if (user.limit_memory !== null && size.memory > user.limit_memory) {
        throw new UserError(`That's more RAM than your account has (${fmtMb(user.limit_memory)}).`);
    }
    if (user.limit_cpu !== null) {
        if (size.cpu === 0) throw new UserError(`Choose a CPU limit (your account has ${user.limit_cpu}%).`);
        if (size.cpu > user.limit_cpu) throw new UserError(`That's more CPU than your account has (${user.limit_cpu}%).`);
    }
};

/**
 * Checks there's RAM and CPU left in the pool (and on the node) to start a server
 */
export const checkCanStart = (server: ServerRow) => {
    if (server.host_owned) return checkNodeRoom(server);
    const poolId = server.pool_id ?? null;
    const user = withPool(one<UserRow>('SELECT * FROM users WHERE id = ?', server.owner_id)!, poolId);
    checkPoolStart(server);
    const used = getPoolUsage(user.id, server.id, 0, poolId);
    if (user.limit_memory !== null && used.memory + server.memory > user.limit_memory) {
        const free = Math.max(0, user.limit_memory - used.memory);
        throw new UserError(`Not enough RAM free to start this server: it needs ${fmtMb(server.memory)}, and ${fmtMb(free)} of your ${fmtMb(user.limit_memory)} is free. Stop another server first.`);
    }
    if (user.limit_cpu !== null && used.cpu + server.cpu > user.limit_cpu) {
        throw new UserError(`Not enough CPU free to start this server: it needs ${server.cpu}%, and ${Math.max(0, user.limit_cpu - used.cpu)}% of your ${user.limit_cpu}% is free. Stop another server first.`);
    }
    checkNodeRoom(server);
};
/** Whether the machine a server is on has the RAM to start it */
const checkNodeRoom = (server: ServerRow) => {
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', server.node_id)!;
    const nodeUsed = nodeUsage(node.id, server.id);
    if (nodeUsed.memory + server.memory > node.memory) {
        throw new UserError(`The machine this server is on is full right now. Try again later, or ask the host.`);
    }
};

const parseEnv = (game: GameRow, input: Record<string, unknown> | undefined, previous: Record<string, string>, isAdmin: boolean) => {
    const vars: GameVariable[] = parseGameVariables(game.variables);
    const out: Record<string, string> = {};
    for (const v of vars) {
        const given = input?.[v.env];
        const canSet = isAdmin || (v.userEditable && v.userViewable);
        let value = previous[v.env] ?? v.default;
        if (given !== undefined && given !== null && canSet) value = String(given);
        const problem = checkVariable(v, value);
        if (problem) throw new UserError(problem);
        out[v.env] = value;
    }
    return out;
};

/**
 * Picks the node with the most free storage that has enough free ports.
 * groupId: only nodes in that node class.
 */
export const pickNode = (disk: number, ports: number, wantNodeId?: number, opts: { ownerId?: number, groupId?: number | null, excludeNodeId?: number } = {}) => {
    let nodes = all<NodeRow>(wantNodeId ? 'SELECT * FROM nodes WHERE id = ?' : 'SELECT * FROM nodes WHERE accepts_new = 1', ...(wantNodeId ? [wantNodeId] : []));
    if (!wantNodeId && opts.groupId) nodes = nodes.filter((n) => n.group_id === opts.groupId);
    if (opts.excludeNodeId) nodes = nodes.filter((n) => n.id !== opts.excludeNodeId);
    const candidates = nodes.map((node) => {
        //nodes with automatic ports always have some
        const free = node.auto_ports ? Infinity
            : one<any>('SELECT COUNT(*) AS n FROM allocations WHERE node_id = ? AND server_id IS NULL', node.id).n as number;
        const usedDisk = nodeUsage(node.id).disk as number;
        return { node, freePorts: free, freeDisk: node.disk - usedDisk };
    }).filter((c) => c.freePorts >= ports && c.freeDisk >= disk);
    candidates.sort((a, b) => b.freeDisk - a.freeDisk);
    if (!candidates.length) {
        throw new UserError(nodes.length
            ? 'There is no room for a new server right now (no machine has enough free storage and ports). Ask the host.'
            : 'The host has not added any machines (nodes) yet.');
    }
    return candidates[0].node;
};

//MARK: Ports
/** Where automatic ports start: the port most clients try first for that game, else the common Source/Steam one */
const firstPortFor = (game: GameRow) => /minecraft/i.test(game.category) && !/bedrock|nukkit|pocketmine|gomint/i.test(game.name) ? 25565 : 27015;

/**
 * Free ports for a new server on a node with automatic ports: next to each other where possible, not used by
 * any server gmAdmin has there, and on this machine also free right now (on other machines gmAdmin knows its own servers)
 */
export const pickFreePorts = async (node: NodeRow, count: number, game: GameRow, extraTaken: number[] = []) => {
    const taken = new Set([
        ...all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ? AND server_id IS NOT NULL', node.id).map((a) => a.port),
        node.daemon_port, node.sftp_port, ...extraTaken,
    ]);
    const isFree = async (port: number) => !taken.has(port) && (!node.local || await portFree(port));
    for (let start = firstPortFor(game); start + count - 1 < 65535; start++) {
        let ok = true;
        for (let i = 0; i < count && ok; i++) ok = await isFree(start + i);
        if (ok) return Array.from({ length: count }, (_, i) => start + i);
    }
    throw new UserError('No free ports were found on that machine.');
};

/** A server's ports go back to the node (on nodes with automatic ports they are simply gone) */
const releasePorts = (server: ServerRow) => {
    const node = getNode(server.node_id);
    if (node?.auto_ports) run('DELETE FROM allocations WHERE server_id = ?', server.id);
    else run('UPDATE allocations SET server_id = NULL WHERE server_id = ?', server.id);
};

/** Gives a server other ports (on its node): its node settings, or a port something else turned out to use */
export const setServerPorts = (server: ServerRow, ports: number[]) => {
    const node = getNode(server.node_id)!;
    tx(() => {
        for (const port of ports) {
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError(`Invalid port ${port}.`);
            const row = one<{ server_id: number | null }>('SELECT server_id FROM allocations WHERE node_id = ? AND port = ?', node.id, port);
            if (row?.server_id && row.server_id !== server.id) throw new UserError(`Port ${port} is used by another server.`);
            if (!row && !node.auto_ports) throw new UserError(`Port ${port} is not one of this node's ports.`);
        }
        releasePorts(server);
        for (const port of ports) {
            run('INSERT OR IGNORE INTO allocations (node_id, ip, port) VALUES (?, ?, ?)', node.id, '0.0.0.0', port);
            run('UPDATE allocations SET server_id = ? WHERE node_id = ? AND port = ?', server.id, node.id, port);
        }
    });
};

export type CreateInput = {
    name: string;
    gameId: number;
    memory: number;
    disk: number;
    cpu: number;
    image?: string;
    environment?: Record<string, unknown>;
    nodeId?: number;
    externalId?: string;
    startOnCompletion?: boolean;
    /** Made with a recipe: its settings are the starting point, its tasks run after the install */
    recipe?: Recipe;
    /** The node class it goes on (a node group the owner has: pools.ts); none: the owner's first */
    classId?: number | null;
    /** The folders its recipe gives it (sharedFolders.ts), already checked */
    folders?: unknown[];
    /** It has to go on this machine: a shared folder it gets is there */
    mustNode?: number;
    /** One of the owner's extra pools (extraPools.ts); none: its main pool */
    poolId?: number | null;
    /** One of the host's own servers (Host area → Host servers): in no pool, any node */
    hostOwned?: boolean;
};

export const createServer = async (owner: UserRow, input: CreateInput, actor: { user?: UserRow, isAdmin: boolean, ip?: string }) => {
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 64) throw new UserError('Give the server a name (up to 64 characters).');
    const game = getGame(Number(input.gameId));
    if (!game || (!game.enabled && !actor.isAdmin)) throw new UserError('That game is not available.');
    if (!actor.isAdmin && !owner.can_create) throw new UserError('Your account can\'t create servers. Ask the host.');
    const size = { memory: Number(input.memory), disk: Number(input.disk), cpu: Number(input.cpu ?? 0) };
    checkSize(game, size);
    const images: Record<string, string> = JSON.parse(game.docker_images);
    const imageList = Object.values(images);
    const image = input.image && imageList.includes(input.image) ? input.image : imageList[0];
    if (input.recipe && !recipeFitsGame(input.recipe, game)) throw new UserError(`The recipe "${input.recipe.name}" is for another game.`);
    const env = parseEnv(game, input.environment, input.recipe?.variables ?? {}, actor.isAdmin);
    //only the game's own ports: gmAdmin itself manages the server, no extra port for a panel
    const ports = Math.max(1, game.ports_needed);
    const totalPorts = ports;

    //its node class: the one picked (the account must have it), else the first one the account has
    const wantedNode = input.nodeId ? getNode(input.nodeId) : undefined;
    if (input.nodeId && (!wantedNode || !actor.isAdmin)) throw new UserError('Only the host picks the machine of a server.');
    const must = input.mustNode ? getNode(input.mustNode) : undefined;
    if (input.mustNode && !must) throw new UserError('The machine of its shared folder isn\'t there any more.');
    if (input.hostOwned && !actor.isAdmin) throw new UserError('Only the host makes host servers.');
    const poolId = input.hostOwned ? null : input.poolId ?? null;
    //a pool the host gave can come with its own node class
    const poolClass = poolId !== null ? one<{ group_id: number | null }>('SELECT group_id FROM pools WHERE id = ? AND user_id = ?', poolId, owner.id)?.group_id ?? null : null;
    let classId: number | null = input.classId ?? poolClass;
    if (input.hostOwned) classId = input.classId ?? null;
    else if (classId !== null && classId !== poolClass && !hasClass(owner, classId)) throw new UserError('You don\'t have those nodes. Get them in Credits & billing first.');
    if (must) {
        const c = classOfNode(must);
        if (c && !hasClass(owner, c.id)) throw new UserError(`Its shared folder is on ${must.local ? 'this machine' : must.name}, a ${c.name} node, which you don't have.`);
    }
    if (classId === null && !actor.isAdmin && !must && !input.hostOwned) {
        const { classesOf } = await import('./pools');
        classId = classesOf(owner).find((c) => all('SELECT id FROM nodes WHERE group_id = ? AND accepts_new = 1 LIMIT 1', c.id).length)?.id ?? null;
    }
    const chosen = must ? pickNode(size.disk, totalPorts, must.id, { ownerId: owner.id })
        : wantedNode ? pickNode(size.disk, totalPorts, wantedNode.id, { ownerId: owner.id })
            : pickNode(size.disk, totalPorts, undefined, { ownerId: owner.id, groupId: classId });
    const autoPorts = chosen.auto_ports ? await pickFreePorts(chosen, totalPorts, game) : null;

    //Reserve everything in one transaction so two requests can't take the same pool or ports
    const server = tx(() => {
        if (!input.hostOwned) checkStoragePool(owner, size, ports, 0, poolId);
        if (input.externalId && one('SELECT id FROM servers WHERE external_id = ?', input.externalId)) {
            throw new UserError('A server with that external id already exists.');
        }
        const node = chosen;
        if (autoPorts) {
            const taken = new Set(all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ? AND server_id IS NOT NULL', node.id).map((a) => a.port));
            if (autoPorts.some((p) => taken.has(p))) throw new UserError('Another server just took that port. Try again.');
        }
        if (size.memory > node.memory) throw new UserError('That is more RAM than any machine has.');
        const uuid = crypto.randomUUID();
        const res = run(`INSERT INTO servers (uuid, name, owner_id, node_id, game_id, memory, disk, cpu, image, startup,
            environment, status, state, external_id, recipe, subscription_id, folders, pool_id, host_owned, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'installing', 'offline', ?, ?, ?, ?, ?, ?, ?)`,
        uuid, name, owner.id, node.id, game.id, size.memory, size.disk, size.cpu, image, game.startup,
        JSON.stringify(env), input.externalId ?? null,
        input.recipe ? JSON.stringify({ id: input.recipe.id, name: input.recipe.name, tasks: input.recipe.tasks, workshop: input.recipe.workshop }) : null,
        null, JSON.stringify(input.folders ?? []), poolId, input.hostOwned ? 1 : 0, Date.now());
        const serverId = Number(res.lastInsertRowid);
        if (autoPorts) {
            for (const port of autoPorts) {
                run('INSERT OR IGNORE INTO allocations (node_id, ip, port) VALUES (?, ?, ?)', node.id, '0.0.0.0', port);
                run('UPDATE allocations SET server_id = ? WHERE node_id = ? AND port = ?', serverId, node.id, port);
            }
        } else {
            const free = all<{ id: number, port: number }>('SELECT id, port FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port LIMIT ?', node.id, totalPorts);
            for (const a of free) run('UPDATE allocations SET server_id = ? WHERE id = ?', serverId, a.id);
        }
        return { ...one<ServerRow>('SELECT * FROM servers WHERE id = ?', serverId)!, node };
    });

    //Tell Wings to create and install it
    try {
        await wingsRequest(server.node, 'POST', '/api/servers', { uuid: server.uuid, start_on_completion: false });
        //the caller (createHostedServer) follows the install and starts it through gmAdmin
    } catch (error) {
        //roll back so the pool isn't used by a server that doesn't exist
        tx(() => {
            releasePorts(server);
            run('DELETE FROM servers WHERE id = ?', server.id);
        });
        throw error;
    }
    logActivity({ userId: actor.user?.id, serverId: server.id, event: 'server:create', details: `${name} (${game.name})`, ip: actor.ip });
    emitEvent('server.created', serverPublic(server.id));
    return server;
};

export const getServer = (id: number) => one<ServerRow>('SELECT * FROM servers WHERE id = ?', id);
export const getServerByUuid = (uuid: string) => one<ServerRow>('SELECT * FROM servers WHERE uuid = ?', uuid);
export const getNode = (id: number) => one<NodeRow>('SELECT * FROM nodes WHERE id = ?', id);

export const serverPublic = (id: number) => {
    const s = getServer(id);
    if (!s) return null;
    const game = getGame(s.game_id);
    const node = getNode(s.node_id);
    const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', s.owner_id);
    const allocations = all<{ ip: string, port: number }>('SELECT ip, port FROM allocations WHERE server_id = ? ORDER BY id', s.id);
    const vars: GameVariable[] = game ? parseGameVariables(game.variables) : [];
    const env = JSON.parse(s.environment || '{}');
    return {
        id: s.id,
        uuid: s.uuid,
        name: s.name,
        status: s.status,
        state: s.state,
        memory: s.memory,
        disk: s.disk,
        cpu: s.cpu,
        image: s.image,
        externalId: s.external_id,
        createdAt: s.created_at,
        game: game ? { id: game.id, name: game.name, category: game.category } : null,
        node: node ? { id: node.id, name: node.name } : null,
        owner: owner ? { id: owner.id, username: owner.username } : null,
        address: allocations[0]
            ? `${allocations[0].ip === '0.0.0.0' ? (node?.public_ip !== '0.0.0.0' ? node?.public_ip : node?.fqdn) : allocations[0].ip}:${allocations[0].port}`
            : null,
        ports: allocations.map((a) => a.port),
        variables: vars.filter((v) => v.userViewable).map((v) => ({ ...v, value: env[v.env] ?? v.default })),
        gmServerId: s.gm_server_id,
    };
};

export const powerServer = async (server: ServerRow, action: 'start' | 'stop' | 'restart' | 'kill', actor: { user?: UserRow, ip?: string }) => {
    if (server.status === 'installing') throw new UserError('The server is still being installed.');
    if (server.status === 'install_failed') throw new UserError('The install failed. Reinstall the server first.');
    if (server.status === 'suspended') throw new UserError('This server is suspended.');
    if (action === 'start' || (action === 'restart' && !RUNNING_STATES.includes(server.state))) {
        checkCanStart(server);
        //count it as starting right away, so two quick starts can't both fit
        run('UPDATE servers SET state = ? WHERE id = ?', 'starting', server.id);
    }
    const node = getNode(server.node_id)!;
    try {
        await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/power`, { action });
    } catch (error) {
        if (action === 'start') run('UPDATE servers SET state = ? WHERE id = ?', server.state, server.id);
        throw error;
    }
    logActivity({ userId: actor.user?.id, serverId: server.id, event: `server:power.${action}`, ip: actor.ip });
};

export const updateServer = async (server: ServerRow, input: {
    name?: string, memory?: number, disk?: number, cpu?: number, environment?: Record<string, unknown>, image?: string,
}, actor: { user?: UserRow, isAdmin: boolean, ip?: string }) => {
    const game = getGame(server.game_id)!;
    const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', server.owner_id)!;
    const size = {
        memory: input.memory !== undefined ? Number(input.memory) : server.memory,
        disk: input.disk !== undefined ? Number(input.disk) : server.disk,
        cpu: input.cpu !== undefined ? Number(input.cpu) : server.cpu,
    };
    checkSize(game, size);
    const name = input.name !== undefined ? String(input.name).trim() : server.name;
    if (!name || name.length > 64) throw new UserError('Give the server a name (up to 64 characters).');
    const env = parseEnv(game, input.environment, JSON.parse(server.environment || '{}'), actor.isAdmin);
    const images = Object.values(JSON.parse(game.docker_images) as Record<string, string>);
    const image = input.image && (images.includes(input.image) || actor.isAdmin) ? input.image : server.image;
    tx(() => {
        const ports = one<any>('SELECT COUNT(*) AS n FROM allocations WHERE server_id = ?', server.id).n;
        if (!server.host_owned) checkStoragePool(owner, size, ports, server.id, server.pool_id ?? null);
        if (RUNNING_STATES.includes(server.state) && !server.host_owned) {
            const used = getPoolUsage(owner.id, server.id, 0, server.pool_id ?? null);
            const pool = withPool(owner, server.pool_id ?? null);
            if (pool.limit_memory !== null && used.memory + size.memory > pool.limit_memory) {
                throw new UserError('Not enough RAM free for that while the server is running. Stop it or another server first.');
            }
            if (pool.limit_cpu !== null && used.cpu + size.cpu > pool.limit_cpu) {
                throw new UserError('Not enough CPU free for that while the server is running.');
            }
        }
        const node = getNode(server.node_id)!;
        if (size.disk - server.disk > node.disk - nodeUsage(node.id).disk) throw new UserError('The machine this server is on has no room for more storage.');
        run('UPDATE servers SET name = ?, memory = ?, disk = ?, cpu = ?, environment = ?, image = ? WHERE id = ?',
            name, size.memory, size.disk, size.cpu, JSON.stringify(env), image, server.id);
    });
    //Wings picks up the new limits right away (and the rest on the next start)
    const node = getNode(server.node_id)!;
    await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/sync`, {}).catch(() => { });
    logActivity({ userId: actor.user?.id, serverId: server.id, event: 'server:update', ip: actor.ip });
    emitEvent('server.updated', serverPublic(server.id));
};

export const reinstallServer = async (server: ServerRow, actor: { user?: UserRow, ip?: string }, startAfter = false) => {
    const node = getNode(server.node_id)!;
    run('UPDATE servers SET status = ? WHERE id = ?', 'installing', server.id);
    try {
        await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/reinstall`, {});
        watchInstall(server.id, { fresh: true, startAfter });
    } catch (error) {
        run('UPDATE servers SET status = ? WHERE id = ?', server.status, server.id);
        throw error;
    }
    logActivity({ userId: actor.user?.id, serverId: server.id, event: 'server:reinstall', ip: actor.ip });
};

export const deleteServer = async (server: ServerRow, actor: { user?: UserRow, ip?: string }, force = false) => {
    const node = getNode(server.node_id)!;
    try {
        await wingsRequest(node, 'DELETE', `/api/servers/${server.uuid}`, undefined, 60_000);
    } catch (error) {
        //already gone on the node is fine
        if (!(error instanceof WingsError && error.status === 404) && !force) throw error;
    }
    const { dropServerFolders } = await import('./sharedFolders');
    await dropServerFolders(node, server as any);
    const pub = serverPublic(server.id);
    tx(() => {
        releasePorts(server);
        run('DELETE FROM servers WHERE id = ?', server.id);
        clearInstallLog(server.id);
    });
    logActivity({ userId: actor.user?.id, event: 'server:delete', details: server.name, ip: actor.ip });
    emitEvent('server.deleted', pub);
};

export const setSuspended = async (server: ServerRow, suspended: boolean, actor: { user?: UserRow, ip?: string }) => {
    if (suspended && server.status && server.status !== 'suspended') throw new UserError('Wait until the server is installed.');
    run('UPDATE servers SET status = ? WHERE id = ?', suspended ? 'suspended' : null, server.id);
    const node = getNode(server.node_id)!;
    await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/sync`, {}).catch(() => { });
    if (suspended) await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/power`, { action: 'kill' }).catch(() => { });
    logActivity({ userId: actor.user?.id, serverId: server.id, event: suspended ? 'server:suspend' : 'server:unsuspend', ip: actor.ip });
    emitEvent(suspended ? 'server.suspended' : 'server.unsuspended', serverPublic(server.id));
};

//Re-export for the routes
export { loadServerFull };
