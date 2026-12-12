/**
 * Pools, one per node: an account's servers and apps on a node share its pool's memory, disk, CPU, number of
 * servers and apps, its ports (allocations, the Pelican way: IP and port), its own IP if it has one, and its SQL
 * server. A pool comes from a plan bought in the shop (shop.ts) or is given by the host. Someone with servers in two
 * places has two pools. The host's own servers (host servers) and the host's own account are in no pool.
 */
import crypto from 'node:crypto';
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting, tx } from './db';
import { UserError, type UserRow } from './servers';
import type { NodeRow, ServerRow } from './wings';
import type { AppRow } from './apps';
import { logActivity } from './activity';
const console = consoleFactory('Hosting:NodePools');

const RUNNING_STATES = ['starting', 'running', 'stopping'];
const runningSql = `state IN (${RUNNING_STATES.map((s) => `'${s}'`).join(',')})`;

export type PoolRow = {
    id: number;
    user_id: number;
    /** plan (bought in the shop) or given (by the host) */
    kind: string;
    label: string;
    node_id: number | null;
    product_id: number | null;
    memory: number | null;
    disk: number | null;
    cpu: number | null;
    servers: number | null;
    ports: number | null;
    /** may it have a SQL server (installed into it, using its size) */
    sql: number;
    /** JSON: { kind: both|games|apps, only: ["game:12", "app:jellyfin", "group:minecraft", "category:Media"] } (null: anything) */
    runs: string | null;
    /** assistant questions a month (-1: unlimited; null: as the host's assistant settings say) */
    questions: number | null;
    own_ip: string | null;
    /** active, or paused (its plan isn't paid: its servers and apps are stopped) */
    status: string;
    ends_at: number | null;
    created_at: number;
};
export type PoolSize = { memory: number | null, disk: number | null, cpu: number | null, servers: number | null, ports: number | null };
export type ItemKind = 'server' | 'app';

export const getPool = (id: number) => one<PoolRow>('SELECT * FROM pools WHERE id = ?', id);
export const poolsOfUser = (userId: number) => all<PoolRow>('SELECT * FROM pools WHERE user_id = ? ORDER BY id', userId);
const nodeOf = (id: number | null) => (id ? one<NodeRow>('SELECT * FROM nodes WHERE id = ?', id) : undefined);
export const nodeName = (n: Pick<NodeRow, 'name' | 'local'> | undefined) => (!n ? 'No node' : n.local ? 'This machine' : n.name);
export const fmtMb = (mb: number) => (mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

const NOT_PRIVATE = "COALESCE(notes, '') != 'private'";
//MARK: What is in a pool
/** What a pool uses: memory and CPU of what runs, disk of everything, how many servers and apps, ports, databases */
export const poolUsage = (poolId: number, exclude: { serverId?: number, appId?: number } = {}) => {
    const s = one<any>(`SELECT COALESCE(SUM(CASE WHEN ${runningSql} THEN memory ELSE 0 END), 0) AS memory,
            COALESCE(SUM(CASE WHEN ${runningSql} THEN cpu ELSE 0 END), 0) AS cpu, COALESCE(SUM(disk), 0) AS disk, COUNT(*) AS n
        FROM servers WHERE pool_id = ? AND id != ?`, poolId, exclude.serverId ?? 0);
    //apps always run, so their memory counts all the time
    const a = one<any>(`SELECT COALESCE(SUM(memory), 0) AS memory, COALESCE(SUM(cpu), 0) AS cpu, COALESCE(SUM(disk), 0) AS disk, COUNT(*) AS n
        FROM apps WHERE pool_id = ? AND id != ?`, poolId, exclude.appId ?? 0);
    //(private ports, reached only inside the node, aren't the pool's ports)
    const ports = one<any>(`SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND (server_id IS NOT NULL OR app_id IS NOT NULL) AND ${NOT_PRIVATE}`, poolId).n as number;
    const given = one<any>(`SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND ${NOT_PRIVATE}`, poolId).n as number;
    const databases = one<any>('SELECT COUNT(*) AS n FROM pool_databases WHERE pool_id = ?', poolId).n as number;
    return {
        memory: s.memory + a.memory as number, cpu: s.cpu + a.cpu as number, disk: s.disk + a.disk as number,
        items: s.n + a.n as number, ports, portsGiven: given, databases,
    };
};
export const sizeOf = (p: PoolRow): PoolSize => ({ memory: p.memory, disk: p.disk, cpu: p.cpu, servers: p.servers, ports: p.ports });
export const sizeText = (s: PoolSize) => [
    s.memory !== null ? `${fmtMb(s.memory)} memory` : null, s.disk !== null ? `${fmtMb(s.disk)} disk` : null,
    s.servers !== null ? `${s.servers} server${s.servers === 1 ? '' : 's'} and apps` : null, s.ports !== null ? `${s.ports} port${s.ports === 1 ? '' : 's'}` : null,
].filter(Boolean).join(' · ') || 'No limits';

/** Refuses what doesn't fit in the pool (one more server or app, or a bigger size), saying what is missing */
export const checkRoom = (pool: PoolRow, add: { memory?: number, disk?: number, cpu?: number, items?: number }, exclude: { serverId?: number, appId?: number } = {}) => {
    if (pool.status === 'paused') throw new UserError(`${pool.label} is paused: its plan isn't paid. Pay it in Plans & billing.`);
    const u = poolUsage(pool.id, exclude);
    const over: string[] = [];
    if (pool.memory !== null && u.memory + (add.memory ?? 0) > pool.memory) over.push(`memory (${fmtMb(pool.memory - u.memory)} free, it needs ${fmtMb(add.memory ?? 0)})`);
    if (pool.disk !== null && u.disk + (add.disk ?? 0) > pool.disk) over.push(`disk (${fmtMb(pool.disk - u.disk)} free, it needs ${fmtMb(add.disk ?? 0)})`);
    if (pool.cpu !== null && pool.cpu > 0 && (add.cpu ?? 0) > 0 && u.cpu + (add.cpu ?? 0) > pool.cpu) over.push(`CPU (${pool.cpu - u.cpu}% free)`);
    if (pool.servers !== null && u.items + (add.items ?? 0) > pool.servers) over.push(`servers and apps (it has ${pool.servers})`);
    if (over.length) throw new UserError(`${pool.label} doesn't have room: ${over.join(', ')}. Make room, or change its plan.`);
};

/** May this pool run this game or app (what its plan allows) */
export const poolRuns = (pool: Pick<PoolRow, 'runs'>, what: { kind: ItemKind, gameId?: number, gameName?: string, storeId?: string, category?: string, groups?: string[] }) => {
    if (!pool.runs) return true;
    let r: { kind?: string, only?: string[] };
    try { r = JSON.parse(pool.runs); } catch { return true; }
    if (r.kind === 'games' && what.kind === 'app') return false;
    if (r.kind === 'apps' && what.kind === 'server') return false;
    if (!r.only?.length) return true;
    const keys = [
        what.gameId ? `game:${what.gameId}` : '', what.storeId ? `app:${what.storeId}` : '', what.category ? `category:${what.category}` : '',
        ...(what.groups ?? []).map((g) => `group:${g}`),
    ].filter(Boolean);
    return r.only.some((o) => keys.includes(o));
};

//MARK: The pool in the panel
export const poolPublic = (p: PoolRow) => {
    const node = nodeOf(p.node_id);
    const u = poolUsage(p.id);
    const sub = one<any>('SELECT * FROM shop_subs WHERE pool_id = ? AND status != \'ended\' ORDER BY id DESC LIMIT 1', p.id);
    const product = p.product_id ? one<{ name: string }>('SELECT name FROM products WHERE id = ?', p.product_id) : undefined;
    const sql = one<{ uuid: string, name: string }>('SELECT uuid, name FROM apps WHERE pool_id = ? AND store_id = \'gmadmin-sql\'', p.id);
    return {
        id: p.id, label: p.label, kind: p.kind, status: p.status,
        node: node ? { id: node.id, name: nodeName(node), ip: node.public_ip } : null,
        plan: product?.name ?? (p.kind === 'given' ? 'Given by the host' : ''),
        size: sizeOf(p), sizeText: sizeText(sizeOf(p)),
        used: { memory: u.memory, disk: u.disk, cpu: u.cpu, items: u.items, ports: u.ports, databases: u.databases },
        portsGiven: u.portsGiven,
        ownIp: p.own_ip,
        sql: !!p.sql, sqlServer: sql ? { id: sql.uuid, name: sql.name } : null,
        runs: p.runs ? JSON.parse(p.runs) : null,
        questions: p.questions,
        endsAt: p.ends_at,
        sub: sub ? { id: sub.id, status: sub.status, paidUntil: sub.paid_until, pay: sub.pay } : null,
    };
};

//MARK: Ports (allocations)
export type AllocRow = { id: number, node_id: number, ip: string, port: number, server_id: number | null, app_id: number | null, pool_id: number | null, notes: string };
/** The pool's ports, with what uses each */
export const poolPorts = (pool: PoolRow) => {
    const rows = all<AllocRow & { sname: string | null, aname: string | null }>(`SELECT a.*, s.name AS sname, ap.name AS aname FROM allocations a
        LEFT JOIN servers s ON s.id = a.server_id LEFT JOIN apps ap ON ap.id = a.app_id WHERE a.pool_id = ? ORDER BY a.ip, a.port`, pool.id);
    const primaries = new Set(all<{ id: number }>(`SELECT MIN(id) AS id FROM allocations WHERE pool_id = ? AND server_id IS NOT NULL GROUP BY server_id
        UNION SELECT MIN(id) FROM allocations WHERE pool_id = ? AND app_id IS NOT NULL GROUP BY app_id`, pool.id, pool.id).map((r) => r.id));
    return rows.map((r) => ({
        id: r.id, ip: r.ip, port: r.port, notes: r.notes,
        usedBy: r.server_id ? { kind: 'server' as const, id: r.server_id, name: r.sname ?? '' } : r.app_id ? { kind: 'app' as const, id: r.app_id, name: r.aname ?? '' } : null,
        primary: primaries.has(r.id),
        ownIp: !!pool.own_ip && r.ip === pool.own_ip,
        private: r.notes === 'private',
    }));
};
const takenOnNode = (nodeId: number, ip: string) => new Set(all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ? AND ip IN (?, \'0.0.0.0\')', nodeId, ip).map((r) => r.port));

/** The host gives a pool ports: a number of the node's free allocations (next to each other when possible), or exact ones */
export const givePorts = (pool: PoolRow, input: { count?: number, ports?: number[] }) => tx(() => {
    if (!pool.node_id) throw new UserError('This pool has no node.');
    const given: number[] = [];
    if (input.ports?.length) {
        for (const port of input.ports) {
            const a = one<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND port = ? ORDER BY (ip = \'0.0.0.0\') LIMIT 1', pool.node_id, port);
            if (!a) throw new UserError(`Port ${port} isn't one of this node's allocations. Add it in Nodes → Allocations first.`);
            if (a.pool_id && a.pool_id !== pool.id) throw new UserError(`Port ${port} is already given to another pool.`);
            if (a.server_id || a.app_id) throw new UserError(`Port ${port} is used by a server outside the pool.`);
            run('UPDATE allocations SET pool_id = ? WHERE id = ?', pool.id, a.id);
            given.push(port);
        }
    } else {
        const n = Math.max(0, Math.min(500, Math.floor(Number(input.count ?? 0))));
        if (!n) throw new UserError('How many ports?');
        //next to the pool's others when possible, else the lowest free ones
        const last = one<{ port: number }>('SELECT MAX(port) AS port FROM allocations WHERE pool_id = ?', pool.id)?.port ?? 0;
        let free = all<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL AND port > ? ORDER BY port LIMIT ?', pool.node_id, last, n);
        if (free.length < n) free = all<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL ORDER BY port LIMIT ?', pool.node_id, n);
        if (free.length < n) throw new UserError(`The node has only ${free.length} free port${free.length === 1 ? '' : 's'}. Add more in Nodes → Allocations.`);
        for (const a of free) {
            run('UPDATE allocations SET pool_id = ? WHERE id = ?', pool.id, a.id);
            given.push(a.port);
        }
    }
    return given;
});
/** The free ports go back to the node */
export const takeBackFreePorts = (pool: PoolRow, keep = 0) => {
    const free = all<AllocRow>(`SELECT * FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL AND (? IS NULL OR ip != ?) AND ${NOT_PRIVATE} ORDER BY port DESC`, pool.id, pool.own_ip, pool.own_ip);
    const used = one<any>(`SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND (server_id IS NOT NULL OR app_id IS NOT NULL) AND ${NOT_PRIVATE}`, pool.id).n as number;
    const back = free.slice(0, Math.max(0, free.length - Math.max(0, keep - used)));
    for (const a of back) run('UPDATE allocations SET pool_id = NULL WHERE id = ?', a.id);
    return back.length;
};
/** Makes the pool have as many ports as its plan says (more given from the node, free ones taken back) */
export const syncPoolPorts = (pool: PoolRow) => {
    if (pool.ports === null || !pool.node_id) return;
    const have = one<any>(`SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND (? IS NULL OR ip != ?) AND ${NOT_PRIVATE}`, pool.id, pool.own_ip, pool.own_ip).n as number;
    if (have < pool.ports) {
        try { givePorts(pool, { count: pool.ports - have }); } catch (error) { console.warn(`Pool ${pool.id}: ${(error as Error).message}`); }
    } else if (have > pool.ports) takeBackFreePorts(pool, pool.ports);
};

/** The node's IPs: read from the machine, with the host's alias and whether one can be given whole */
export const nodeIps = (node: NodeRow, fromMachine: { ip: string, interface: string }[] = []) => {
    const fromAllocs = all<{ ip: string, n: number, used: number }>(`SELECT ip, COUNT(*) AS n, SUM(CASE WHEN pool_id IS NOT NULL OR server_id IS NOT NULL OR app_id IS NOT NULL THEN 1 ELSE 0 END) AS used
        FROM allocations WHERE node_id = ? GROUP BY ip`, node.id);
    const saved = all<{ ip: string, alias: string, whole: number }>('SELECT ip, alias, whole FROM node_ips WHERE node_id = ?', node.id);
    const ips = new Map<string, { ip: string, from: string, alias: string, whole: boolean, allocations: number, used: number, pool: { id: number, label: string, user: string } | null }>();
    for (const ip of [node.public_ip, ...fromMachine.map((m) => m.ip), ...saved.map((s) => s.ip), ...fromAllocs.map((a) => a.ip)]) {
        if (!ip || ip === '0.0.0.0' || ips.has(ip)) continue;
        const s = saved.find((x) => x.ip === ip);
        const a = fromAllocs.find((x) => x.ip === ip);
        const owner = one<{ id: number, label: string, username: string }>('SELECT p.id, p.label, u.username FROM pools p JOIN users u ON u.id = p.user_id WHERE p.node_id = ? AND p.own_ip = ?', node.id, ip);
        const from = ip === node.public_ip ? 'the machine · main' : fromMachine.some((m) => m.ip === ip) ? 'the machine' : 'added by the host';
        ips.set(ip, { ip, from, alias: s?.alias ?? '', whole: !!s?.whole, allocations: a?.n ?? 0, used: a?.used ?? 0, pool: owner ? { id: owner.id, label: owner.label, user: owner.username } : null });
    }
    return [...ips.values()];
};
export const saveNodeIp = (nodeId: number, ip: string, change: { alias?: string, whole?: boolean }) => {
    run(`INSERT INTO node_ips (node_id, ip, alias, whole) VALUES (?, ?, ?, ?)
        ON CONFLICT(node_id, ip) DO UPDATE SET alias = COALESCE(?, alias), whole = COALESCE(?, whole)`,
    nodeId, ip, String(change.alias ?? '').slice(0, 120), change.whole ? 1 : 0,
    change.alias === undefined ? null : String(change.alias).slice(0, 120), change.whole === undefined ? null : (change.whole ? 1 : 0));
};

/** A pool gets a whole IP of its node (every port on it is the pool's), or gives it back */
export const setOwnIp = (pool: PoolRow, ip: string | null) => tx(() => {
    if (!pool.node_id) throw new UserError('This pool has no node.');
    if (ip) {
        const row = one<{ whole: number }>('SELECT whole FROM node_ips WHERE node_id = ? AND ip = ?', pool.node_id, ip);
        if (!row?.whole) throw new UserError(`${ip} can't be given whole. Tick "Can be given whole" for it in Nodes → Allocations.`);
        const other = one<{ label: string }>('SELECT label FROM pools WHERE node_id = ? AND own_ip = ? AND id != ?', pool.node_id, ip, pool.id);
        if (other) throw new UserError(`${ip} is already the own IP of ${other.label}.`);
        const usedElsewhere = one<any>('SELECT COUNT(*) AS n FROM allocations WHERE node_id = ? AND ip = ? AND (pool_id IS NOT NULL AND pool_id != ? OR (pool_id IS NULL AND (server_id IS NOT NULL OR app_id IS NOT NULL)))', pool.node_id, ip, pool.id).n;
        if (usedElsewhere) throw new UserError(`${ip} has ports used by other servers. Free them first.`);
        run('UPDATE allocations SET pool_id = ? WHERE node_id = ? AND ip = ?', pool.id, pool.node_id, ip);
    } else if (pool.own_ip) {
        const used = one<any>('SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND ip = ? AND (server_id IS NOT NULL OR app_id IS NOT NULL)', pool.id, pool.own_ip).n;
        if (used) throw new UserError(`Servers in the pool still use ${pool.own_ip}. Give them other ports first.`);
        run('DELETE FROM allocations WHERE pool_id = ? AND ip = ? AND server_id IS NULL AND app_id IS NULL', pool.id, pool.own_ip);
    }
    run('UPDATE pools SET own_ip = ? WHERE id = ?', ip, pool.id);
});
/** A port on the pool's own IP (every port is the pool's): made when a server needs it */
export const ownIpPort = (pool: PoolRow, port: number) => {
    if (!pool.own_ip || !pool.node_id) throw new UserError('This pool has no IP of its own.');
    const a = one<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND ip = ? AND port = ?', pool.node_id, pool.own_ip, port);
    if (a) {
        if (a.server_id || a.app_id) throw new UserError(`Port ${port} on ${pool.own_ip} is already used in this pool.`);
        return a;
    }
    run('INSERT INTO allocations (node_id, ip, port, pool_id) VALUES (?, ?, ?, ?)', pool.node_id, pool.own_ip, port, pool.id);
    return one<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND ip = ? AND port = ?', pool.node_id, pool.own_ip, port)!;
};

/** Ports for a new server or app in a pool: exact ones (a game that needs them) or any free ones */
export const pickPoolPorts = (pool: PoolRow, n: number, opts: { fixed?: number[], pick?: number[], ownIp?: boolean, row?: boolean } = {}) => {
    const out: AllocRow[] = [];
    if (opts.fixed?.length) {
        for (const port of opts.fixed) {
            const a = (opts.ownIp && pool.own_ip ? null : one<AllocRow>(`SELECT * FROM allocations WHERE pool_id = ? AND port = ? AND server_id IS NULL AND app_id IS NULL AND (? IS NULL OR ip != ?) AND ${NOT_PRIVATE}`, pool.id, port, pool.own_ip, pool.own_ip))
                ?? (pool.own_ip ? ownIpPort(pool, port) : null);
            if (!a) throw new UserError(`It needs port ${port}, and ${pool.label} doesn't have it. Put it on the pool's own IP, or ask the host for port ${port}.`);
            out.push(a);
        }
        return out;
    }
    if (opts.pick?.length) {
        for (const id of opts.pick) {
            const a = one<AllocRow>('SELECT * FROM allocations WHERE id = ? AND pool_id = ? AND server_id IS NULL AND app_id IS NULL', id, pool.id);
            if (!a) throw new UserError('That port isn\'t free in the pool any more.');
            out.push(a);
        }
    }
    const rest = n - out.length;
    //next to each other: the first run of free ports on one IP that is long enough
    if (rest > 1 && opts.row && !out.length) {
        const free = all<AllocRow>(`SELECT * FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL AND (? IS NULL OR ip != ?) AND ${NOT_PRIVATE}
            ORDER BY ip, port`, pool.id, pool.own_ip, pool.own_ip);
        for (let i = 0; i + rest <= free.length; i++) {
            const run_ = free.slice(i, i + rest);
            if (run_.every((a, j) => a.ip === run_[0].ip && a.port === run_[0].port + j)) return run_;
        }
        throw new UserError(`It needs ${rest} ports next to each other, and ${pool.label} doesn't have a free run that long. Ask the host for ports in a row.`);
    }
    if (rest > 0) {
        const free = all<AllocRow>(`SELECT * FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL AND (? IS NULL OR ip != ?) AND ${NOT_PRIVATE}
            AND id NOT IN (${out.map(() => '?').join(',') || '0'}) ORDER BY port LIMIT ?`, pool.id, pool.own_ip, pool.own_ip, ...out.map((a) => a.id), rest);
        if (free.length < rest) throw new UserError(`${pool.label} has no free port${rest === 1 ? '' : 's'} left (it needs ${rest}). Free one on a server there, or change its plan.`);
        out.push(...free);
    }
    return out;
};
/** Ports for a server or app outside any pool (the host's own): the node's free allocations no pool has */
export const pickNodePorts = (nodeId: number, n: number, fixed: number[] = []) => {
    const out: AllocRow[] = [];
    for (const port of fixed) {
        const a = one<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND port = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL', nodeId, port);
        if (!a) throw new UserError(`It needs port ${port}, and it isn't free on this node.`);
        out.push(a);
    }
    if (out.length < n) {
        const free = all<AllocRow>(`SELECT * FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL
            AND id NOT IN (${out.map(() => '?').join(',') || '0'}) ORDER BY port LIMIT ?`, nodeId, ...out.map((a) => a.id), n - out.length);
        if (free.length < n - out.length) throw new UserError('This node has no free ports left. Add some in Nodes → Allocations.');
        out.push(...free);
    }
    return out;
};

/** Gives one of the pool's ports to another server or app in it, or frees it (both restart; done by the caller) */
export const assignPort = (pool: PoolRow, allocId: number, to: { kind: ItemKind, id: number } | null) => {
    const a = one<AllocRow>('SELECT * FROM allocations WHERE id = ? AND pool_id = ?', allocId, pool.id);
    if (!a) throw new UserError('That port isn\'t in this pool.');
    const before = a.server_id ? { kind: 'server' as const, id: a.server_id } : a.app_id ? { kind: 'app' as const, id: a.app_id } : null;
    if (before) {
        const left = one<any>(`SELECT COUNT(*) AS n FROM allocations WHERE ${before.kind === 'server' ? 'server_id' : 'app_id'} = ?`, before.id).n;
        if (left <= 1 && (!to || to.kind !== before.kind || to.id !== before.id)) throw new UserError('That is its only port: give it another one first.');
    }
    if (to) {
        const row = to.kind === 'server' ? one<ServerRow>('SELECT * FROM servers WHERE id = ? AND pool_id = ?', to.id, pool.id) : one<AppRow>('SELECT * FROM apps WHERE id = ? AND pool_id = ?', to.id, pool.id);
        if (!row) throw new UserError('That server isn\'t in this pool.');
    }
    run('UPDATE allocations SET server_id = ?, app_id = ? WHERE id = ?', to?.kind === 'server' ? to.id : null, to?.kind === 'app' ? to.id : null, a.id);
    return { before, after: to };
};

//MARK: Giving, changing, ending
const cleanSize = (input: any, base: Partial<PoolSize> = {}): PoolSize => {
    const num = (v: unknown, what: string, fallback: number | null) => {
        if (v === undefined) return fallback;
        if (v === null || v === '') return null;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new UserError(`${what} must be a number.`);
        return Math.floor(n);
    };
    return {
        memory: num(input.memory, 'Memory', base.memory ?? null), disk: num(input.disk, 'Disk', base.disk ?? null), cpu: num(input.cpu, 'CPU', base.cpu ?? null),
        servers: num(input.servers, 'Servers and apps', base.servers ?? null), ports: num(input.ports, 'Ports', base.ports ?? null),
    };
};
/** A new pool on a node, for an account (given by the host, or made by the shop) */
export const makePool = (user: Pick<UserRow, 'id' | 'username'>, input: { nodeId: number, label?: string, kind: string, productId?: number | null, size: PoolSize, sql?: boolean, runs?: unknown, questions?: number | null, endsAt?: number | null }) => {
    const node = nodeOf(input.nodeId);
    if (!node) throw new UserError('That node isn\'t there.');
    const free = freeNodePorts(node.id);
    if (input.size.ports && free < input.size.ports) throw new UserError(`${nodeName(node)} has only ${free} free port${free === 1 ? '' : 's'} (it needs ${input.size.ports}). Add more in Nodes → Allocations.`);
    const taken = one<{ id: number }>('SELECT id FROM pools WHERE user_id = ? AND node_id = ? AND kind = ?', user.id, node.id, input.kind);
    const label = String(input.label ?? '').trim().slice(0, 40) || nodeName(node);
    const res = run(`INSERT INTO pools (user_id, kind, label, node_id, product_id, memory, disk, cpu, servers, ports, sql, runs, questions, ends_at, price, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    user.id, input.kind, taken ? `${label} ${poolsOfUser(user.id).length + 1}` : label, node.id, input.productId ?? null,
    input.size.memory, input.size.disk, input.size.cpu, input.size.servers, input.size.ports, input.sql === false ? 0 : 1,
    input.runs ? JSON.stringify(input.runs) : null, input.questions ?? null, input.endsAt ?? null, Date.now());
    const pool = getPool(Number(res.lastInsertRowid))!;
    syncPoolPorts(pool);
    logActivity({ userId: user.id, event: 'pool:make', details: JSON.stringify({ pool: pool.id, node: node.id, kind: input.kind }) });
    return pool;
};
/** How many of a node's allocations no pool, server or app has */
export const freeNodePorts = (nodeId: number) => one<{ n: number }>('SELECT COUNT(*) AS n FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL', nodeId)!.n;
/** The host gives an account a pool, free (Host area → Accounts → Pools) */
export const givePool = (user: UserRow, input: any) => {
    const nodeId = Number(input.nodeId);
    let size = cleanSize(input);
    let productId: number | null = null;
    let runs: unknown = input.runs ?? null;
    if (input.productId) {
        const p = one<any>('SELECT * FROM products WHERE id = ?', Number(input.productId));
        if (!p) throw new UserError('That plan isn\'t there.');
        productId = p.id;
        size = cleanSize(input, { memory: p.memory, disk: p.disk, cpu: p.cpu, servers: p.servers, ports: p.ports });
        runs = runs ?? (p.runs ? JSON.parse(p.runs) : null);
    }
    const endsAt = input.endsAt ? Number(input.endsAt) : null;
    return makePool(user, { nodeId, label: input.label, kind: 'given', productId, size, sql: input.sql !== false, runs, endsAt });
};
export const changePool = (pool: PoolRow, input: any) => {
    const size = cleanSize(input, sizeOf(pool));
    const u = poolUsage(pool.id);
    if (size.servers !== null && u.items > size.servers) throw new UserError(`It has ${u.items} servers and apps; free some first.`);
    if (size.disk !== null && u.disk > size.disk) throw new UserError(`It uses ${fmtMb(u.disk)} of disk; free some first.`);
    run('UPDATE pools SET label = ?, memory = ?, disk = ?, cpu = ?, servers = ?, ports = ?, sql = ?, ends_at = ? WHERE id = ?',
        String(input.label ?? pool.label).trim().slice(0, 40) || pool.label, size.memory, size.disk, size.cpu, size.servers, size.ports,
        input.sql === undefined ? pool.sql : (input.sql ? 1 : 0), input.endsAt === undefined ? pool.ends_at : (input.endsAt ? Number(input.endsAt) : null), pool.id);
    const fresh = getPool(pool.id)!;
    syncPoolPorts(fresh);
    return fresh;
};
/** Deletes a server or app (its pool ended) */
export const deleteItem = async (item: (ServerRow | AppRow) & { kind: ItemKind }) => {
    if (item.kind === 'server') {
        const s = item as ServerRow;
        if (s.gm_server_id) {
            const { removeHostedServer } = await import('./hostedServers');
            await removeHostedServer(s.gm_server_id, {}, true);
        } else {
            const { deleteServer } = await import('./servers');
            await deleteServer(s, {}, true);
        }
    } else {
        const { removeApp } = await import('./apps');
        await removeApp(item as AppRow, true, {});
    }
};
/** What is in a pool, to delete or move */
export const itemsOfPool = (poolId: number) => [
    ...all<ServerRow>('SELECT * FROM servers WHERE pool_id = ?', poolId).map((s) => ({ ...s, kind: 'server' as const })),
    ...all<AppRow>('SELECT * FROM apps WHERE pool_id = ?', poolId).map((a) => ({ ...a, kind: 'app' as const })),
];
/** A pool ends (given until a date, or its plan stopped): what is in it is deleted, its ports go back to the node */
export const endPool = async (pool: PoolRow, why: string) => {
    for (const item of itemsOfPool(pool.id)) {
        try {
            await deleteItem(item);
        } catch (error) {
            console.warn(`Ending pool ${pool.id}: ${item.name}: ${(error as Error).message}`);
        }
    }
    run('DELETE FROM allocations WHERE pool_id = ? AND ip = ?', pool.id, pool.own_ip ?? '');
    run('UPDATE allocations SET pool_id = NULL, server_id = NULL, app_id = NULL WHERE pool_id = ?', pool.id);
    run('DELETE FROM pools WHERE id = ?', pool.id);
    logActivity({ userId: pool.user_id, event: 'pool:end', details: JSON.stringify({ pool: pool.id, why }) });
};
/** Stops what runs in a pool (its plan isn't paid) and marks it paused; started again when it is paid */
export const pausePool = async (pool: PoolRow, why: string) => {
    run('UPDATE pools SET status = \'paused\' WHERE id = ?', pool.id);
    const { powerHosted } = await import('./hostedServers');
    for (const item of itemsOfPool(pool.id)) {
        try {
            if (item.kind === 'server') {
                const s = item as ServerRow;
                if (s.gm_server_id && RUNNING_STATES.includes(s.state)) await powerHosted(s.gm_server_id, 'stop', why);
            } else {
                const { appNode } = await import('./apps');
                const { agentRequest } = await import('./agent');
                const node = appNode(item as AppRow);
                if (node) await agentRequest(node, 'POST', `/api/apps/${encodeURIComponent((item as AppRow).agent_id)}/stop`, {}, 120_000);
            }
        } catch (error) {
            console.warn(`Pausing pool ${pool.id}: ${item.name}: ${(error as Error).message}`);
        }
    }
    logActivity({ userId: pool.user_id, event: 'pool:pause', details: JSON.stringify({ pool: pool.id, why }) });
};
export const unpausePool = (pool: PoolRow) => run('UPDATE pools SET status = \'active\' WHERE id = ?', pool.id);

/** Pools given until a date: ended when the date passes */
export const nodePoolsTick = async () => {
    for (const p of all<PoolRow>('SELECT * FROM pools WHERE ends_at IS NOT NULL AND ends_at < ?', Date.now())) await endPool(p, 'its time ended');
};

//MARK: Moving from the old pools (one per account, extra pools, tiers)
/**
 * Once, when gmAdmin starts after updating: every account's servers and apps that were in its main pool go into a
 * pool per node they are on, sized as the account's pool was; extra pools get the node of what is in them. Ports the
 * servers use become the pool's.
 */
export const migrateToNodePools = (mainSize: (user: UserRow) => PoolSize) => {
    if (getSetting('node_pools_migrated') === '1') return;
    tx(() => {
        const users = all<UserRow>('SELECT * FROM users');
        for (const u of users) {
            const nodes = all<{ node_id: number }>(`SELECT node_id FROM servers WHERE owner_id = ? AND host_owned = 0 AND pool_id IS NULL
                UNION SELECT node_id FROM apps WHERE owner_id = ? AND host_owned = 0 AND pool_id IS NULL`, u.id, u.id);
            if (!nodes.length) continue;
            const size = mainSize(u);
            for (const { node_id } of nodes) {
                const node = nodeOf(node_id);
                const res = run(`INSERT INTO pools (user_id, kind, label, node_id, memory, disk, cpu, servers, ports, sql, price, created_at)
                    VALUES (?, 'given', ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`, u.id, nodeName(node), node_id, size.memory, size.disk, size.cpu, size.servers, size.ports, Date.now());
                const pid = Number(res.lastInsertRowid);
                run('UPDATE servers SET pool_id = ? WHERE owner_id = ? AND host_owned = 0 AND pool_id IS NULL AND node_id = ?', pid, u.id, node_id);
                run('UPDATE apps SET pool_id = ? WHERE owner_id = ? AND host_owned = 0 AND pool_id IS NULL AND node_id = ?', pid, u.id, node_id);
            }
        }
        //extra pools (test, given, received): their node is where their servers are, else the first node
        const first = one<{ id: number }>('SELECT id FROM nodes ORDER BY local DESC, id LIMIT 1')?.id ?? null;
        for (const p of all<PoolRow>('SELECT * FROM pools WHERE node_id IS NULL')) {
            const n = one<{ node_id: number }>('SELECT node_id FROM servers WHERE pool_id = ? UNION SELECT node_id FROM apps WHERE pool_id = ? LIMIT 1', p.id, p.id)?.node_id ?? first;
            run('UPDATE pools SET node_id = ?, kind = \'given\' WHERE id = ?', n, p.id);
        }
        //servers' ports belong to their pool
        run('UPDATE allocations SET pool_id = (SELECT pool_id FROM servers WHERE servers.id = allocations.server_id) WHERE server_id IS NOT NULL');
        //nodes that picked ports by themselves: each pool gets as many as its size says (after the ones it uses), so it
        //can make what fits; new pools get theirs from the node's allocations, which the host adds in Nodes → Allocations
        for (const n of all<{ id: number }>('SELECT id FROM nodes WHERE auto_ports = 1')) {
            const taken = new Set(all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ?', n.id).map((a) => a.port));
            for (const p of all<PoolRow>('SELECT * FROM pools WHERE node_id = ? AND ports IS NOT NULL', n.id)) {
                const have = one<any>('SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ?', p.id).n as number;
                let port = one<{ m: number | null }>('SELECT MAX(port) AS m FROM allocations WHERE pool_id = ?', p.id)?.m ?? 30000;
                for (let i = have; i < (p.ports ?? 0); i++) {
                    do port++; while (taken.has(port));
                    taken.add(port);
                    run('INSERT INTO allocations (node_id, ip, port, pool_id) VALUES (?, \'0.0.0.0\', ?, ?)', n.id, port, p.id);
                }
            }
        }
        run('UPDATE nodes SET auto_ports = 0');
        //what kept its place in the main pool (moved into a test pool) stays where it is now
        run('UPDATE servers SET main_memory = NULL, main_disk = NULL, main_cpu = NULL');
        run('UPDATE apps SET main_memory = NULL, main_disk = NULL, main_cpu = NULL');
    });
    setSetting('node_pools_migrated', '1');
    console.log('Servers and apps are now in pools per node.');
};

/** A short random name for a database user or password */
export const randomName = (n = 8) => crypto.randomBytes(n).toString('hex');

/** The plans (products) an account's pools are on: domains and recipes can be for some plans only */
export const productIdsOf = (userId: number) => all<{ product_id: number }>('SELECT DISTINCT product_id FROM pools WHERE user_id = ? AND product_id IS NOT NULL', userId).map((r) => r.product_id);

/**
 * The size a new app starts with: what apps of its kind used here at most, with a quarter more (rounded up to 128 MB),
 * else what the host set (Settings → A new app starts with). Disk: what the host set.
 */
export const appStartSize = (storeId: string) => {
    let start = { memory: 1024, disk: 5120 };
    try {
        const s = JSON.parse(getSetting('pricing', '{}'));
        if (s.newApp?.memory) start = { memory: Number(s.newApp.memory), disk: Number(s.newApp.disk ?? 5120) };
    } catch { }
    const peak = storeId ? one<{ peak_memory: number }>('SELECT peak_memory FROM app_usage WHERE store_id = ? AND peak_memory > 0', storeId)?.peak_memory ?? null : null;
    const memory = peak ? Math.ceil(peak * 1.25 / 128) * 128 : start.memory;
    return { memory, disk: start.disk, measured: peak };
};

/** The size an account's pool had before pools per node (its tier, its size per unit, or the size it was given) */
export const oldPoolSize = (u: UserRow): PoolSize => {
    const legacy: PoolSize = { memory: u.limit_memory, disk: u.limit_disk, cpu: u.limit_cpu, ports: u.limit_ports, servers: (u as any).limit_servers ?? null };
    if ((u as any).pool_kind === 'own' || u.is_admin) return legacy;
    let p: any = {};
    try { p = JSON.parse(getSetting('pricing', '{}')); } catch { }
    const sub = one<any>('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT 1', u.id);
    if (p.mode === 'units') {
        if (sub && sub.memory !== null) return { memory: sub.memory, disk: sub.disk, cpu: sub.cpu || null, ports: sub.ports, servers: sub.servers };
        const f = { memory: 1024, disk: 5120, cpu: 100, servers: 1, ports: 1, ...p.free };
        return { memory: f.memory, disk: f.disk, cpu: f.cpu || null, ports: f.ports, servers: f.servers };
    }
    const tiers = all<any>('SELECT * FROM plans WHERE kind != \'units\' ORDER BY sort, id');
    if (!tiers.length) return legacy;
    const t = (sub && tiers.find((x) => x.id === sub.plan_id)) || tiers[0];
    return { memory: t.memory, disk: t.disk, cpu: t.cpu || null, ports: t.ports ?? null, servers: t.servers };
};

//MARK: Private ports
/**
 * The address game servers' containers reach the machine at (the gateway of Wings' Docker network, read from the
 * machine by its agent). A port published only there is private: other servers and apps on the node reach it,
 * players don't. null: the node has no agent to ask, so private ports can't be made there.
 */
export const privateAddressOf = async (node: NodeRow) => {
    const { agentOf, agentRequest } = await import('./agent');
    if (!agentOf(node)) return null;
    //the network Wings' game servers are on (the agent finds it); a host can name another one
    const network = getSetting(`wings_network_${node.id}`);
    const out = await agentRequest<{ gateway: string }>(node, 'GET', `/api/docker/network${network ? `?name=${encodeURIComponent(network)}` : ''}`, undefined, 10_000).catch(() => null);
    return out?.gateway || null;
};
/** A private port for a server or app in a pool (not one of the pool's ports: those are what players reach) */
export const privatePort = (pool: PoolRow, address: string) => {
    const used = new Set(all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ?', pool.node_id).map((a) => a.port));
    //above the ports hosts give out, below the ones the system hands out by itself
    let port = 0;
    for (let p = 30000; p < 32768; p++) if (!used.has(p)) { port = p; break; }
    if (!port) throw new UserError('This node has no private ports left.');
    run('INSERT INTO allocations (node_id, ip, port, pool_id, notes) VALUES (?, ?, ?, ?, ?)', pool.node_id, address, port, pool.id, 'private');
    return one<AllocRow>('SELECT * FROM allocations WHERE node_id = ? AND ip = ? AND port = ?', pool.node_id, address, port)!;
};
/** Whether an allocation is a private one (they don't count as the pool's ports) */
export const isPrivate = (a: Pick<AllocRow, 'notes'>) => a.notes === 'private';

/** The IPs the node's machine has (its agent reads them), for nodeIps */
export const machineIpsOf = async (node: NodeRow) => {
    const { agentOf, agentRequest } = await import('./agent');
    if (!agentOf(node)) return [];
    return (await agentRequest<{ ips: { ip: string, interface: string }[] }>(node, 'GET', '/api/ips', undefined, 10_000).catch(() => ({ ips: [] }))).ips;
};
