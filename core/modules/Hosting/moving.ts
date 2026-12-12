/**
 * Moving a pool to another node (its Location page), and with it every server and app in it.
 *
 * - A game server: it stops, Wings moves its files from node to node (Wings' own server transfer: the old node
 *   sends an archive to the new one, which tells gmAdmin when it is done). It gets the pool's ports on the new node.
 * - An app: it stops, its agent sends everything it has (its data, its recipe and settings, and its own folders on
 *   that machine) to the agent of the new machine, which installs it from that.
 * The old copies are only deleted once everything is on the new node and has started; if one fails, the ones that
 * moved go back and everything starts again where it was. What is moving is kept on the rows (move_state), so the
 * panel can show how far it is.
 */
import consoleFactory from '@lib/console';
import { SignJWT } from 'jose';
import { Readable } from 'node:stream';
import http from 'node:http';
import { hostingConfig } from './config';
import { all, one, run, tx } from './db';
import { getNode, UserError, type UserRow } from './servers';
import { nodeBaseUrl, wingsRequest, type NodeRow, type ServerRow } from './wings';
import { logActivity } from './activity';
import { agentOf, agentRequest } from './agent';
import type { AppRow } from './apps';
import { getPool, itemsOfPool, poolUsage, type PoolRow } from './nodePools';
const console = consoleFactory('Hosting:Moving');

export type MoveState = { to: number, toName: string, className: string, started: number, done: number, total: number, error?: string, ports?: number[], moved?: boolean };
const stateOf = (raw: string | null | undefined): MoveState | null => {
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const RUNNING = ['starting', 'running', 'stopping'];
const nodeLabel = (n: NodeRow) => n.local ? 'This machine' : n.name;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

//MARK: Where a pool can go
/** The nodes a pool can move to, each with Free, Changes your plan or Not possible (and why) */
export const locationChoices = (pool: PoolRow) => {
    const here = getNode(pool.node_id!);
    const u = poolUsage(pool.id);
    const sub = one<any>('SELECT * FROM shop_subs WHERE pool_id = ? AND status IN (\'active\', \'failed\') ORDER BY id DESC LIMIT 1', pool.id);
    const fixed = all<{ port: number, name: string }>(`SELECT a.port, s.name FROM allocations a JOIN servers s ON s.id = a.server_id JOIN games g ON g.id = s.game_id
        WHERE a.pool_id = ? AND g.fixed_ports IS NOT NULL AND g.fixed_ports LIKE '%exact%'`, pool.id);
    const portsNeeded = pool.ports ?? one<any>('SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND (server_id IS NOT NULL OR app_id IS NOT NULL)', pool.id).n;
    const out = all<NodeRow>('SELECT * FROM nodes WHERE id != ? AND accepts_new = 1 ORDER BY local DESC, name COLLATE NOCASE', pool.node_id).map((n) => {
        const loc = sub ? one<any>('SELECT * FROM product_locations WHERE product_id = ? AND node_id = ?', sub.product_id, n.id) : null;
        let result: 'free' | 'plan' | 'no' = sub ? (loc && loc.sold ? (loc.moving === 'free' ? 'free' : loc.moving === 'no' ? 'no' : 'plan') : 'no') : 'free';
        let why = sub && result === 'no' ? (loc ? 'the host doesn\'t allow moving here' : 'your plan isn\'t sold here') : '';
        const usedHere = one<any>(`SELECT COALESCE(SUM(memory), 0) AS memory, COALESCE(SUM(disk), 0) AS disk FROM (SELECT memory, disk FROM servers WHERE node_id = ? UNION ALL SELECT memory, disk FROM apps WHERE node_id = ?)`, n.id, n.id);
        const free = { memory: n.memory - usedHere.memory, disk: n.disk - usedHere.disk };
        const freePorts = one<any>('SELECT COUNT(*) AS n FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL', n.id).n as number;
        if (result !== 'no') {
            const need = { memory: Math.max(u.memory, 0), disk: u.disk };
            if (need.disk > free.disk || need.memory > free.memory) { result = 'no'; why = `not enough room: it needs ${Math.ceil(need.memory / 1024)} GB memory, the node has ${Math.max(0, Math.floor(free.memory / 1024))} GB free`; }
            else if (freePorts < portsNeeded) { result = 'no'; why = `not enough free ports there (${freePorts} of ${portsNeeded})`; }
            else if (!agentOf(n) && one('SELECT id FROM apps WHERE pool_id = ?', pool.id)) { result = 'no'; why = 'it can\'t run apps'; }
            else {
                for (const f of fixed) {
                    if (!one('SELECT id FROM allocations WHERE node_id = ? AND port = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL', n.id, f.port)) { result = 'no'; why = `port ${f.port} is taken there and ${f.name} needs it`; break; }
                }
            }
        }
        const price = loc && result === 'plan' ? { price: loc.price, credits: loc.credits } : null;
        return { nodeId: n.id, name: nodeLabel(n), result, why, price };
    });
    return { here: here ? nodeLabel(here) : '', items: u.items, disk: u.disk, nodes: out, sub: sub ? { id: sub.id, pay: sub.pay } : null };
};

//MARK: Servers
/** Wings' transfer token: signed with the new node's token, for this server, for 15 minutes */
const transferToken = (node: NodeRow, uuid: string) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ scope: 'transfer' })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(uuid).setIssuedAt(now).setNotBefore(now - 5).setExpirationTime(now + 15 * 60)
        .setJti(crypto.randomUUID())
        .sign(new TextEncoder().encode(node.token));
};

/** The ports a moving server has on its new node (reserved for it while it moves) */
export const movePorts = (server: Pick<ServerRow, 'id'>, nodeId: number) => all<{ ip: string, port: number }>('SELECT ip, port FROM allocations WHERE server_id = ? AND node_id = ? ORDER BY id', server.id, nodeId);

const setServerState = (id: number, s: MoveState | null) => run('UPDATE servers SET move_to = ?, move_state = ? WHERE id = ?', s?.to ?? null, s ? JSON.stringify(s) : null, id);

/** Starts moving a server to another node (with its pool): it stops, Wings sends its files; it starts once its whole pool is there */
export const moveServer = async (server: ServerRow, to: NodeRow, ports: number[], actor: { userId?: number, ip?: string }) => {
    if (server.move_to) throw new UserError('It is moving already.');
    if (server.status === 'installing') throw new UserError('Wait until it is installed.');
    const from = getNode(server.node_id)!;
    if (!to.token) throw new UserError(`${nodeLabel(to)} can't take game servers.`);
    const state: MoveState = { to: to.id, toName: nodeLabel(to), className: nodeLabel(to), started: Date.now(), done: 0, total: 0, ports };
    setServerState(server.id, state);
    logActivity({ userId: actor.userId, serverId: server.id, event: 'server:move', details: `${nodeLabel(from)} → ${nodeLabel(to)}`, ip: actor.ip });
    await runServerMove(server, from, to, state);
    return state;
};

const runServerMove = async (server: ServerRow, from: NodeRow, to: NodeRow, state: MoveState) => {
    //it stops first (through gmAdmin, so it isn't started again by itself)
    if (RUNNING.includes(one<ServerRow>('SELECT * FROM servers WHERE id = ?', server.id)!.state) && server.gm_server_id) {
        const { powerHosted } = await import('./hostedServers');
        await powerHosted(server.gm_server_id, 'stop', 'Moving to other nodes').catch(() => { });
        for (let i = 0; i < 60 && RUNNING.includes(one<ServerRow>('SELECT * FROM servers WHERE id = ?', server.id)!.state); i++) await sleep(2000);
    }
    const info = await wingsRequest<any>(from, 'GET', `/api/servers/${server.uuid}`).catch(() => null);
    state.total = Number(info?.utilization?.disk_bytes ?? 0);
    setServerState(server.id, state);
    const token = await transferToken(to, server.uuid);
    //gmAdmin's own machine: its Wings only listens on this machine, so the other node sends the files through gmAdmin
    const url = to.local ? `${(from.config_remote || hostingConfig.publicUrl()).replace(/\/+$/, '')}${LOCAL_TRANSFER_PATH}` : `${nodeBaseUrl(to)}/api/transfers`;
    await wingsRequest(from, 'POST', `/api/servers/${server.uuid}/transfer`, {
        url, token: `Bearer ${token}`, server: { uuid: server.uuid, start_on_completion: false },
    }, 60_000);
    //how far: what the new node has of it (the new node says when it is done: transferDone)
    for (;;) {
        await sleep(3000);
        const row = one<ServerRow>('SELECT * FROM servers WHERE id = ?', server.id);
        const s = stateOf((row as any)?.move_state);
        if (!row || !s) return;
        if (s.error) throw new Error(s.error);
        if (s.moved) return;
        const there = await wingsRequest<any>(to, 'GET', `/api/servers/${server.uuid}`, undefined, 8000).catch(() => null);
        if (there?.utilization?.disk_bytes !== undefined) {
            s.done = Math.min(Number(there.utilization.disk_bytes), s.total || Infinity);
            setServerState(server.id, s);
        }
        if (Date.now() - s.started > 12 * 3600_000) throw new Error('The move took too long.');
    }
};

const failServerMove = (serverId: number, why: string) => {
    const row = one<ServerRow>('SELECT * FROM servers WHERE id = ?', serverId);
    if (!row?.move_to) return;
    const s = stateOf((row as any).move_state);
    run('UPDATE servers SET move_state = ? WHERE id = ?', JSON.stringify({ ...(s ?? {}), error: why }), serverId);
    logActivity({ serverId, event: 'server:move-failed', details: why });
};

/** The new node (or the old one, on failure) told gmAdmin how the move went (Wings: /transfer/success|failure) */
export const transferDone = async (server: ServerRow, fromNode: NodeRow, ok: boolean) => {
    if (!server.move_to) return;
    const to = getNode(server.move_to);
    if (!to) return failServerMove(server.id, 'The new node is gone.');
    if (!ok) return failServerMove(server.id, `The files couldn't be moved to ${nodeLabel(to)}.`);
    if (fromNode.id !== to.id) return; //only the new node says it worked
    const s = stateOf((server as any).move_state);
    if (s) run('UPDATE servers SET move_state = ? WHERE id = ?', JSON.stringify({ ...s, moved: true, done: s.total }), server.id);
};

export const serverMoveState = (server: Pick<ServerRow, 'id'>) => stateOf(one<{ move_state: string | null }>('SELECT move_state FROM servers WHERE id = ?', server.id)?.move_state);
export const clearMoveError = (table: 'servers' | 'apps', id: number) => run(`UPDATE ${table} SET move_state = NULL WHERE id = ? AND ${table === 'servers' ? 'move_to IS NULL' : '1'}`, id);

/** Where another node sends a server moving to gmAdmin's own machine: passed on to the Wings there as it comes */
export const LOCAL_TRANSFER_PATH = '/api/gmadmin/wings-transfer';
export const localTransferMw = async (ctx: any, next: () => Promise<unknown>) => {
    if (ctx.path !== LOCAL_TRANSFER_PATH || ctx.method !== 'POST') return next();
    const local = one<NodeRow>('SELECT * FROM nodes WHERE local = 1');
    if (!local) {
        ctx.status = 404;
        return;
    }
    //Wings itself checks the transfer token (signed with its own token, for this one server)
    ctx.respond = false;
    const req = http.request({
        host: '127.0.0.1', port: local.daemon_port, path: '/api/transfers', method: 'POST',
        headers: { 'content-type': ctx.get('content-type'), authorization: ctx.get('authorization'), ...(ctx.get('content-length') ? { 'content-length': ctx.get('content-length') } : {}) },
    }, (resp) => {
        ctx.res.writeHead(resp.statusCode ?? 502, resp.headers);
        resp.pipe(ctx.res);
    });
    req.on('error', (error) => {
        if (!ctx.res.headersSent) ctx.res.writeHead(502, { 'content-type': 'application/json' });
        ctx.res.end(JSON.stringify({ error: error.message }));
    });
    ctx.req.pipe(req);
};

//MARK: Apps
const setAppState = (id: number, s: MoveState | null) => run('UPDATE apps SET move_state = ? WHERE id = ?', s ? JSON.stringify(s) : null, id);

/** Moves an app to another machine (with its pool): its agent sends it to the new machine's agent, which installs it */
export const moveApp = async (app: AppRow, to: NodeRow, actor: { userId?: number, ip?: string }) => {
    if (stateOf((app as any).move_state)?.to) throw new UserError('It is moving already.');
    const from = getNode(app.node_id)!;
    if (!agentOf(to)) throw new UserError(`${nodeLabel(to)} can't run apps.`);
    const size = await agentRequest<{ bytes: number }>(from, 'GET', `/api/apps/${encodeURIComponent(app.agent_id)}/export-size`).catch(() => ({ bytes: 0 }));
    const state: MoveState = { to: to.id, toName: nodeLabel(to), className: nodeLabel(to), started: Date.now(), done: 0, total: size.bytes };
    setAppState(app.id, state);
    logActivity({ userId: actor.userId, event: 'app:move', details: `${app.name}: ${nodeLabel(from)} → ${nodeLabel(to)}`, ip: actor.ip });
    return runAppMove(app, from, to, state);
};

const runAppMove = async (app: AppRow, from: NodeRow, to: NodeRow, state: MoveState) => {
    const src = agentOf(from)!;
    const dst = agentOf(to)!;
    const exp = await fetch(`${src.url}/api/apps/${encodeURIComponent(app.agent_id)}/export`, { method: 'POST', headers: { Authorization: `Bearer ${src.token}` } })
        .catch(() => { throw new Error(`The agent on ${nodeLabel(from)} didn't answer.`); });
    if (!exp.ok || !exp.body) throw new Error(`${nodeLabel(from)} couldn't send it: ${(await exp.text().catch(() => '')).slice(0, 200) || exp.status}`);
    //counted as it goes through
    let last = 0;
    const counted = Readable.fromWeb(exp.body as any).on('data', (chunk: Buffer) => {
        state.done += chunk.length;
        if (Date.now() - last > 2000) { last = Date.now(); setAppState(app.id, state); }
    });
    const imp = await fetch(`${dst.url}/api/apps/import?user=0`, {
        method: 'POST', headers: { Authorization: `Bearer ${dst.token}`, 'Content-Type': 'application/gzip' },
        body: (Readable as any).toWeb(counted), duplex: 'half',
    } as any).catch(() => { throw new Error(`The agent on ${nodeLabel(to)} didn't answer.`); });
    const out = await imp.json().catch(() => ({})) as any;
    if (!imp.ok || out.error) throw new Error(out.error || `${nodeLabel(to)} couldn't take it (${imp.status}).`);
    //the new machine installs and starts it: wait for that job
    for (let i = 0; i < 600; i++) {
        await sleep(3000);
        const j = await agentRequest<any>(to, 'GET', `/api/jobs/${encodeURIComponent(out.job)}`).catch(() => null);
        if (j?.done) {
            if (j.error) throw new Error(`It didn't start on ${nodeLabel(to)}: ${j.error}`);
            break;
        }
    }
    setAppState(app.id, { ...state, moved: true, done: state.total });
    return String(out.appId || app.agent_id);
};

export const appMoveState = (app: Pick<AppRow, 'id'>) => stateOf(one<{ move_state: string | null }>('SELECT move_state FROM apps WHERE id = ?', app.id)?.move_state);

//MARK: A pool
/**
 * Moves a pool, with everything in it, to another node. Its allocations there: the same number as it has (the same
 * port numbers where they are free, which games with fixed ports need). The old copies are deleted only when
 * everything arrived; if one fails, the ones that moved are deleted there and everything starts again where it was.
 */
export const movePool = async (pool: PoolRow, toNodeId: number, actor: { userId?: number, ip?: string }) => {
    const to = getNode(toNodeId);
    if (!to) throw new UserError('No such node.');
    const choice = locationChoices(pool).nodes.find((n) => n.nodeId === toNodeId);
    if (!choice || choice.result === 'no') throw new UserError(choice?.why ? `It can't move there: ${choice.why}.` : 'It can\'t move there.');
    if (pool.status === 'moving') throw new UserError('It is moving already.');
    const from = getNode(pool.node_id!)!;
    const all_ = itemsOfPool(pool.id);
    const servers = all_.filter((i) => i.kind === 'server') as unknown as ServerRow[];
    const apps = all_.filter((i) => i.kind === 'app') as unknown as AppRow[];
    for (const it of all_ as any[]) {
        let folders: any[] = [];
        try { folders = JSON.parse(it.folders || '[]'); } catch { }
        if (folders.some((f) => f.kind === 'shared' || f.shared)) throw new UserError(`${it.name} uses a shared folder of the host, which is on its machine: the pool can't move.`);
    }
    //its allocations on the new node: the same port numbers where free, else the lowest free ones
    //(its own IP stays on the old node: it gets one on the new node if its plan has one)
    const old = all<{ id: number, ip: string, port: number, server_id: number | null, app_id: number | null, notes: string | null }>('SELECT * FROM allocations WHERE pool_id = ? AND (? IS NULL OR ip != ? OR server_id IS NOT NULL OR app_id IS NOT NULL) ORDER BY port', pool.id, pool.own_ip, pool.own_ip);
    const { privateAddressOf } = await import('./nodePools');
    const privateIp = old.some((a) => a.notes === 'private') ? await privateAddressOf(to) : null;
    if (old.some((a) => a.notes === 'private') && !privateIp) throw new UserError(`${nodeLabel(to)} can't make private ports (it has no gmAdmin agent).`);
    const map = tx(() => {
        const out: { from: typeof old[number], to: { id: number, port: number } }[] = [];
        for (const a of old) {
            //a private port: made again on the new node (the same number when it's free there)
            if (a.notes === 'private') {
                const taken = !!one('SELECT id FROM allocations WHERE node_id = ? AND port = ?', to.id, a.port);
                const port = taken ? (() => { for (let p = 30000; p < 32768; p++) if (!one('SELECT id FROM allocations WHERE node_id = ? AND port = ?', to.id, p)) return p; throw new UserError(`${nodeLabel(to)} has no private ports left.`); })() : a.port;
                const id = Number(run('INSERT INTO allocations (node_id, ip, port, pool_id, notes) VALUES (?, ?, ?, ?, \'private\')', to.id, privateIp ?? a.ip, port, pool.id).lastInsertRowid);
                out.push({ from: a, to: { id, port } });
                continue;
            }
            const same = one<{ id: number, port: number }>('SELECT id, port FROM allocations WHERE node_id = ? AND port = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL', to.id, a.port);
            const pick = same ?? one<{ id: number, port: number }>('SELECT id, port FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL ORDER BY port LIMIT 1', to.id);
            if (!pick) throw new UserError(`${nodeLabel(to)} has no free ports for it.`);
            run('UPDATE allocations SET pool_id = ?, notes = ? WHERE id = ?', pool.id, a.notes, pick.id);
            out.push({ from: a, to: pick });
        }
        run('UPDATE pools SET status = ? WHERE id = ?', 'moving', pool.id);
        return out;
    });
    logActivity({ userId: actor.userId, event: 'pool:move', details: `${pool.label}: ${nodeLabel(from)} → ${nodeLabel(to)}`, ip: actor.ip });
    runPoolMove(pool, from, to, map, servers, apps, actor).catch((error) => console.warn(`Moving ${pool.label}: ${(error as Error).message}`));
    return { to: nodeLabel(to) };
};

const runPoolMove = async (pool: PoolRow, from: NodeRow, to: NodeRow, map: { from: any, to: { id: number, port: number } }[], servers: ServerRow[], apps: AppRow[], actor: { userId?: number, ip?: string }) => {
    const newIds = new Map<number, string>();
    const portsFor = (kind: 'server' | 'app', id: number) => map.filter((m) => (kind === 'server' ? m.from.server_id : m.from.app_id) === id).map((m) => m.to.port);
    try {
        for (const s of servers) await moveServer(s, to, portsFor('server', s.id), actor);
        for (const a of apps) newIds.set(a.id, await moveApp(a, to, actor));
    } catch (error) {
        const why = (error as Error).message;
        //back where it was: what moved is deleted on the new node, everything starts again on the old one
        for (const s of servers) {
            const row = one<any>('SELECT move_state FROM servers WHERE id = ?', s.id);
            if (stateOf(row?.move_state)?.moved) await wingsRequest(to, 'DELETE', `/api/servers/${s.uuid}`, undefined, 120_000).catch(() => { });
            run('UPDATE servers SET move_to = NULL, move_state = ? WHERE id = ?', JSON.stringify({ to: 0, error: why }), s.id);
        }
        for (const a of apps) {
            const id = newIds.get(a.id);
            if (id) await agentRequest(to, 'DELETE', `/api/apps/${encodeURIComponent(id)}?data=1`, undefined, 180_000).catch(() => { });
            run('UPDATE apps SET move_state = ? WHERE id = ?', JSON.stringify({ to: 0, error: why }), a.id);
            agentRequest(from, 'POST', `/api/apps/${encodeURIComponent(a.agent_id)}/start`, {}).catch(() => { });
        }
        tx(() => {
            for (const m of map) {
                if (m.from.notes === 'private') run('DELETE FROM allocations WHERE id = ?', m.to.id);
                else run('UPDATE allocations SET pool_id = NULL, notes = NULL, server_id = NULL, app_id = NULL WHERE id = ?', m.to.id);
            }
            run('UPDATE pools SET status = ? WHERE id = ?', 'active', pool.id);
        });
        const { powerHosted } = await import('./hostedServers');
        for (const s of servers) if (s.gm_server_id) await powerHosted(s.gm_server_id, 'start', 'The pool could not move').catch(() => { });
        logActivity({ userId: actor.userId, event: 'pool:move-failed', details: `${pool.label}: ${why}` });
        return;
    }
    //everything arrived: the new node is its node, the old copies go
    tx(() => {
        for (const m of map) run('UPDATE allocations SET server_id = ?, app_id = ? WHERE id = ?', m.from.server_id, m.from.app_id, m.to.id);
        for (const m of map) {
            if (m.from.notes === 'private') run('DELETE FROM allocations WHERE id = ?', m.from.id);
            else run('UPDATE allocations SET pool_id = NULL, server_id = NULL, app_id = NULL, notes = NULL WHERE id = ?', m.from.id);
        }
        if (pool.own_ip) run('DELETE FROM allocations WHERE pool_id = ? AND node_id = ? AND ip = ?', pool.id, from.id, pool.own_ip);
        run('UPDATE allocations SET pool_id = NULL WHERE pool_id = ? AND node_id = ?', pool.id, from.id);
        for (const s of servers) run('UPDATE servers SET node_id = ?, move_to = NULL, move_state = NULL WHERE id = ?', to.id, s.id);
        for (const a of apps) run('UPDATE apps SET node_id = ?, agent_id = ?, move_state = NULL WHERE id = ?', to.id, newIds.get(a.id) ?? a.agent_id, a.id);
        run('UPDATE pools SET node_id = ?, status = ?, own_ip = NULL WHERE id = ?', to.id, 'active', pool.id);
        run('UPDATE shop_subs SET node_id = ? WHERE pool_id = ? AND status IN (\'active\', \'failed\')', to.id, pool.id);
    });
    const { syncPoolPorts } = await import('./nodePools');
    const moved = getPool(pool.id);
    if (moved) syncPoolPorts(moved);
    if (moved && pool.own_ip) {
        const { giveOwnIpFromNode } = await import('./shop');
        await giveOwnIpFromNode(moved).catch(() => { });
    }
    for (const s of servers) await wingsRequest(from, 'DELETE', `/api/servers/${s.uuid}`, undefined, 120_000).catch((error) => console.warn(`Removing ${s.name} from ${nodeLabel(from)}: ${(error as Error).message}`));
    for (const a of apps) await agentRequest(from, 'DELETE', `/api/apps/${encodeURIComponent(a.agent_id)}?data=1`, undefined, 180_000).catch((error) => console.warn(`Removing ${a.name} from ${nodeLabel(from)}: ${(error as Error).message}`));
    const { applyPorts } = await import('./portSync');
    const { powerHosted } = await import('./hostedServers');
    for (const s of servers) {
        await applyPorts('server', s.id).catch(() => { });
        if (s.gm_server_id) await powerHosted(s.gm_server_id, 'start', 'Moved to another node').catch((error) => console.warn(`Starting ${s.name}: ${(error as Error).message}`));
    }
    for (const a of apps) await applyPorts('app', a.id).catch(() => { });
    logActivity({ userId: actor.userId, event: 'pool:moved', details: `${pool.label} is on ${nodeLabel(to)} now` });
    const { emitEvent } = await import('./webhooks');
    emitEvent('pool.moved', { id: pool.id, name: pool.label, from: nodeLabel(from), to: nodeLabel(to) });
};

/** How far a pool's move is: each server and app, how much of it arrived */
export const poolMoveState = (pool: PoolRow) => {
    const items = itemsOfPool(pool.id).map((i: any) => ({ kind: i.kind, name: i.name, state: stateOf(i.move_state) }));
    return { moving: pool.status === 'moving', items };
};
