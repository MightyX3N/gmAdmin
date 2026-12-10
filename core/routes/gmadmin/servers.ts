const modulename = 'WebServer:Servers';
import { checkRecipePlan, fillSlots, recipePlans, recipeSettings, sharedForPicking } from '@modules/Hosting/sharedFolders';
import { removeServerHistory, readHistory } from '@modules/Hosting/serverHistory';
import consoleFactory from '@lib/console';
import { recipesOff } from '@modules/Hosting/recipes';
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
import {
    cancelNewSub, endSubscription, freePlan, freeServerBlocked, getPlan, getSub, plansInUse, subscribe, syncOwnerPerms, checkFitsSub,
} from '@modules/Hosting/billing';
import { addServerToShare, shareAllows } from '@modules/Hosting/shares';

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
    const off = recipesOff();
    for (const entry of await listRecipeIndex()) {
        if (off.includes(entry.id)) continue;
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
                //its folders, what the host set for them, and the plans it is for (null: every plan)
                slots: recipe.slots, fixed: recipeSettings(recipe.id).folders ?? {}, plans: recipePlans(recipe),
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
        //the game's own name (from its egg), whichever way gmAdmin runs it
        game: hostedInfo?.game?.name ?? (runner.isConfigured ? txCore.gameAdapters.current.name : null),
        configured: runner.isConfigured,
        running: !runner.isIdle,
        health: status.health,
        players: txCore.fxPlayerlist.onlineCount,
        maxPlayers: ((mc) => typeof mc === 'number' ? mc : null)(txCore.cacheStore.get('fxsRuntime:maxClients')),
        //gmAdmin isn't starting it by itself until someone acts (its EULA, or it kept crashing)
        hold: txCore.fxMonitor.holdInfo,
        //servers on nodes: the account that owns it
        owner: hosted ? (one<{ username: string }>('SELECT username FROM users WHERE id = ?', hosted.owner_id)?.username ?? null) : null,
        //the plan it's paid with (a locked plan shows fewer pages)
        plan: (() => {
            const sub = hosted?.subscription_id ? getSub(hosted.subscription_id) : undefined;
            const plan = sub ? getPlan(sub.plan_id) : undefined;
            return plan && sub ? { name: plan.name, locked: !!plan.locked, free: sub.period === 'free', unpaid: sub.status === 'unpaid' } : null;
        })(),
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
        .map((s) => ({
            ...serverSummary(s),
            //what this admin may do with it from Home (start/stop)
            canControl: serverContext.run(s, () => ctx.admin.hasPermission('control.server')),
        }));
    //every server runs on a node; the built-in context (main) isn't a server
    list = list.filter((s) => s.id !== 'main');
    //apps: their live state from each machine's agent (one call per machine)
    const { appsVisibleTo, agentAppsOf, appSummary } = await import('@modules/Hosting/apps');
    const visible = await appsVisibleTo({ name: ctx.admin.name, isFullAdmin: ctx.admin.isFullAdmin });
    const nodeIds = [...new Set(visible.map((v) => v.app.node_id))];
    const nodes = new Map(nodeIds.map((id) => [id, one<any>('SELECT * FROM nodes WHERE id = ?', id)]));
    const live = new Map(await Promise.all(nodeIds.map(async (id) => [id, nodes.get(id) ? await agentAppsOf(nodes.get(id)) : null] as const)));
    const apps = visible.map(({ app, perms }) => ({
        ...appSummary(app, live.get(app.node_id)?.get(app.agent_id), nodes.get(app.node_id)),
        canControl: perms.includes('app.power'),
    }));
    return ctx.send({
        servers: list,
        //apps are listed apart: they have their own pages (/app/:id)
        apps,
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
            const me = hostingUserFor(ctx.admin.name, isFull);
            //someone who shares "make new servers" with this account: the server is theirs, on their plan
            let owner = me;
            if (body.ownerId && Number(body.ownerId) !== me.id) {
                const other = one<typeof me>('SELECT * FROM users WHERE id = ?', Number(body.ownerId));
                if (!other || !shareAllows(other.id, me.id, 'create')) throw new UserError('You can\'t make servers for that account.');
                owner = other;
            }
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
            //the recipe's folders (shared folders go with their machine), and the plans it is for
            const fill = recipe?.slots.length ? fillSlots(recipe, body.folders, { isHost: isFull, forApp: false }) : null;
            if (recipe) {
                const planId = body.subscriptionId ? getSub(Number(body.subscriptionId))?.plan_id ?? null : body.planId ? Number(body.planId) : null;
                checkRecipePlan(recipe, isFull, planId);
            }
            //on a plan: one the account has with room left, a new one paid with credits, or a free server
            let subId: number | undefined;
            let newSubId: number | undefined;
            if (body.subscriptionId) {
                const sub = getSub(Number(body.subscriptionId));
                if (!sub || sub.user_id !== owner.id) throw new UserError('That plan isn\'t yours.');
                subId = sub.id;
            } else if (body.planId) {
                const plan = getPlan(Number(body.planId));
                if (!plan) throw new UserError('That plan doesn\'t exist.');
                const size = { memory: Number(body.memory), disk: Number(body.disk), cpu: Number(body.cpu ?? 0) };
                if (body.period === 'free') {
                    if (plan.id !== freePlan()?.id) throw new UserError('That plan isn\'t free.');
                    const blocked = freeServerBlocked(owner as any, Number(gameId));
                    if (blocked) throw new UserError(blocked);
                    newSubId = subscribe(owner, plan, { source: 'free' }).id;
                } else {
                    if (!plan.self_pick && !isFull) throw new UserError('That plan can only be given by the host.');
                    //check the server fits before paying
                    const games = plan.games ? JSON.parse(plan.games) as number[] : null;
                    if (games && !games.includes(Number(gameId))) throw new UserError(`The ${plan.name} plan isn't for this game.`);
                    newSubId = subscribe(owner, plan, { period: body.period, source: 'credits' }).id;
                }
                try {
                    checkFitsSub(getSub(newSubId)!, size, { gameId: Number(gameId) });
                } catch (error) {
                    cancelNewSub(newSubId);
                    throw error;
                }
                subId = newSubId;
            } else if (!isFull && plansInUse() && !(body.pool && owner.can_create)) {
                //the account's own pool (from the host) is a choice next to plans
                throw new UserError('Pick a plan for the server.');
            }
            let out;
            try {
                out = await createHostedServer(owner, {
                    name: body.name,
                    gameId,
                    recipe,
                    memory: body.memory,
                    disk: body.disk,
                    cpu: body.cpu ?? 0,
                    //accounts pick a node of their plan's group (checked when it's made)
                    nodeId: fill?.nodeId ? undefined : (isFull || subId) ? body.nodeId || undefined : undefined,
                    mustNode: fill?.nodeId ?? undefined,
                    folders: fill?.folders,
                    environment: body.environment,
                    image: body.image,
                    startOnCompletion: !!body.startOnCompletion,
                    subscriptionId: subId,
                }, { user: me, isAdmin: isFull, ip: ctx.ip });
            } catch (error) {
                if (newSubId) cancelNewSub(newSubId);
                throw error;
            }
            //the owner gets everything on their new server (or what a locked plan allows; admins with every server already see it)
            const ownerAdmin = txCore.adminStore.getAdminByName(owner.username) as any;
            if (subId) {
                await syncOwnerPerms(subId);
            } else if (ownerAdmin && ownerAdmin.servers) {
                await txCore.adminStore.setAdminServerPerms(owner.username, out.instance.id, ownerPermissions());
            }
            //made for someone who shares with this account: this account manages it too
            if (owner.id !== me.id) await addServerToShare(owner.id, me.id, out.instance.id);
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
    const me = hostingEnabled() ? hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin) : undefined;
    const isOwner = !!hosted && !!me && (hosted.owner_id === me.id || shareAllows(hosted.owner_id, me.id, 'delete'));
    if (!ctx.admin.isFullAdmin && !isOwner) {
        return ctx.send({ error: 'Only admins with all permissions can remove servers.' });
    }
    try {
        const subId = hostedOf(id)?.subscription_id;
        if (hostedOf(id)) await removeHostedServer(id, { ip: ctx.ip }, !!(ctx.request.body as any)?.force);
        else await removeServer(id);
        //a plan with no servers left ends (nothing to pay for anymore)
        const sub = subId ? getSub(subId) : undefined;
        if (sub && !one('SELECT id FROM servers WHERE subscription_id = ? LIMIT 1', sub.id)) await endSubscription(sub, 'Its last server was removed');
        removeServerHistory(id);
        ctx.admin.logAction(`Removed server ${id}.`);
        return ctx.send({ success: true });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};


/**
 * GET /gmadmin/history?before=: what admins did on this server, newest first (100 at a time)
 */
export const serverHistoryGet = async (ctx: AuthedCtx) => {
    const srvId = serverContext.current()?.id;
    if (!srvId) return ctx.send({ error: 'No server.' });
    const before = Number(ctx.query.before) || undefined;
    const rows = readHistory(srvId, before, 101);
    return ctx.send({ rows: rows.slice(0, 100), more: rows.length > 100 });
};

/**
 * GET /gmadmin/shared-folders: the host's shared folders, for the folders a recipe gives (names and access only)
 */
export const sharedFoldersList = async (ctx: AuthedCtx) => {
    if (!ctx.admin.isFullAdmin && !hostingEnabled()) return ctx.send([]);
    return ctx.send(sharedForPicking());
};
