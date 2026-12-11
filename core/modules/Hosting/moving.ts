/**
 * Moving a server or an app to the nodes of another node class (pools.ts), when its owner is ready.
 *
 * - A game server: it stops, Wings moves its files from node to node (Wings' own server transfer: the old node
 *   sends an archive to the new one, which tells gmAdmin when it is done), and it starts there. It gets ports on
 *   the new node, so its address port can change.
 * - An app: it stops, its agent sends everything it has (its data, its recipe and settings, and its own folders on
 *   that machine) to the agent of the new machine, which installs it from that and starts it. Then it is removed
 *   from the old machine.
 * What is moving is kept on the row (move_state), so the panel can show how far it is.
 */
import consoleFactory from '@lib/console';
import { SignJWT } from 'jose';
import { Readable } from 'node:stream';
import http from 'node:http';
import { hostingConfig } from './config';
import { all, one, run, tx } from './db';
import { getNode, pickFreePorts, pickNode, UserError, type UserRow } from './servers';
import { nodeBaseUrl, wingsRequest, type NodeRow, type ServerRow } from './wings';
import { getGame } from './games';
import { logActivity } from './activity';
import { classOfNode, getClass, hasClass, listClasses } from './pools';
import { agentOf, agentRequest } from './agent';
import type { AppRow } from './apps';
const console = consoleFactory('Hosting:Moving');

export type MoveState = { to: number, toName: string, className: string, started: number, done: number, total: number, error?: string, ports?: number[] };
const stateOf = (raw: string | null | undefined): MoveState | null => {
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
};
const RUNNING = ['starting', 'running', 'stopping'];
const nodeLabel = (n: NodeRow) => n.local ? 'This machine' : n.name;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where a server or app can move: the classes its owner has, other than the one it is on */
export const moveChoices = (owner: UserRow, nodeId: number) => {
    const node = getNode(nodeId);
    const here = node ? classOfNode(node) : null;
    return {
        here: here ? { id: here.id, name: here.name } : null,
        node: node ? nodeLabel(node) : null,
        to: listClasses().filter((c) => c.id !== here?.id && hasClass(owner, c.id) && all('SELECT id FROM nodes WHERE group_id = ? AND accepts_new = 1 LIMIT 1', c.id).length)
            .map((c) => ({ id: c.id, name: c.name })),
    };
};

const checkMove = (owner: UserRow, classId: number) => {
    const c = getClass(classId);
    if (!c) throw new UserError('No such node class.');
    if (!hasClass(owner, classId)) throw new UserError(`You don't have ${c.name} nodes. Get them in Credits & billing first.`);
    return c;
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

/** Frees the ports a server was given on a node it isn't on any more (or a move that didn't happen) */
const freePortsOn = (serverId: number, node: NodeRow) => {
    if (node.auto_ports) run('DELETE FROM allocations WHERE server_id = ? AND node_id = ?', serverId, node.id);
    else run('UPDATE allocations SET server_id = NULL WHERE server_id = ? AND node_id = ?', serverId, node.id);
};

/** Starts moving a server to a node of a class: it stops, Wings sends its files, and it starts there */
export const moveServer = async (server: ServerRow, classId: number, actor: { user?: UserRow, ip?: string }) => {
    const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', server.owner_id)!;
    const c = checkMove(owner, classId);
    if (server.move_to) throw new UserError('It is moving already.');
    if (server.status === 'installing') throw new UserError('Wait until it is installed.');
    const from = getNode(server.node_id)!;
    if (from.group_id === classId) throw new UserError(`It is on ${c.name} nodes already.`);
    let folders: any[] = [];
    try { folders = JSON.parse((server as any).folders || '[]'); } catch { }
    if (folders.some((f) => f.kind === 'shared' || f.shared)) throw new UserError('It uses a shared folder of the host, which is on its machine: it can\'t move.');
    const game = getGame(server.game_id)!;
    const ports = Math.max(1, all('SELECT id FROM allocations WHERE server_id = ? AND node_id = ?', server.id, from.id).length);
    const to = pickNode(server.disk, ports, undefined, { groupId: classId, excludeNodeId: from.id });
    if (!agentOf(to) && !to.token) throw new UserError(`${nodeLabel(to)} can't take it.`);
    const autoPorts = to.auto_ports ? await pickFreePorts(to, ports, game) : null;
    //its ports on the new node, kept for it while it moves
    const got = tx(() => {
        if (autoPorts) {
            for (const port of autoPorts) {
                run('INSERT OR IGNORE INTO allocations (node_id, ip, port) VALUES (?, ?, ?)', to.id, '0.0.0.0', port);
                const row = one<{ server_id: number | null }>('SELECT server_id FROM allocations WHERE node_id = ? AND port = ?', to.id, port);
                if (row?.server_id) throw new UserError('Another server just took that port. Try again.');
                run('UPDATE allocations SET server_id = ? WHERE node_id = ? AND port = ?', server.id, to.id, port);
            }
            return autoPorts;
        }
        const free = all<{ id: number, port: number }>('SELECT id, port FROM allocations WHERE node_id = ? AND server_id IS NULL ORDER BY port LIMIT ?', to.id, ports);
        if (free.length < ports) throw new UserError(`${nodeLabel(to)} has no free ports for it.`);
        for (const a of free) run('UPDATE allocations SET server_id = ? WHERE id = ?', server.id, a.id);
        return free.map((a) => a.port);
    });
    const state: MoveState = { to: to.id, toName: nodeLabel(to), className: c.name, started: Date.now(), done: 0, total: 0, ports: got };
    setServerState(server.id, state);
    logActivity({ userId: actor.user?.id, serverId: server.id, event: 'server:move', details: `${nodeLabel(from)} → ${nodeLabel(to)} (${c.name})`, ip: actor.ip });
    runServerMove(server, from, to, state).catch((error) => {
        console.warn(`Moving ${server.name}: ${(error as Error).message}`);
        failServerMove(server.id, (error as Error).message);
    });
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
        if (!row || !s || row.move_to !== to.id || s.error) return;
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
    const to = getNode(row.move_to);
    if (to) freePortsOn(serverId, to);
    const s = stateOf((row as any).move_state);
    run('UPDATE servers SET move_to = NULL, move_state = ? WHERE id = ?', JSON.stringify({ ...(s ?? {}), error: why, to: null }), serverId);
    logActivity({ serverId, event: 'server:move-failed', details: why });
};

/** The new node (or the old one, on failure) told gmAdmin how the move went (Wings: /transfer/success|failure) */
export const transferDone = async (server: ServerRow, fromNode: NodeRow, ok: boolean) => {
    if (!server.move_to) return;
    const to = getNode(server.move_to);
    if (!to) return failServerMove(server.id, 'The new node is gone.');
    if (!ok) return failServerMove(server.id, `The files couldn't be moved to ${nodeLabel(to)}.`);
    if (fromNode.id !== to.id) return; //only the new node says it worked
    const from = getNode(server.node_id)!;
    tx(() => {
        freePortsOn(server.id, from);
        run('UPDATE servers SET node_id = ?, move_to = NULL, move_state = NULL WHERE id = ?', to.id, server.id);
    });
    logActivity({ serverId: server.id, event: 'server:moved', details: `Now on ${nodeLabel(to)}` });
    //the old node lets go of it; the panel's address follows the new port
    await wingsRequest(from, 'DELETE', `/api/servers/${server.uuid}`, undefined, 120_000).catch((error) => console.warn(`Removing ${server.name} from ${nodeLabel(from)}: ${(error as Error).message}`));
    const { syncGmPort, powerHosted } = await import('./hostedServers');
    const port = one<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? AND node_id = ? ORDER BY id LIMIT 1', server.id, to.id)?.port;
    if (port) syncGmPort(server.gm_server_id, port);
    await wingsRequest(to, 'POST', `/api/servers/${server.uuid}/sync`, {}).catch(() => { });
    if (server.gm_server_id) await powerHosted(server.gm_server_id, 'start', 'Moved to other nodes').catch((error) => console.warn(`Starting ${server.name}: ${(error as Error).message}`));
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

/** Starts moving an app to the machine of a class: its agent sends it to the new machine's agent */
export const moveApp = async (app: AppRow, classId: number, actor: { userId?: number, ip?: string }) => {
    const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', app.owner_id)!;
    const c = checkMove(owner, classId);
    if (stateOf((app as any).move_state)?.to) throw new UserError('It is moving already.');
    const from = getNode(app.node_id)!;
    if (from.group_id === classId) throw new UserError(`It is on ${c.name} nodes already.`);
    let folders: any[] = [];
    try { folders = JSON.parse((app as any).folders || '[]'); } catch { }
    if (folders.some((f) => f.kind === 'shared' || f.shared)) throw new UserError('It uses a shared folder of the host, which is on its machine: it can\'t move.');
    const to = all<NodeRow>('SELECT * FROM nodes WHERE group_id = ? AND accepts_new = 1 AND id != ? ORDER BY local DESC, id', classId, from.id).find((n) => agentOf(n));
    if (!to) throw new UserError(`No ${c.name} machine can take apps right now.`);
    const size = await agentRequest<{ bytes: number }>(from, 'GET', `/api/apps/${encodeURIComponent(app.agent_id)}/export-size`).catch(() => ({ bytes: 0 }));
    const state: MoveState = { to: to.id, toName: nodeLabel(to), className: c.name, started: Date.now(), done: 0, total: size.bytes };
    setAppState(app.id, state);
    logActivity({ userId: actor.userId, event: 'app:move', details: `${app.name}: ${nodeLabel(from)} → ${nodeLabel(to)} (${c.name})`, ip: actor.ip });
    runAppMove(app, from, to, state).catch((error) => {
        console.warn(`Moving ${app.name}: ${(error as Error).message}`);
        setAppState(app.id, { ...state, to: 0, error: (error as Error).message });
        //the app is still on its old machine: it runs there again
        agentRequest(from, 'POST', `/api/apps/${encodeURIComponent(app.agent_id)}/start`, {}).catch(() => { });
    });
    return state;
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
    run('UPDATE apps SET node_id = ?, move_state = NULL WHERE id = ?', to.id, app.id);
    //gone from the old machine, with its data there
    await agentRequest(from, 'DELETE', `/api/apps/${encodeURIComponent(app.agent_id)}?data=1`, undefined, 180_000).catch((error) => console.warn(`Removing ${app.name} from ${nodeLabel(from)}: ${(error as Error).message}`));
    logActivity({ event: 'app:moved', details: `${app.name} is on ${nodeLabel(to)} now` });
};

export const appMoveState = (app: Pick<AppRow, 'id'>) => stateOf(one<{ move_state: string | null }>('SELECT move_state FROM apps WHERE id = ?', app.id)?.move_state);
