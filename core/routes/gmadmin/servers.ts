const modulename = 'WebServer:Servers';
import consoleFactory from '@lib/console';
import { serverContext, type ServerInstance } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { addServer, removeServer } from '@core/txAdmin';
const console = consoleFactory(modulename);

/** Adding and removing servers is for admins with all permissions */
const MANAGE_PERM = 'all_permissions';

/** What the server list shows about one server */
export const serverSummary = (srv: ServerInstance) => serverContext.run(srv, () => {
    const runner = txCore.fxRunner;
    const status = txCore.fxMonitor.status;
    return {
        id: srv.id,
        name: txConfig.general.serverName || (srv.id === 'main' ? 'Main server' : `Server ${srv.id}`),
        runner: srv.runner,
        game: runner.isConfigured ? txCore.gameAdapters.current.name : null,
        configured: runner.isConfigured,
        running: !runner.isIdle,
        health: status.health,
        players: txCore.fxPlayerlist.onlineCount,
    };
});

/**
 * GET /gmadmin/servers: every server this admin can see
 */
export const serversList = async (ctx: AuthedCtx) => {
    const list = serverContext.list().filter((s) => s.state === 'running').map(serverSummary);
    return ctx.send({
        servers: list,
        current: ctx.state.serverId ?? 'main',
        canManage: ctx.admin.hasPermission(MANAGE_PERM),
    });
};

/**
 * POST /gmadmin/servers/add: a new server, which then goes through the setup like the first one
 */
export const serversAdd = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(MANAGE_PERM, modulename)) {
        return ctx.send({ error: 'Only admins with all permissions can add servers.' });
    }
    try {
        const srv = await addServer('local');
        ctx.admin.logAction(`Added server ${srv.id}.`);
        return ctx.send({ success: true, id: srv.id });
    } catch (error) {
        console.error(`Failed to add a server: ${(error as Error).message}`);
        return ctx.send({ error: `Could not add the server: ${(error as Error).message}` });
    }
};

/**
 * POST /gmadmin/servers/:id/remove: stops the server and takes it out (its files are kept)
 */
export const serversRemove = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(MANAGE_PERM, modulename)) {
        return ctx.send({ error: 'Only admins with all permissions can remove servers.' });
    }
    const id = String(ctx.params.id ?? '');
    try {
        await removeServer(id);
        ctx.admin.logAction(`Removed server ${id}.`);
        return ctx.send({ success: true });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};
