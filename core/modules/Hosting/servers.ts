import { portFree } from '@lib/host/portFree';
import crypto from 'node:crypto';
import { all, one, run, tx } from './db';
import { checkVariable, getGame, parseGameVariables, type GameRow, type GameVariable } from './games';
import { watchInstall, clearInstallLog } from './installWatch';
import { loadServerFull, wingsRequest, WingsError, type NodeRow, type ServerRow } from './wings';
import { emitEvent } from './webhooks';
import { logActivity } from './activity';
import { recipeFitsGame, type Recipe } from './recipes';
import { checkRoom, getPool, pickNodePorts, pickPoolPorts, poolRuns, privatePort, type PoolRow } from './nodePools';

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
/** The pool a server or app of this account goes in: one of its own; the host may have servers in no pool */
export const poolFor = (owner: UserRow, poolId: number | null | undefined, isHost: boolean): PoolRow | null => {
    if (!poolId) {
        if (isHost && owner.is_admin) return null;
        throw new UserError('Pick one of your pools. No pool yet? Get one in the shop, or ask the host.');
    }
    const pool = getPool(Number(poolId));
    if (!pool || pool.user_id !== owner.id) throw new UserError('That pool isn\'t yours.');
    return pool;
};

/**
 * Checks there's RAM and CPU left in the pool (and on the node) to start a server
 */
export const checkCanStart = (server: ServerRow) => {
    if (server.host_owned || !server.pool_id) return checkNodeRoom(server);
    const pool = getPool(server.pool_id);
    if (!pool) return checkNodeRoom(server);
    if (pool.status === 'paused') throw new UserError(`${pool.label} is paused: its plan isn't paid. Pay it in Plans & billing.`);
    const used = getPoolUsageOf(pool.id, server.id);
    if (pool.memory !== null && used.memory + server.memory > pool.memory) {
        const free = Math.max(0, pool.memory - used.memory);
        throw new UserError(`Not enough memory free in ${pool.label} to start this server: it needs ${fmtMb(server.memory)}, and ${fmtMb(free)} of ${fmtMb(pool.memory)} is free. Stop another server first.`);
    }
    if (pool.cpu !== null && pool.cpu > 0 && server.cpu > 0 && used.cpu + server.cpu > pool.cpu) {
        throw new UserError(`Not enough CPU free in ${pool.label} to start this server: it needs ${server.cpu}%, and ${Math.max(0, pool.cpu - used.cpu)}% is free. Stop another server first.`);
    }
    checkNodeRoom(server);
};
const getPoolUsageOf = (poolId: number, excludeServerId: number) => {
    const row = one<any>(`SELECT COALESCE(SUM(CASE WHEN ${runningSql} THEN memory ELSE 0 END), 0) AS memory, COALESCE(SUM(CASE WHEN ${runningSql} THEN cpu ELSE 0 END), 0) AS cpu
        FROM servers WHERE pool_id = ? AND id != ?`, poolId, excludeServerId);
    const apps = one<any>('SELECT COALESCE(SUM(memory), 0) AS memory, COALESCE(SUM(cpu), 0) AS cpu FROM apps WHERE pool_id = ?', poolId);
    return { memory: row.memory + apps.memory as number, cpu: row.cpu + apps.cpu as number };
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
        const free = one<any>('SELECT COUNT(*) AS n FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL', node.id).n as number;
        const usedDisk = nodeUsage(node.id).disk as number;
        return { node, freePorts: free, freeDisk: node.disk - usedDisk };
    }).filter((c) => c.freePorts >= ports && c.freeDisk >= disk);
    candidates.sort((a, b) => b.freeDisk - a.freeDisk);
    if (!candidates.length) {
        throw new UserError(nodes.length
            ? 'There is no room for a new server right now: no machine has enough free storage and free ports (Nodes → Allocations).'
            : 'The host has not added any machines (nodes) yet.');
    }
    return candidates[0].node;
};

//MARK: Ports
/** The ports a game must have, from its Library settings (most games: none, any port works) */
export const gameFixedPorts = (game: GameRow): number[] => {
    try {
        const f = JSON.parse((game as any).fixed_ports || 'null');
        if (f?.kind === 'exact' && Array.isArray(f.ports)) return f.ports.map(Number).filter((p: number) => p > 0 && p < 65536);
    } catch { }
    return [];
};
/** A game that needs its ports next to each other (Valheim: 2456–2458) */
export const gameRowPorts = (game: GameRow) => {
    try { return JSON.parse((game as any).fixed_ports || 'null')?.kind === 'row'; } catch { return false; }
};
/** The groups a game is in, for plans that only run some games ("every Minecraft kind") */
export const gameGroups = (game: GameRow) => [String(game.category || '').toLowerCase()].filter(Boolean);

/** A server's ports go back to its pool (or the node, for the host's own servers) */
const releasePorts = (server: ServerRow) => {
    //its private ports were made for it: they go
    run('DELETE FROM allocations WHERE server_id = ? AND notes = \'private\'', server.id);
    run('UPDATE allocations SET server_id = NULL WHERE server_id = ?', server.id);
};

/** Gives a server other ports (on its node): its node settings, or a port something else turned out to use */
export const setServerPorts = (server: ServerRow, ports: number[]) => {
    const node = getNode(server.node_id)!;
    tx(() => {
        for (const port of ports) {
            if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError(`Invalid port ${port}.`);
            const row = one<{ server_id: number | null, app_id: number | null, pool_id: number | null }>('SELECT server_id, app_id, pool_id FROM allocations WHERE node_id = ? AND port = ?', node.id, port);
            if (!row) throw new UserError(`Port ${port} is not one of this node's allocations.`);
            if ((row.server_id && row.server_id !== server.id) || row.app_id) throw new UserError(`Port ${port} is used by another server.`);
            if ((row.pool_id ?? null) !== (server.pool_id ?? null)) throw new UserError(`Port ${port} isn't one of ${server.pool_id ? 'its pool\'s' : 'the node\'s free'} ports.`);
        }
        releasePorts(server);
        for (const port of ports) run('UPDATE allocations SET server_id = ? WHERE node_id = ? AND port = ?', server.id, node.id, port);
    });
};

/** A server's allocations by id (the first is its game port): each its pool's (or the node's, for the host's own), free or its own */
export const setServerAllocs = (server: ServerRow, ids: number[]) => {
    if (!ids.length) throw new UserError('The server needs its game port.');
    if (new Set(ids).size !== ids.length) throw new UserError('An allocation is in the list twice.');
    tx(() => {
        const rows = ids.map((id) => {
            const row = one<{ id: number, port: number, server_id: number | null, app_id: number | null, pool_id: number | null, node_id: number, notes: string }>('SELECT * FROM allocations WHERE id = ?', id);
            if (!row || row.node_id !== server.node_id) throw new UserError('That allocation isn\'t on this server\'s node.');
            if ((row.server_id && row.server_id !== server.id) || row.app_id) throw new UserError(`Port ${row.port} is used by something else.`);
            if ((row.pool_id ?? null) !== (server.pool_id ?? null)) throw new UserError(`Port ${row.port} isn't one of ${server.pool_id ? 'its pool\'s' : 'the node\'s free'} ports.`);
            return row;
        });
        //only public ports are changed here: a private port (inside the node) stays
        run('UPDATE allocations SET server_id = NULL WHERE server_id = ? AND (notes IS NULL OR notes != \'private\')', server.id);
        for (const r of rows) run('UPDATE allocations SET server_id = ? WHERE id = ?', server.id, r.id);
        //the first is the primary, and a server's allocations are read in id order: the rows (all of the same pool and
        //node) swap their IP, port and notes so the lowest id holds the primary
        const ordered = [...rows].map((r) => r.id).sort((a, b) => a - b);
        const values = rows.map((r) => one<{ ip: string, port: number, notes: string | null }>('SELECT ip, port, notes FROM allocations WHERE id = ?', r.id)!);
        if (ordered.some((id, i) => id !== rows[i].id)) {
            for (const id of ordered) run('UPDATE allocations SET port = -id WHERE id = ?', id);
            ordered.forEach((id, i) => run('UPDATE allocations SET ip = ?, port = ?, notes = ? WHERE id = ?', values[i].ip, values[i].port, values[i].notes, id));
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
    /** Ports picked from its pool (allocation ids); the rest are its pool's next free ones */
    ports?: number[];
    /** On its pool's own IP (a game that needs its normal port) */
    ownIp?: boolean;
    /** Only reachable inside the node, on this address (a pool recipe's backend): a private port, not one of the pool's */
    privateAddress?: string;
    /** The folders its recipe gives it (sharedFolders.ts), already checked */
    folders?: unknown[];
    /** It has to go on this machine: a shared folder it gets is there */
    mustNode?: number;
    /** The owner's pool it goes in (nodePools.ts); none only for the host's own servers */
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

    //its pool (one per node): the server goes on the pool's node and takes the pool's ports.
    //The host's own servers (and the host account's) are in no pool and take the node's free ports.
    const wantedNode = input.nodeId ? getNode(input.nodeId) : undefined;
    if (input.nodeId && (!wantedNode || !actor.isAdmin)) throw new UserError('Only the host picks the machine of a server.');
    const must = input.mustNode ? getNode(input.mustNode) : undefined;
    if (input.mustNode && !must) throw new UserError('The machine of its shared folder isn\'t there any more.');
    if (input.hostOwned && !actor.isAdmin) throw new UserError('Only the host makes host servers.');
    const pool = input.hostOwned ? null : poolFor(owner, input.poolId, actor.isAdmin);
    if (pool && !poolRuns(pool, { kind: 'server', gameId: game.id, gameName: game.name, category: game.category, groups: gameGroups(game) })) {
        throw new UserError(`${game.name} isn't part of ${pool.label}'s plan.`);
    }
    if (pool && must && pool.node_id !== must.id) throw new UserError(`Its shared folder is on another node than ${pool.label}.`);
    const node = pool ? getNode(pool.node_id!) : must ?? (wantedNode ? pickNode(size.disk, totalPorts, wantedNode.id) : pickNode(size.disk, totalPorts));
    if (!node) throw new UserError('The node of that pool isn\'t there any more.');
    const fixed = gameFixedPorts(game);

    //Reserve everything in one transaction so two requests can't take the same pool or ports
    const server = tx(() => {
        if (pool) checkRoom(pool, { memory: 0, disk: size.disk, items: 1 });
        if (input.externalId && one('SELECT id FROM servers WHERE external_id = ?', input.externalId)) {
            throw new UserError('A server with that external id already exists.');
        }
        if (size.memory > node.memory) throw new UserError('That is more memory than the machine has.');
        const allocs = pool && input.privateAddress ? [privatePort(pool, input.privateAddress)]
            : pool ? pickPoolPorts(pool, Math.max(totalPorts, fixed.length), { fixed, pick: input.ports, ownIp: input.ownIp, row: gameRowPorts(game) })
            : pickNodePorts(node.id, Math.max(totalPorts, fixed.length), fixed);
        const uuid = crypto.randomUUID();
        const res = run(`INSERT INTO servers (uuid, name, owner_id, node_id, game_id, memory, disk, cpu, image, startup,
            environment, status, state, external_id, recipe, subscription_id, folders, pool_id, host_owned, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'installing', 'offline', ?, ?, ?, ?, ?, ?, ?)`,
        uuid, name, owner.id, node.id, game.id, size.memory, size.disk, size.cpu, image, game.startup,
        JSON.stringify(env), input.externalId ?? null,
        input.recipe ? JSON.stringify({ id: input.recipe.id, name: input.recipe.name, tasks: input.recipe.tasks, workshop: input.recipe.workshop }) : null,
        null, JSON.stringify(input.folders ?? []), pool?.id ?? null, input.hostOwned ? 1 : 0, Date.now());
        const serverId = Number(res.lastInsertRowid);
        for (const al of allocs) run('UPDATE allocations SET server_id = ? WHERE id = ?', serverId, al.id);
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
        const pool = !server.host_owned && server.pool_id ? getPool(server.pool_id) : null;
        if (pool) {
            checkRoom(pool, { disk: size.disk }, { serverId: server.id });
            if (RUNNING_STATES.includes(server.state)) {
                const used = getPoolUsageOf(pool.id, server.id);
                if (pool.memory !== null && used.memory + size.memory > pool.memory) throw new UserError(`Not enough memory free in ${pool.label} for that while the server is running. Stop it or another server first.`);
                if (pool.cpu !== null && pool.cpu > 0 && used.cpu + size.cpu > pool.cpu) throw new UserError(`Not enough CPU free in ${pool.label} for that while the server is running.`);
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
    //its databases on its pool's SQL server
    const { dropDatabasesOf } = await import('./poolSql');
    await dropDatabasesOf('server', server.id).catch(() => { });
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
