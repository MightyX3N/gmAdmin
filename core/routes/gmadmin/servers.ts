const modulename = 'WebServer:Servers';
import consoleFactory from '@lib/console';
import { serverContext, type ServerInstance } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { removeServer } from '@core/txAdmin';
import { createHostedServer, hostedOf, removeHostedServer } from '@modules/Hosting/hostedServers';
import { hostingEnabled, hostingUserFor, ownerPermissions } from '@modules/Hosting/accounts';
import { serverPublic, UserError } from '@modules/Hosting/servers';
import { all, getSetting, one, setSetting } from '@modules/Hosting/db';
import { listRecipeIndex, loadRecipe, recipeLibraryEntry } from '@modules/Hosting/recipes';
import { importFromLibrary } from '@modules/Hosting/games';
import { hostingConfig } from '@modules/Hosting/config';

/**
 * GET /gmadmin/welcome: if the setup screen should show (a new gmAdmin: no servers yet, setup screen not done)
 */
export const welcomeGet = async (ctx: AuthedCtx) => {
    const servers = all<{ id: number }>('SELECT id FROM servers LIMIT 1').length;
    const show = ctx.admin.isFullAdmin && getSetting('welcome_done') !== '1' && !servers;
    return ctx.send({ show, goTo: show ? '/welcome' : '/servers' });
};

/**
 * POST /gmadmin/welcome {choice}: the setup screen is done
 */
export const welcomeDone = async (ctx: AuthedCtx) => {
    if (!ctx.admin.isFullAdmin) return ctx.send({ error: 'Only admins with all permissions can do this.' });
    const choice = String((ctx.request.body as any)?.choice ?? '').slice(0, 64);
    setSetting('welcome_done', '1');
    ctx.admin.logAction(`Finished the setup screen (${choice || 'nothing chosen'}).`);
    return ctx.send({ success: true });
};

/**
 * GET /gmadmin/recipes: games set up a certain way (OpenRP on Garry's Mod...), with the game each is for
 */
export const recipesList = async (ctx: AuthedCtx) => {
    const isFull = ctx.admin.isFullAdmin;
    if (!isFull && !hostingEnabled()) return ctx.send([]);
    const out = [];
    for (const entry of await listRecipeIndex()) {
        try {
            const recipe = await loadRecipe(entry.id);
            const lib = recipeLibraryEntry(recipe);
            if (!lib) continue;
            const game = one<{ id: number, enabled: number }>('SELECT id, enabled FROM games WHERE uuid = ?', lib.uuid);
            //accounts only get recipes for games the host made available
            if (!isFull && !game?.enabled) continue;
            out.push({
                id: recipe.id,
                name: recipe.name,
                description: recipe.description,
                author: recipe.author,
                variables: recipe.variables,
                game: { uuid: lib.uuid, name: lib.name, file: lib.file, id: game?.id ?? null },
            });
        } catch (error) {
            console.warn(`Recipe ${entry.id}: ${(error as Error).message}`);
        }
    }
    return ctx.send(out);
};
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
    //every server runs on a node; the built-in context (main) isn't a server
    list = list.filter((s) => s.id !== 'main');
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
        //every server runs on a node (Wings): a game from the library, installed there and run by gmAdmin
        if (body.where !== 'node') throw new UserError('Servers run on nodes (where: "node").');
        {
            const owner = hostingUserFor(ctx.admin.name, isFull);
            //made from a recipe: its game (added from the library if it isn't yet, for admins)
            const recipe = body.recipe ? await loadRecipe(String(body.recipe)) : undefined;
            let gameId = body.gameId;
            if (recipe && !gameId) {
                const lib = recipeLibraryEntry(recipe);
                if (!lib) throw new UserError(`The game of the recipe "${recipe.name}" isn't in the game library.`);
                gameId = one<{ id: number }>('SELECT id FROM games WHERE uuid = ?', lib.uuid)?.id;
                if (!gameId && isFull) gameId = importFromLibrary(hostingConfig.eggsDir, lib.file);
                if (!gameId) throw new UserError('That game is not available.');
            }
            const out = await createHostedServer(owner, {
                name: body.name,
                gameId,
                recipe,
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
