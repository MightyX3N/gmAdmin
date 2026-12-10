const modulename = 'WebServer:HomeServer';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { all, one } from '@modules/Hosting/db';
import { UserError } from '@modules/Hosting/servers';
import { agentNode, agentOf, agentRequest } from '@modules/Hosting/agent';
import { fetchKindName, newAppUuid, saveApp } from '@modules/Hosting/apps';
import { hostingUserFor } from '@modules/Hosting/accounts';
import type { NodeRow } from '@modules/Hosting/wings';
const console = consoleFactory(modulename);

/**
 * The host's home-server pages: NAS shares, backups of apps, sharing online (playit.gg and the router) and moving
 * from ZeroOS. All of it is done by the agent on a machine (gmAdmin's own unless ?node= says another).
 */
const host = (fn: (ctx: AuthedCtx, node: NodeRow) => Promise<unknown>) => async (ctx: AuthedCtx) => {
    try {
        if (!ctx.admin.isFullAdmin) throw new UserError('Only the host can do this.');
        const out = await fn(ctx, agentNode(Number(ctx.query.node) || null));
        return ctx.send(out ?? { success: true });
    } catch (error) {
        if (!(error instanceof UserError)) console.warn((error as Error).message);
        return ctx.send({ error: (error as Error).message });
    }
};
const body = (ctx: AuthedCtx) => (ctx.request.body ?? {}) as any;
const param = (ctx: AuthedCtx, name: string) => encodeURIComponent(String((ctx as any).params[name] ?? ''));
/** The same call on the agent, with the body as sent */
const pass = (method: string, path: string | ((ctx: AuthedCtx) => string), log?: string, timeout = 60_000) => host(async (ctx, node) => {
    const p = typeof path === 'function' ? path(ctx) : path;
    const out = await agentRequest(node, method, p, method === 'GET' || method === 'DELETE' ? undefined : body(ctx), timeout);
    if (log) ctx.admin.logAction(log);
    return out;
});

/** GET /gmadmin/nas/machines: the machines with an agent, for the pages' machine picker */
export const agentMachines = host(async () => ({
    machines: all<NodeRow>('SELECT * FROM nodes ORDER BY local DESC, id').filter((n) => agentOf(n)).map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name })),
}));

//MARK: NAS & storage
/** GET /gmadmin/nas: shares, this machine's disk, the backup plan */
export const nasGet = host(async (ctx, node) => {
    const [storage, backups] = await Promise.all([
        agentRequest<any>(node, 'GET', '/api/storage'),
        agentRequest<any>(node, 'GET', '/api/backups'),
    ]);
    const roots = await agentRequest<any>(node, 'GET', '/api/folders/roots').catch(() => ({ roots: [] }));
    return { ...storage, backups, roots: roots.roots ?? roots, node: { id: node.id, name: node.local ? 'This machine' : node.name } };
});
export const nasDiscover = pass('POST', '/api/storage/discover', undefined, 30_000);
export const nasList = pass('POST', '/api/storage/list', undefined, 30_000);
export const nasAdd = pass('POST', '/api/storage/shares', 'Added a network folder.', 60_000);
export const nasRemove = pass('DELETE', (ctx) => `/api/storage/shares/${param(ctx, 'sid')}`, 'Removed a network folder.', 60_000);
export const nasReconnect = pass('POST', (ctx) => `/api/storage/shares/${param(ctx, 'sid')}/reconnect`, undefined, 60_000);
export const nasFilesNas = pass('PUT', '/api/storage/files-nas', 'Changed whether apps\' Files pages show their NAS folders.');
export const nasLogin = pass('PUT', (ctx) => `/api/storage/shares/${param(ctx, 'sid')}/login`, 'Changed a network folder\'s login.', 60_000);

//MARK: Backups of all apps
export const backupsGet = pass('GET', '/api/backups');
export const backupsPlan = pass('PUT', '/api/backups', 'Changed the backups of apps.');
export const backupsRun = pass('POST', '/api/backups/run', 'Backed up all apps.', 30_000);
export const backupsDelete = pass('DELETE', (ctx) => `/api/backups/${param(ctx, 'app')}/${param(ctx, 'file')}`);
/** POST /gmadmin/app-backups/:app/:file/install: an app that was removed, back from its backup (it becomes the host's) */
export const backupsInstall = host(async (ctx, node) => {
    const out = await agentRequest<{ job: string, appId: string }>(node, 'POST', `/api/backups/${param(ctx, 'app')}/${param(ctx, 'file')}/install`, {}, 120_000);
    return { ...out, id: await adopt(ctx, node, out.appId) };
});

/** An app the agent has that gmAdmin doesn't yet (brought back, taken over): the host's */
const adopt = async (ctx: AuthedCtx, node: NodeRow, agentId: string, name?: string, storeId?: string) => {
    const had = one<{ uuid: string }>('SELECT uuid FROM apps WHERE node_id = ? AND agent_id = ?', node.id, agentId);
    if (had) return had.uuid;
    const me = hostingUserFor(ctx.admin.name, true);
    return saveApp({
        uuid: newAppUuid(), name: name ?? agentId, owner_id: me.id, node_id: node.id, agent_id: agentId, store_id: storeId ?? '', kind_name: await fetchKindName(node, agentId),
        subscription_id: null, memory: 0, disk: 0, cpu: 0,
    }).uuid;
};

//MARK: Sharing online
/** GET /gmadmin/sharing: playit.gg, what is shared, the router; game servers on this machine that can be shared */
export const sharingGet = host(async (_ctx, node) => {
    const [sharing, router] = await Promise.all([
        agentRequest<any>(node, 'GET', '/api/sharing'),
        agentRequest<any>(node, 'GET', '/api/router', undefined, 15_000).catch((error) => ({ error: (error as Error).message })),
    ]);
    const servers = all<{ name: string, uuid: string, port: number }>(`SELECT s.name, s.uuid, a.port FROM servers s
        JOIN allocations a ON a.id = (SELECT MIN(id) FROM allocations WHERE server_id = s.id) WHERE s.node_id = ? ORDER BY s.name COLLATE NOCASE`, node.id);
    const apps = all<{ name: string, agent_id: string }>('SELECT name, agent_id FROM apps WHERE node_id = ?', node.id);
    //tunnels say the agent's app id: show gmAdmin's name
    for (const t of sharing.tunnels ?? []) {
        const app = apps.find((a) => a.agent_id === t.appId);
        if (app) t.appName = app.name;
        const server = !t.appId && servers.find((s) => s.port === t.localPort);
        if (server) t.serverName = server.name;
    }
    return { ...sharing, router, servers, node: { id: node.id, name: node.local ? 'This machine' : node.name } };
});
export const sharingClaim = pass('POST', '/api/sharing/claim');
export const sharingClaimPoll = pass('GET', '/api/sharing/claim');
export const sharingKey = pass('POST', '/api/sharing/key', 'Linked playit.gg.');
export const sharingUnlink = pass('DELETE', '/api/sharing', 'Disconnected playit.gg.');
export const sharingRefresh = pass('POST', '/api/sharing/refresh');
/** POST /gmadmin/sharing/ports {name, port, proto} | {server}: a port shared through playit.gg (a game server's ports when server is given) */
export const sharingPort = host(async (ctx, node) => {
    const b = body(ctx);
    if (b.server) {
        const server = one<{ id: number, name: string, node_id: number }>('SELECT id, name, node_id FROM servers WHERE uuid = ?', String(b.server));
        if (!server) throw new UserError('No such server.');
        const ports = all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id', server.id);
        if (!ports.length) throw new UserError(`${server.name} has no ports.`);
        const target = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', server.node_id)!;
        for (const [i, a] of ports.entries()) {
            await agentRequest(target, 'POST', '/api/sharing/ports', { name: ports.length > 1 ? `${server.name} (${i + 1})` : server.name, port: a.port, proto: 'both' });
        }
        ctx.admin.logAction(`Shared ${server.name} online.`);
        return { success: true };
    }
    const out = await agentRequest(node, 'POST', '/api/sharing/ports', { name: b.name, port: Number(b.port), proto: b.proto });
    ctx.admin.logAction(`Shared port ${b.port} online.`);
    return out;
});
export const sharingRemove = pass('DELETE', (ctx) => `/api/sharing/tunnels/${param(ctx, 'tid')}`, 'Stopped sharing a port.');
export const routerGet = pass('GET', (ctx) => `/api/router${ctx.query.fresh ? '?fresh=1' : ''}`, undefined, 20_000);
/** POST /gmadmin/sharing/forwards {name, port, proto} | {server}: the router forwards a port (a game server's ports) to the machine */
export const routerForward = host(async (ctx, node) => {
    const b = body(ctx);
    if (b.server) {
        const server = one<{ id: number, name: string, node_id: number }>('SELECT id, name, node_id FROM servers WHERE uuid = ?', String(b.server));
        if (!server) throw new UserError('No such server.');
        const target = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', server.node_id)!;
        const out = [];
        for (const a of all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id', server.id)) {
            out.push(await agentRequest(target, 'POST', '/api/router/forwards', { name: server.name, port: a.port, proto: 'both' }, 30_000));
        }
        ctx.admin.logAction(`Forwarded the ports of ${server.name}.`);
        return { forwards: out };
    }
    const out = await agentRequest(node, 'POST', '/api/router/forwards', { name: b.name, port: Number(b.port), proto: b.proto }, 30_000);
    ctx.admin.logAction(`Forwarded port ${b.port}.`);
    return out;
});
export const routerUnforward = pass('DELETE', (ctx) => `/api/router/forwards/${param(ctx, 'port')}${ctx.query.proto ? `?proto=${encodeURIComponent(String(ctx.query.proto))}` : ''}`, undefined, 30_000);

//MARK: Import from ZeroOS
export const zeroosGet = pass('GET', '/api/zeroos');
/** POST /gmadmin/import/apps/:id: an app of ZeroOS, taken over in place (it becomes the host's in gmAdmin) */
export const zeroosTakeOver = host(async (ctx, node) => {
    const out = await agentRequest<{ appId: string, problem?: string }>(node, 'POST', `/api/zeroos/apps/${param(ctx, 'id')}`, {}, 300_000);
    const detail = await agentRequest<any>(node, 'GET', `/api/apps/${encodeURIComponent(out.appId)}`).catch(() => null);
    const id = await adopt(ctx, node, out.appId, detail?.app?.name, detail?.app?.storeId);
    ctx.admin.logAction(`Took ${detail?.app?.name ?? out.appId} over from ZeroOS.`);
    return { ...out, id };
});
export const zeroosBackups = pass('GET', (ctx) => `/api/zeroos/backups?${new URLSearchParams({ root: String(ctx.query.root ?? ''), path: String(ctx.query.path ?? '') })}`);
export const zeroosBackupInstall = host(async (ctx, node) => {
    const q = new URLSearchParams({ root: String(ctx.query.root ?? ''), path: String(ctx.query.path ?? '') });
    const out = await agentRequest<{ job: string, appId: string }>(node, 'POST', `/api/zeroos/backups/${param(ctx, 'app')}/${param(ctx, 'file')}/install?${q}`, {}, 120_000);
    return { ...out, id: await adopt(ctx, node, out.appId) };
});
