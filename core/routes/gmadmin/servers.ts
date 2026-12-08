const modulename = 'WebServer:Servers';
import consoleFactory from '@lib/console';
import { serverContext, type ServerInstance } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { addServer, removeServer } from '@core/txAdmin';
import { createHostedServer, hostedOf, removeHostedServer } from '@modules/Hosting/hostedServers';
import { hostingEnabled, hostingUserFor, ownerPermissions } from '@modules/Hosting/accounts';
import { serverPublic, UserError } from '@modules/Hosting/servers';
import { all } from '@modules/Hosting/db';
const console = consoleFactory(modulename);


/** What the server list shows about one server */
export const serverSummary = (srv: ServerInstance) => serverContext.run(srv, () => {
    const runner = txCore.fxRunner;
    const status = txCore.fxMonitor.status;
    //a server on a node: its install state, node and address
    const hosted = srv.runner === 'wings' ? hostedOf(srv.id) : undefined;
    const hostedInfo = hosted ? serverPublic(hosted.id) : null;
    return {
        install: hosted?.status ?? null,
        node: hostedInfo?.node?.name ?? null,
        address: hostedInfo?.address ?? null,
        resources: hosted ? { memory: hosted.memory, disk: hosted.disk, cpu: hosted.cpu } : null,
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

const ownedServerIds = (adminName: string, isFull: boolean) => {
    const user = hostingUserFor(adminName, isFull);
    return all<{ gm_server_id: string }>('SELECT gm_server_id FROM servers WHERE owner_id = ? AND gm_server_id IS NOT NULL', user.id)
        .map((r) => r.gm_server_id);
};

/**
 * GET /gmadmin/servers: every server this admin can see
 */
export const serversList = async (ctx: AuthedCtx) => {
    //admins with access to some servers only see those
    let list = serverContext.list()
        .filter((s) => s.state === 'running' && ctx.admin.canAccessServer(s.id))
        .map(serverSummary);
    //the main server was never set up and other servers are used instead: it is not shown
    //("Add server > Inside gmAdmin" sets it up when wanted)
    //(a tab that is on it, to set it up, still has it)
    if (list.length > 1 && ctx.state.serverId !== 'main') list = list.filter((s) => s.id !== 'main' || s.configured);
    return ctx.send({
        servers: list,
        current: ctx.state.serverId ?? 'main',
        canManage: ctx.admin.isFullAdmin,
        //accounts that can make servers on nodes (hosting)
        canCreate: ctx.admin.isFullAdmin || (hostingEnabled() && !!hostingUserFor(ctx.admin.name, false).can_create),
        ownedIds: hostingEnabled() ? ownedServerIds(ctx.admin.name, ctx.admin.isFullAdmin) : [],
    });
};

/**
 * POST /gmadmin/servers/add: a new server, which then goes through the setup like the first one
 */
export const serversAdd = async (ctx: AuthedCtx) => {
    const body = (ctx.request.body ?? {}) as any;
    const isFull = ctx.admin.isFullAdmin;
    //with hosting on, accounts make servers on nodes in their own pool
    const asOwner = !isFull && hostingEnabled() && body.where === 'node';
    if (!isFull && !asOwner) {
        return ctx.send({ error: 'Only admins with all permissions can add servers.' });
    }
    try {
        //on a node (Wings): a game from the library, installed there and run by gmAdmin
        if (body.where === 'node') {
            const owner = hostingUserFor(ctx.admin.name, isFull);
            const out = await createHostedServer(owner, {
                name: body.name,
                gameId: body.gameId,
                memory: body.memory,
                disk: body.disk,
                cpu: body.cpu ?? 0,
                nodeId: isFull ? body.nodeId || undefined : undefined,
                environment: body.environment,
                image: body.image,
                startOnCompletion: !!body.startOnCompletion,
            }, { user: owner, isAdmin: isFull, ip: ctx.ip });
            //the owner gets everything on their new server (admins with every server already see it)
            if (!isFull && ctx.admin.serverPermissions) {
                await txCore.adminStore.setAdminServerPerms(ctx.admin.name, out.instance.id, ownerPermissions());
            }
            ctx.admin.logAction(`Added server ${out.instance.id} (${out.hosted.name}) on a node.`);
            return ctx.send({ success: true, id: out.instance.id });
        }
        //here: gmAdmin runs it itself, set up with the normal setup (the main server first, if it was never set up)
        const main = serverContext.main();
        if (main && !serverContext.run(main, () => txCore.fxRunner.isConfigured)) {
            return ctx.send({ success: true, id: main.id });
        }
        const srv = await addServer('local');
        ctx.admin.logAction(`Added server ${srv.id}.`);
        return ctx.send({ success: true, id: srv.id });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        console.error(`Failed to add a server: ${(error as Error).message}`);
        return ctx.send({ error: `Could not add the server: ${(error as Error).message}` });
    }
};

/**
 * POST /gmadmin/servers/:id/remove: stops the server and takes it out (its files are kept)
 */
export const serversRemove = async (ctx: AuthedCtx) => {
    const id = String(ctx.params.id ?? '');
    //owners can remove their own servers
    const hosted = hostedOf(id);
    const isOwner = !!hosted && hostingEnabled() && hosted.owner_id === hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin).id;
    if (!ctx.admin.isFullAdmin && !isOwner) {
        return ctx.send({ error: 'Only admins with all permissions can remove servers.' });
    }
    try {
        if (hostedOf(id)) await removeHostedServer(id, { ip: ctx.ip }, !!(ctx.request.body as any)?.force);
        else await removeServer(id);
        ctx.admin.logAction(`Removed server ${id}.`);
        return ctx.send({ success: true });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};
