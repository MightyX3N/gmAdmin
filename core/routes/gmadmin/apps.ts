import { Readable } from 'node:stream';
const modulename = 'WebServer:Apps';
import { appMounts, checkRecipePlan, fillSlots, recipePlans, recipeSettings } from '@modules/Hosting/sharedFolders';
import { checkWay, domainPublic, domainsFor, nameOf, namePublic, nodeIpOf, nodeWays, removeName, setHostName, setOwnName } from '@modules/Hosting/domains';
import { SETTING_LISTS } from '@modules/Hosting/recipes';
import { finishAppRecipe, getOwnApp, keepOwnApp, listAppRecipes, listOwnApps, prepareAppRecipe, recipeSetupOf, retryAppRecipe } from '@modules/Hosting/appRecipes';
import { nanoid } from 'nanoid';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { all, one, run } from '@modules/Hosting/db';
import { emitEvent } from '@modules/Hosting/webhooks';
import { usedBy } from '@modules/Hosting/hostServers';
import { poolFor, UserError, type UserRow } from '@modules/Hosting/servers';
import { agentNode, agentOf, agentRaw, agentRequest } from '@modules/Hosting/agent';
import {
    APP_PERMS, appNode, appPermsFor, fetchKindName, getApp, newAppUuid, pickAppNode, removeApp, saveApp, type AppPerm, type AppRow,
} from '@modules/Hosting/apps';
import { hostingEnabled, hostingUserFor } from '@modules/Hosting/accounts';
import { appMoveState, clearMoveError } from '@modules/Hosting/moving';
import { appStartSize, checkRoom, getPool, pickNodePorts, pickPoolPorts, poolPublic, poolRuns, productIdsOf as tierIdsOf } from '@modules/Hosting/nodePools';
import { shareAllows } from '@modules/Hosting/shares';
import { tunnelOf as tunnelOfSync } from '@modules/Hosting/tunnels';
import {
    addAppHistory, allowAdd, allowRemove, appHistoryOf, appKeySet, banAdd, banRevoke, discordOf, hostBotReady, newAppKey, playerSettings,
    playersEnforced, playersOf, saveDiscord, savePlayerSettings,
} from '@modules/Hosting/appExtras';
import type { NodeRow } from '@modules/Hosting/wings';
const console = consoleFactory(modulename);

/**
 * Apps for the panel: the app store, installing an app, and everything about one app. gmAdmin checks who may do
 * what; the agent on the app's node does it.
 */
const wrap = (fn: (ctx: AuthedCtx) => Promise<unknown> | unknown) => async (ctx: AuthedCtx) => {
    try {
        const out = await fn(ctx);
        if (out === undefined) return;
        return ctx.send(out);
    } catch (error) {
        if (!(error instanceof UserError)) console.warn((error as Error).message);
        return ctx.send({ error: (error as Error).message });
    }
};
const body = (ctx: AuthedCtx) => (ctx.request.body ?? {}) as any;
const param = (ctx: AuthedCtx, name: string) => String((ctx as any).params[name] ?? '');

/** The app of the request, if this admin may do this with it */
const appFor = async (ctx: AuthedCtx, perm: AppPerm | 'any') => {
    const app = getApp(param(ctx, 'id'));
    if (!app) throw new UserError('No such app.');
    const perms = await appPermsFor(app, { name: ctx.admin.name, isFullAdmin: ctx.admin.isFullAdmin });
    if (!perms.length || (perm !== 'any' && !perms.includes(perm))) throw new UserError('You don\'t have permission for this app.');
    return { app, node: appNode(app), perms };
};
const agentPath = (app: AppRow, rest = '') => `/api/apps/${encodeURIComponent(app.agent_id)}${rest}`;

/** The machine the store is read from: gmAdmin's own, or the first with an agent */
const storeNode = () => {
    const nodes = all<NodeRow>('SELECT * FROM nodes ORDER BY local DESC, id');
    const node = nodes.find((n) => agentOf(n));
    if (!node) throw new UserError('gmAdmin\'s agent isn\'t installed yet, so there are no apps. The host can install it from the panel: Install the agent.');
    return node;
};

//MARK: Store
/** GET /gmadmin/store?q=&cat=: apps that can be added (accounts: the ones the host turned on) */
export const storeList = wrap(async (ctx) => {
    const node = storeNode();
    const q = new URLSearchParams({ q: String(ctx.query.q ?? ''), cat: String(ctx.query.cat ?? '') });
    const d = await agentRequest<any>(node, 'GET', `/api/store?${q}`);
    const on = new Set(all<{ store_id: string }>('SELECT store_id FROM app_store WHERE for_accounts = 1').map((r) => r.store_id));
    const apps = ctx.admin.isFullAdmin ? d.apps : d.apps.filter((a: any) => on.has(a.id));
    return {
        apps: apps.map((a: any) => ({ ...a, installed: undefined, forAccounts: on.has(a.id) })),
        categories: d.categories, total: d.total, loading: d.loading, isHost: ctx.admin.isFullAdmin,
    };
});

/** GET /gmadmin/store/:sid?node=: one app: what it asks, its folders, ports, and the machines it can go on */
export const storeApp = wrap(async (ctx) => {
    const sid = param(ctx, 'sid');
    if (!ctx.admin.isFullAdmin && !one('SELECT 1 FROM app_store WHERE store_id = ? AND for_accounts = 1', sid)) throw new UserError('That app isn\'t offered here.');
    const nodes = all<NodeRow>('SELECT * FROM nodes WHERE accepts_new = 1 ORDER BY local DESC, id').filter((n) => agentOf(n));
    const node = (ctx.query.node && nodes.find((n) => n.id === Number(ctx.query.node))) || nodes[0] || storeNode();
    const d = await agentRequest<any>(node, 'GET', `/api/store/${encodeURIComponent(sid)}`);
    //folders on the host's NAS are for the host's own apps
    if (!ctx.admin.isFullAdmin) d.app.folders = (d.app.folders ?? []).map((f: any) => ({ ...f, nasOnly: false }));
    return { ...d, node: { id: node.id, name: node.local ? 'This machine' : node.name }, nodes: nodes.map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name, groupId: n.group_id })), isHost: ctx.admin.isFullAdmin, ways: nodeWays(node), startSize: appStartSize(sid),
        //web addresses it can get: names on the host's domains offered to this person (and their name, for a suggestion)
        domains: domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: tierIdsOf(hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin).id) }).map(domainPublic),
        me: ctx.admin.name.toLowerCase(),
    };
});

/** GET /gmadmin/store/:sid/icon */
export const storeIcon = async (ctx: AuthedCtx) => {
    try {
        const resp = await agentRaw(storeNode(), `/api/icons/${encodeURIComponent(param(ctx, 'sid'))}`);
        if (!resp.ok) { ctx.status = 404; return; }
        ctx.set('Cache-Control', 'max-age=86400');
        ctx.type = resp.headers.get('content-type') ?? 'image/png';
        ctx.body = Buffer.from(await resp.arrayBuffer());
    } catch {
        ctx.status = 404;
    }
};

/** POST /gmadmin/store/check {compose}: a pasted compose file, what it runs (host only: a compose file can reach the whole machine) */
export const composeCheck = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host can add apps from a compose file.');
    const node = ctx.query.node ? agentNode(Number(ctx.query.node)) : storeNode();
    const out = await agentRequest<any>(node, 'POST', '/api/custom/check', { compose: String(body(ctx).compose ?? '') });
    return { ...out, ways: nodeWays(node) };
});

//MARK: Installing
/**
 * POST /gmadmin/apps: a new app. { storeId | compose, name, nodeId?, env, folders, gpu, net, outside, tell, files, page,
 * planId+period | subscriptionId | free }
 */
export const appInstall = wrap(async (ctx) => {
    const isHost = ctx.admin.isFullAdmin;
    if (!isHost && !hostingEnabled()) throw new UserError('Only the host can add apps.');
    const me = hostingUserFor(ctx.admin.name, isHost);
    return installApp(body(ctx), { me, isHost, log: (t) => ctx.admin.logAction(t) });
});

/**
 * Installs an app for an account (or for the host: hostOwned). Used by the panel, and by the application API
 * (me: the account it is for, isHost: true) to make apps in a pool it gives.
 */
export const installApp = async (b: any, opts: { me: UserRow, isHost: boolean, log: (text: string) => void }) => {
    const { me, isHost } = opts;
    let owner = me;
    if (b.ownerId && Number(b.ownerId) !== me.id) {
        const other = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(b.ownerId));
        if (!other || !(isHost || shareAllows(other.id, me.id, 'create'))) throw new UserError('You can\'t make apps for that account.');
        owner = other;
    }
    //one of the host's own apps (a kept compose file): accounts may add it when the host lets them
    if (b.ownAppId) {
        const own = getOwnApp(Number(b.ownAppId));
        if (!own || (!isHost && !own.for_accounts)) throw new UserError('That app isn\'t offered here.');
        b.compose = own.compose;
        //as the host kept it: the person adding it gives only its name, settings, ports and how it is reached
        b.page = JSON.parse(own.page || '{}');
        b.files = {};
        b.tell = [];
        b.name = b.name || own.name;
        b.keep = false;
    }
    const custom = typeof b.compose === 'string' && b.compose.trim() !== '';
    if (custom && !isHost && !b.ownAppId) throw new UserError('Only the host can add apps from a compose file.');
    //an app recipe (Jellyfin with your media): its store app, the folders it makes, its setup after
    const recipe = b.recipeId ? (await listAppRecipes()).find((r) => r.id === String(b.recipeId)) : undefined;
    if (b.recipeId && !recipe) throw new UserError('That recipe isn\'t here.');
    if (recipe) {
        if (!isHost && Object.keys(recipe.appFolders ?? {}).length) throw new UserError('Only the host can add that app: it uses folders on this machine.');
        b.storeId = recipe.app;
    }
    //the recipe's folders (shared folders go with their machine)
    const fill = recipe?.slots.length ? fillSlots(recipe, b.slotFolders, { isHost, forApp: true }) : null;
    //an account's app goes in one of its pools (one per node), like its servers; the host's own apps in none
    const hostOwned = isHost && !!b.hostOwned;
    const pool = hostOwned ? null : poolFor(owner, b.poolId, isHost);
    if (recipe) checkRecipePlan(recipe, isHost, pool?.product_id ?? null);
    if (!custom && !isHost && !one('SELECT 1 FROM app_store WHERE store_id = ? AND for_accounts = 1', String(b.storeId ?? ''))) {
        throw new UserError('That app isn\'t offered here.');
    }
    //accounts don't pick folders on the host's NAS: an app's files stay in its own folder
    const folders: Record<string, any> = isHost ? b.folders ?? {} : {};
    if (!isHost && b.gpu) b.gpu = false;
    //its size: what was asked for, else what apps of its kind used here (with some extra), else what the host set
    const size = { memory: Number(b.memory ?? 0), disk: Number(b.disk ?? 0), cpu: Number(b.cpu ?? 0) };
    if (!size.memory || !size.disk) {
        const start = appStartSize(custom ? '' : String(b.storeId ?? ''));
        if (!size.memory) size.memory = start.memory;
        if (!size.disk) size.disk = start.disk;
    }
    if (size.memory < 64 || size.disk < 64) throw new UserError('An app needs at least 64 MB of RAM and of storage.');
    if (!isHost && !owner.can_create) throw new UserError('Your account can\'t add apps. Ask the host.');
    if (pool) {
        if (!poolRuns(pool, { kind: 'app', storeId: custom ? '' : String(b.storeId ?? '') })) throw new UserError(`That app isn't part of ${pool.label}'s plan.`);
        checkRoom(pool, { memory: size.memory, disk: size.disk, cpu: size.cpu, items: 1 });
    }
    {
        //its machine: its pool's node (a shared folder from its recipe must be there); the host's own apps: picked
        let node: NodeRow;
        if (pool) {
            node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', pool.node_id)!;
            if (!node) throw new UserError('The node of that pool isn\'t there any more.');
            if (fill?.nodeId && fill.nodeId !== node.id) throw new UserError(`Its shared folder is on another node than ${pool.label}.`);
        } else {
            node = pickAppNode(fill?.nodeId ?? (isHost && b.nodeId ? Number(b.nodeId) : undefined), { groupId: null, ownerId: owner.id });
        }
        //its page's port: one of its pool's allocations (the node's free ones for the host's own apps)
        const pagePort = pool ? pickPoolPorts(pool, 1)[0] : pickNodePorts(node.id, 1)[0];
        const mounts = fill ? appMounts(fill.folders) : [];
        const appUuid = newAppUuid();
        //an account's store app gets folders of its own on the machine (not the folder every app of that kind shares)
        if (!isHost && !custom) {
            const sa = await agentRequest<any>(node, 'GET', `/api/store/${encodeURIComponent(String(b.storeId))}`, undefined, 30_000).catch(() => null);
            for (const f of (sa?.app?.folders ?? []) as { key: string }[]) {
                const part = f.key.replace(/\$\{[^}]*\}/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'data';
                folders[f.key] = { root: 'local', path: `/accounts/${owner.uuid}/app-${appUuid}/${part}` };
            }
        }
        const limits = { memoryMb: size.memory, cpuPercent: size.cpu || 0 };
        const name = String(b.name ?? '').trim().slice(0, 64);
        //the way it is reached must be one its machine offers
        checkWay(node, String(b.net ?? 'home'));
        if (recipe) Object.assign(folders, await prepareAppRecipe(node, recipe, b.recipe ?? { folders: {} }, hostOwned));
        //domainName: a web address on the host's domains (the domain itself only for the host), or the owner's own
        let pickedName: { kind: 'host', domainId: number, label: string } | { kind: 'own', fqdn: string } | null = null;
        if (String(b.net ?? '') === 'domain' && b.domainName?.kind) {
            const ways = nodeWays(node);
            if (b.domainName.kind === 'host') {
                if (!ways.hostDomains) throw new UserError('Names on the host\'s domains aren\'t offered on this machine.');
                if (!domainsFor({ isHost, planIds: tierIdsOf(owner.id) }).some((d) => d.id === Number(b.domainName.domainId))) throw new UserError('That domain isn\'t offered to you.');
                if (b.domainName.label === '@' && !isHost) throw new UserError('Only the host can use a domain itself.');
                pickedName = { kind: 'host', domainId: Number(b.domainName.domainId), label: String(b.domainName.label ?? '') };
            } else {
                if (!ways.ownDomains) throw new UserError('Own domains aren\'t offered on this machine.');
                pickedName = { kind: 'own', fqdn: String(b.domainName.fqdn ?? '') };
            }
            const ip = await nodeIpOf(node);
            if (!ip) throw new UserError('The machine\'s address isn\'t known yet (Host area → Nodes).');
            const target = `app:${appUuid}`;
            b.domain = pickedName.kind === 'host' ? await setHostName(target, pickedName.domainId, pickedName.label, { ip, port: 443 }) : await setOwnName(target, pickedName.fqdn, { ip, port: 443 });
        }
        const ports = b.ports && typeof b.ports === 'object' ? Object.fromEntries(Object.entries(b.ports).map(([k, v]) => [k, Number(v)])) : undefined;
        const out = await (custom
            ? agentRequest<{ job: string, appId: string }>(node, 'POST', '/api/custom', {
                name, compose: b.compose, page: b.page ?? {}, folders, env: b.env ?? {}, files: b.files ?? {}, net: b.net ?? 'home',
                tell: b.tell ?? [], outside: b.outside ?? [], limits, domain: b.domain, ports, mounts, account: owner.is_admin ? '' : owner.uuid, port: pagePort.port,
            }, 120_000)
            : agentRequest<{ job: string, appId: string }>(node, 'POST', '/api/apps', {
                storeId: b.storeId, env: b.env ?? {}, folders, gpu: !!b.gpu, net: b.net ?? 'home', outside: b.outside ?? [], name, limits, domain: b.domain, ports, mounts, account: owner.is_admin ? '' : owner.uuid, port: pagePort.port,
            }, 120_000)).catch(async (error) => {
            //the name made for it goes again
            if (pickedName) await removeName(`app:${appUuid}`).catch(() => { });
            throw error;
        });
        const kindName = await fetchKindName(node, out.appId);
        const app = saveApp({
            uuid: appUuid, name: name || kindName || String(b.storeId ?? 'App'), kind_name: kindName, owner_id: owner.id, node_id: node.id, agent_id: out.appId,
            store_id: custom ? '' : String(b.storeId), subscription_id: null, memory: size.memory, disk: size.disk, cpu: size.cpu,
            pool_id: pool?.id ?? null, host_owned: hostOwned ? 1 : 0,
        });
        run('UPDATE allocations SET app_id = ? WHERE id = ?', app.id, pagePort.id);
        if (fill) run('UPDATE apps SET folders = ? WHERE id = ?', JSON.stringify(fill.folders), app.id);
        if (owner.id !== me.id) {
            const { addServerToShare } = await import('@modules/Hosting/shares');
            await addServerToShare(owner.id, me.id, `app-${app.uuid}`);
        }
        //a pasted compose file the host keeps in the Library
        if (custom && isHost && b.keep) keepOwnApp(app.name, String(b.compose), b.page ?? {});
        if (recipe) finishAppRecipe(node, out.appId, out.job, recipe, b.recipe ?? { folders: {} }, { userId: owner.id, appId: app.id, appUuid: app.uuid, hostServer: hostOwned }).catch(() => { });
        if (hostOwned && b.helpers) {
            const { giveHelpers } = await import('@modules/Hosting/hostServers');
            await giveHelpers('app', app.uuid, b.helpers);
        }
        opts.log(`Added the app ${app.name}${recipe ? ` (recipe: ${recipe.name})` : ''}.`);
        watchAppInstall(node, out.job, app);
        //its other published ports get its pool's allocations once it is installed
        followJob(node, out.job).then(async () => {
            const { claimAppPorts } = await import('@modules/Hosting/portSync');
            await claimAppPorts(app.id);
        }).catch(() => { });
        return { success: true, id: app.uuid, job: out.job };
    }
};

/** Tells webhooks when an app's install is done (app.installed / app.install_failed) */
/** Waits for an agent job to finish; rejects when it failed */
const followJob = async (node: NodeRow, job: string) => {
    const started = Date.now();
    while (Date.now() - started < 30 * 60_000) {
        const j = await agentRequest<any>(node, 'GET', `/api/jobs/${encodeURIComponent(job)}`, undefined, 10_000).catch(() => null);
        if (j?.done) {
            if (j.error) throw new Error(j.error);
            return;
        }
        await new Promise((r) => setTimeout(r, 4000));
    }
    throw new Error('It took too long.');
};
const watchAppInstall = (node: NodeRow, job: string, app: AppRow) => {
    const started = Date.now();
    const look = async () => {
        if (Date.now() - started > 30 * 60_000) return;
        const j = await agentRequest<any>(node, 'GET', `/api/jobs/${encodeURIComponent(job)}`, undefined, 10_000).catch(() => null);
        if (j?.done && !j.error) return emitEvent('app.installed', { id: app.uuid, name: app.name, owner: one<{ uuid: string }>('SELECT uuid FROM users WHERE id = ?', app.owner_id)?.uuid });
        if (j?.done) return emitEvent('app.install_failed', { id: app.uuid, name: app.name, error: j.error });
        setTimeout(() => { look().catch(() => { }); }, 5000);
    };
    setTimeout(() => { look().catch(() => { }); }, 5000);
};

//MARK: One app
/** GET /gmadmin/apps/:id: the app as its agent knows it, with its owner, plan and what this admin may do */
export const appGet = wrap(async (ctx) => {
    const { app, node, perms } = await appFor(ctx, 'any');
    const d = await agentRequest<any>(node, 'GET', agentPath(app));
    const ownerRow = one<UserRow>('SELECT * FROM users WHERE id = ?', app.owner_id);
    const pool = app.pool_id ? getPool(app.pool_id) : null;
    const owner = one<{ username: string }>('SELECT username FROM users WHERE id = ?', app.owner_id)?.username ?? null;
    return {
        ...d,
        gm: {
            id: app.uuid, name: app.name, owner, node: { id: node.id, name: node.local ? 'This machine' : node.name, ip: node.public_ip !== '0.0.0.0' ? node.public_ip : node.fqdn },
            plan: pool ? { name: pool.label, locked: false, free: false } : null,
            pool: pool ? poolPublic(pool) : null,
            //Players in its menu (its Settings → Players)
            playersOn: playerSettings(app).on,
            //ways extensions add (as its node offers them), and its tunnel's address (Cloudflare Tunnel, an extension's)
            extWays: (await import('@modules/Hosting/tunnels')).extWaysFor(node, 'page'),
            tunnel: (() => { const t = tunnelOfSync(`app:${app.uuid}`); return t ? { way: t.way, address: t.address, hostname: t.target.hostname ?? null } : null; })(),
            //its node class, where it can move to, and how far a move is
            move: { state: appMoveState(app) },
            perms, isHost: ctx.admin.isFullAdmin, isOwner: ctx.admin.isFullAdmin || one<{ id: number }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', ctx.admin.name)?.id === app.owner_id,
            limits: { memory: app.memory, disk: app.disk, cpu: app.cpu },
            mine: one<{ id: number }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', ctx.admin.name)?.id === app.owner_id,
            hostOwned: !!app.host_owned,
            usedBy: usedBy('app', app),
            //how it may be reached on its machine, and its name
            ways: nodeWays(node),
            dnsName: namePublic(nameOf(`app:${app.uuid}`)),
            domains: domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: tierIdsOf(app.owner_id) }).map(domainPublic),
            //its recipe's setup after it installed (WordPress): running, done or failed
            setup: recipeSetupOf(app.uuid),
        },
    };
});

/** POST /gmadmin/apps/:id/setup/retry: its recipe's setup once more, after it failed */
export const appSetupRetry = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.settings');
    await retryAppRecipe(node, app.agent_id, { userId: app.owner_id, appId: app.id, appUuid: app.uuid });
    ctx.admin.logAction(`Set up ${app.name} again.`);
    addAppHistory(app, ctx.admin.name, 'change', 'Set it up again');
    return { success: true };
});

//MARK: Database
/** GET /gmadmin/apps/:id/database: the app's database, for the Database button (null: none gmAdmin can open) */
export const appDatabaseInfo = wrap(async (ctx) => {
    const { app, node, perms } = await appFor(ctx, 'any');
    if (!perms.includes('app.settings')) return { database: null };
    return agentRequest<any>(node, 'GET', agentPath(app, '/database'), undefined, 30_000);
});

/** DELETE /gmadmin/apps/:id/database: closes its Adminer (it also stops by itself after half an hour unused) */
export const appDatabaseClose = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.settings');
    await agentRequest(node, 'DELETE', agentPath(app, '/database'));
    return { success: true };
});

/**
 * /gmadmin/apps/:id/database/…: Adminer's pages for the app's database, passed on to the app's machine (the agent
 * runs Adminer and signs in to the database itself). Opened in its own tab from the Database button. Only
 * Adminer's own cookies go on; Adminer's own forms carry its own check against other sites, and gmAdmin's session
 * cookie isn't sent by other sites' forms (SameSite).
 */
export const appDatabasePages = async (ctx: AuthedCtx) => {
    const page = (status: number, text: string) => {
        ctx.status = status;
        ctx.type = 'html';
        ctx.body = `<!doctype html><meta charset="utf-8"><title>Database</title><p style="font-family:system-ui,sans-serif;padding:2em">${text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]!))}</p>`;
    };
    let found;
    try {
        found = await appFor(ctx, 'app.settings');
    } catch (error) {
        return page(403, (error as Error).message);
    }
    const { app, node } = found;
    const agent = agentOf(node);
    if (!agent) return page(502, 'The app\'s machine has no agent.');
    const rest = String((ctx as any).params[0] ?? '');
    const prefix = `/gmadmin/apps/${encodeURIComponent(app.uuid)}/database/`;
    const headers: Record<string, string> = { Authorization: `Bearer ${agent.token}`, 'X-GmAdmin-Prefix': prefix };
    for (const h of ['content-type', 'accept', 'accept-language', 'user-agent', 'referer']) {
        const v = ctx.get(h);
        if (v) headers[h] = v;
    }
    const cookies = (ctx.get('cookie') || '').split(/;\s*/).filter((c) => c.startsWith('adminer_'));
    if (cookies.length) headers.cookie = cookies.join('; ');
    const method = ctx.method.toUpperCase();
    let body: any;
    if (method !== 'GET' && method !== 'HEAD') {
        const raw = (ctx.request as any).rawBody;
        //forms koa-bodyparser read come as they were sent; anything else (an uploaded SQL file) is passed on as it comes
        body = typeof raw === 'string' ? raw : Readable.toWeb(ctx.req);
    }
    let resp: Response;
    try {
        resp = await fetch(`${agent.url}${agentPath(app, `/database/${rest}`)}${ctx.querystring ? `?${ctx.querystring}` : ''}`, {
            method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(10 * 60_000), ...(body && typeof body !== 'string' ? { duplex: 'half' } : {}),
        } as any);
    } catch (error) {
        return page(502, `The app's machine doesn't answer (${(error as Error).message}).`);
    }
    ctx.status = resp.status;
    for (const [k, v] of (resp.headers as any).entries() as IterableIterator<[string, string]>) {
        if (['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'].includes(k)) continue;
        ctx.set(k, v);
    }
    const setCookies = resp.headers.getSetCookie();
    if (setCookies.length) ctx.set('Set-Cookie', setCookies);
    ctx.body = resp.body ? Readable.fromWeb(resp.body as any) : '';
};

/** GET /gmadmin/apps/:id/stats: CPU, RAM and storage it uses now */
export const appStats = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'any');
    const d = await agentRequest<any>(node, 'GET', '/api/appstats', undefined, 10_000).catch(() => null);
    return { stats: d?.[app.agent_id] ?? d?.apps?.[app.agent_id] ?? null, limits: { memory: app.memory, disk: app.disk, cpu: app.cpu } };
});

/** An action on the app's agent, if this admin may */
const action = (perm: AppPerm, method: string, rest: string | ((ctx: AuthedCtx) => string), opts: { log?: string, timeout?: number, pass?: (b: any) => any } = {}) => wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, perm);
    const path = agentPath(app, typeof rest === 'function' ? rest(ctx) : rest);
    const out = await agentRequest(node, method, path, method === 'GET' || method === 'DELETE' ? undefined : (opts.pass ? opts.pass(body(ctx)) : body(ctx)), opts.timeout ?? 60_000);
    if (opts.log) {
        ctx.admin.logAction(`${opts.log} ${app.name}.`);
        addAppHistory(app, ctx.admin.name, /^(Started|Stopped|Restarted)$/.test(opts.log) ? 'power' : 'change', / (of|into)$/.test(opts.log) ? `${opts.log} the app` : opts.log);
    }
    return out ?? { success: true };
});

export const appStart = action('app.power', 'POST', '/start', { log: 'Started', timeout: 180_000 });
export const appStop = action('app.power', 'POST', '/stop', { log: 'Stopped', timeout: 180_000 });
export const appRestart = action('app.power', 'POST', '/restart', { log: 'Restarted', timeout: 180_000 });
export const appLogs = action('app.logs', 'GET', '/logs');
/**
 * GET /gmadmin/apps/:id/open: where to open the app. gmAdmin decides home or outside by the address the browser
 * uses for gmAdmin (a home address: the app's home address; else where it is reached from outside).
 */
export const appOpen = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.open');
    const host = ctx.hostname.replace(/^\[|\]$/g, '');
    const atHome = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|fe80:|f[cd][0-9a-f]{2}:)/i.test(host)
        || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa') || !host.includes('.');
    if (atHome) return agentRequest(node, 'GET', agentPath(app, '/open'));
    const d = await agentRequest<any>(node, 'GET', agentPath(app));
    const url: string | undefined = d?.net?.address?.url;
    if (d?.net?.way !== 'home' && url && url.includes('://')) return { url: url + (d.app?.urlSuffix ?? ''), frameable: false, remote: true, noGui: d.app?.noGui };
    throw new UserError(`${app.name} is only reached on the local network. To open it from outside, pick another way on its Address page.`);
});

/** GET /gmadmin/apps/:id/backups/:file/download */
export const appBackupDownload = async (ctx: AuthedCtx) => {
    try {
        const { app, node } = await appFor(ctx, 'app.backups');
        const resp = await agentRaw(node, agentPath(app, `/backups/${encodeURIComponent(param(ctx, 'file'))}/download`));
        if (!resp.ok || !resp.body) {
            ctx.status = resp.status || 500;
            ctx.body = 'That backup can\'t be downloaded.';
            return;
        }
        ctx.set('Content-Type', 'application/gzip');
        ctx.set('Content-Disposition', resp.headers.get('content-disposition') ?? 'attachment');
        const len = resp.headers.get('content-length');
        if (len) ctx.set('Content-Length', len);
        const { Readable } = await import('node:stream');
        ctx.body = Readable.fromWeb(resp.body as any);
    } catch (error) {
        ctx.status = 400;
        ctx.body = (error as Error).message;
    }
};
/**
 * PUT /gmadmin/apps/:id/net { way, domain?, name?: { kind: 'host' | 'own', domainId?, label?, fqdn? } }: how people
 * reach it, as its machine offers; a web address with HTTPS can be a name on the host's domains (gmAdmin makes the
 * DNS record) or the owner's own (checked that it points here)
 */
export const appNet = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.settings');
    const b = body(ctx);
    const way = String(b.way ?? '');
    checkWay(node, way);
    const target = `app:${app.uuid}`;
    const { openTunnel, closeTunnel } = await import('@modules/Hosting/tunnels');
    //through a tunnel gmAdmin makes (Cloudflare Tunnel with a name on one of the host's Cloudflare domains, or an
    //extension's way): the agent is told the tunnel's address
    if (way === 'cloudflare' || way.startsWith('ext:')) {
        const d = await agentRequest<any>(node, 'GET', agentPath(app, ''), undefined, 15_000);
        const port = Number(d?.port) || 0;
        if (!port) throw new UserError(`${app.name} has no page port on its machine to reach.`);
        let hostname: string | undefined;
        if (way === 'cloudflare') {
            if (b.name?.kind !== 'host') throw new UserError('Cloudflare Tunnel needs a name on one of the host\'s Cloudflare domains (Name, below).');
            const allowed = domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: tierIdsOf(app.owner_id) });
            const dom = allowed.find((x) => x.id === Number(b.name.domainId));
            if (!dom) throw new UserError('That domain isn\'t offered to you.');
            const label = String(b.name.label ?? '').trim().toLowerCase();
            if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) throw new UserError('Type the first part of the name (letters, numbers and dashes).');
            hostname = `${label}.${dom.prefix ? `${dom.prefix}.` : ''}${dom.domain}`;
            await removeName(target);
        }
        const address = await openTunnel(way, { key: target, nodeId: node.id, port, proto: 'http', name: app.name, hostname });
        const out = await agentRequest(node, 'PUT', agentPath(app, '/net'), { way: 'tunnel', tunnel: address }, 180_000);
        ctx.admin.logAction(`Changed how people reach ${app.name} (${address}).`);
        addAppHistory(app, ctx.admin.name, 'change', `Changed Address: ${way === 'cloudflare' ? 'Cloudflare Tunnel on ' : ''}${address.replace(/^https?:\/\//, '')}`);
        return out ?? { success: true };
    }
    await closeTunnel(target);
    let domain = typeof b.domain === 'string' ? b.domain : undefined;
    if (way === 'domain' && b.name?.kind) {
        const ways = nodeWays(node);
        const ip = await nodeIpOf(node);
        if (!ip) throw new UserError('The machine\'s address isn\'t known yet (Host area → Nodes).');
        if (b.name.kind === 'host') {
            if (!ways.hostDomains) throw new UserError('Names on the host\'s domains aren\'t offered on this machine.');
            const allowed = domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: tierIdsOf(app.owner_id) });
            if (!allowed.some((d) => d.id === Number(b.name.domainId))) throw new UserError('That domain isn\'t offered to you.');
            domain = await setHostName(target, Number(b.name.domainId), b.name.label, { ip, port: 443 });
        } else {
            if (!ways.ownDomains) throw new UserError('Own domains aren\'t offered on this machine.');
            domain = await setOwnName(target, b.name.fqdn, { ip, port: 443 });
        }
    }
    const out = await agentRequest(node, 'PUT', agentPath(app, '/net'), { way, domain }, 180_000);
    //a name is only for the web address
    if (way !== 'domain') await removeName(target);
    //a WordPress site is told its new address (and Sign in with gmAdmin sends people back there)
    try {
        const d = await agentRequest<any>(node, 'GET', agentPath(app, ''), undefined, 15_000);
        const a = d?.net?.address;
        const home = a?.url || a?.home;
        if (home && String(home).includes('://')) {
            const { wpSetAddress } = await import('@modules/Hosting/wordpress');
            await wpSetAddress(app.uuid, home);
        }
    } catch (error) {
        console.warn(`Address of ${app.name}: ${(error as Error).message}`);
    }
    ctx.admin.logAction(`Changed how people reach ${app.name}${domain && way === 'domain' ? ` (${domain})` : ''}.`);
    addAppHistory(app, ctx.admin.name, 'change', `Changed Address${domain && way === 'domain' ? `: ${domain}` : ''}`);
    return out ?? { success: true };
});
/** PUT /gmadmin/apps/:id/ports { changes: {"8096/tcp": 8097}, add: [{service, container, host, proto}], remove: ["7359/udp"] } */
export const appPorts = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.settings');
    const b = body(ctx);
    //an app in a pool only gets its pool's free ports
    if (app.pool_id) {
        const wanted = [...Object.values(b.changes ?? {}), ...(Array.isArray(b.add) ? b.add.map((x: any) => x.host) : [])].map(Number);
        for (const port of wanted) {
            const a = one<{ app_id: number | null, server_id: number | null }>('SELECT app_id, server_id FROM allocations WHERE pool_id = ? AND port = ? AND (notes IS NULL OR notes != \'private\')', app.pool_id, port);
            if (!a || a.server_id || (a.app_id && a.app_id !== app.id)) throw new UserError(`Port ${port} isn't a free port of its pool.`);
        }
    }
    const out = await agentRequest(node, 'PUT', agentPath(app, '/ports'), b, 180_000);
    //its allocations follow the ports it publishes now
    if (app.pool_id) {
        const d = await agentRequest<any>(node, 'GET', agentPath(app), undefined, 15_000).catch(() => null);
        const ports = ((d?.net?.ports ?? []) as any[]).filter((p) => p.host > 0 && !p.hostNet).map((p) => Number(p.host));
        run('UPDATE allocations SET app_id = NULL WHERE app_id = ? AND (notes IS NULL OR notes != \'private\')', app.id);
        for (const port of ports) run('UPDATE allocations SET app_id = ? WHERE pool_id = ? AND port = ? AND app_id IS NULL AND server_id IS NULL', app.id, app.pool_id, port);
    }
    ctx.admin.logAction(`Changed the ports of ${app.name}.`);
    addAppHistory(app, ctx.admin.name, 'change', 'Changed its ports');
    return out ?? { success: true };
});
/** PUT /gmadmin/apps/:id/main {on}: a host server becomes the main website (the machine's address on port 80) */
export const appMain = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host picks the main website.');
    const { app, node } = await appFor(ctx, 'app.settings');
    if (!app.host_owned) throw new UserError('Only a host server can be the main website.');
    const on = !!body(ctx).on;
    const out = await agentRequest<any>(node, 'PUT', agentPath(app, '/main'), { on }, 180_000);
    const home = out?.address?.url || out?.address?.home;
    if (home) {
        const { wpSetAddress } = await import('@modules/Hosting/wordpress');
        await wpSetAddress(app.uuid, home);
    }
    ctx.admin.logAction(on ? `Made ${app.name} the main website.` : `Stopped ${app.name} being the main website.`);
    return { success: true, address: home ?? null };
});
export const appLan = action('app.settings', 'PUT', '/lan', { log: 'Changed the home address of', timeout: 180_000 });
export const appGpu = action('app.settings', 'PUT', '/gpu', { log: 'Changed the GPU of', timeout: 180_000 });
export const appFolders = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host picks network folders.');
    const { app, node } = await appFor(ctx, 'app.settings');
    return agentRequest(node, 'PUT', agentPath(app, '/folders'), body(ctx), 180_000);
});
/** POST /gmadmin/apps/:id/update {noUndo}: { job } or { noSpace, message } (no room for the copy that makes undo possible) */
export const appUpdate = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.backups');
    try {
        const out = await agentRequest(node, 'POST', agentPath(app, '/update'), { noUndo: !!body(ctx).noUndo }, 60_000);
        ctx.admin.logAction(`Updated ${app.name}.`);
        addAppHistory(app, ctx.admin.name, 'change', 'Updated it');
        return out;
    } catch (error) {
        if ((error as { status?: number }).status === 409) return { noSpace: true, message: (error as Error).message };
        throw error;
    }
});
export const appBuilds = action('app.backups', 'PUT', '/builds');
export const appCheck = action('app.backups', 'POST', '/check', { timeout: 120_000 });
export const appUndo = action('app.backups', 'POST', '/undo', { log: 'Undid the last update of', timeout: 60_000 });
export const appDropUndo = action('app.backups', 'DELETE', '/undo');
export const appBackups = action('app.backups', 'GET', '/backups');
export const appBackupMake = action('app.backups', 'POST', '/backups', { log: 'Backed up', timeout: 60_000 });
export const appBackupAuto = action('app.backups', 'PUT', '/backups/auto');
export const appBackupRestore = action('app.backups', 'POST', (ctx) => `/backups/${encodeURIComponent(param(ctx, 'file'))}/restore`, { log: 'Put a backup back into', timeout: 60_000 });
export const appBackupDelete = action('app.backups', 'DELETE', (ctx) => `/backups/${encodeURIComponent(param(ctx, 'file'))}`);
export const appJob = wrap(async (ctx) => {
    const { node } = await appFor(ctx, 'any');
    return agentRequest(node, 'GET', `/api/jobs/${encodeURIComponent(param(ctx, 'jid'))}`);
});
/** GET|PUT /gmadmin/apps/:id/compose: an app made from a compose file (host only) */
export const appComposeGet = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host can change compose files.');
    const { app, node } = await appFor(ctx, 'app.settings');
    return agentRequest(node, 'GET', agentPath(app, '/compose'));
});
export const appComposeSave = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host can change compose files.');
    const { app, node } = await appFor(ctx, 'app.settings');
    const out = await agentRequest(node, 'PUT', agentPath(app, '/compose'), body(ctx), 120_000);
    ctx.admin.logAction(`Changed the compose file of ${app.name}.`);
    addAppHistory(app, ctx.admin.name, 'change', 'Changed its compose file');
    return out;
});

/** PUT /gmadmin/apps/:id/name */
/** POST /gmadmin/apps/:id/move {dismiss}: hides what went wrong with its last move (apps move with their pool) */
export const appMove = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    const me = hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
    if (!ctx.admin.isFullAdmin && me.id !== app.owner_id) throw new UserError('Only the app\'s owner can move it.');
    if (body(ctx).dismiss) {
        clearMoveError('apps', app.id);
        return { success: true };
    }
    throw new UserError('An app moves with its pool: Your pools → its pool → Location.');
});

export const appRename = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    const name = String(body(ctx).name ?? '').trim();
    if (!name || name.length > 64) throw new UserError('Give the app a name (up to 64 characters).');
    run('UPDATE apps SET name = ? WHERE id = ?', name, app.id);
    if (name !== app.name) addAppHistory(app, ctx.admin.name, 'change', `Renamed it to <b>${name.replace(/[&<>]/g, '')}</b>`);
    return { success: true };
});

/** DELETE /gmadmin/apps/:id?data=1: removes it (its own data too when asked; NAS folders never) */
export const appRemove = wrap(async (ctx) => {
    const app = getApp(param(ctx, 'id'));
    if (!app) throw new UserError('No such app.');
    const me = hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
    const isOwner = me.id === app.owner_id || shareAllows(app.owner_id, me.id, 'delete');
    if (!ctx.admin.isFullAdmin && !isOwner) throw new UserError('Only the app\'s owner can remove it.');
    const { checkDelete } = await import('@modules/Hosting/hostServers');
    checkDelete('app', app, ctx.query.confirm);
    await removeApp(app, String(ctx.query.data ?? '') === '1', { userId: me.id, ip: ctx.ip });
    ctx.admin.logAction(`Removed the app ${app.name}.`);
    return { success: true };
});

//MARK: Admins of an app
export const appAdminsGet = wrap(async (ctx) => {
    const { app, perms } = await appFor(ctx, 'any');
    const owner = one<{ username: string }>('SELECT username FROM users WHERE id = ?', app.owner_id)?.username ?? null;
    const admins = all<{ username: string, perms: string }>('SELECT username, perms FROM app_admins WHERE app_id = ? ORDER BY username', app.id)
        .map((a) => ({ name: a.username, role: 'Admin', permissions: JSON.parse(a.perms) as string[] }));
    return {
        admins: [...(owner ? [{ name: owner, role: 'Owner', permissions: null }] : []), ...admins],
        permissions: APP_PERMS.filter((p) => perms.includes(p.id)),
        canManage: ctx.admin.isFullAdmin || owner?.toLowerCase() === ctx.admin.name.toLowerCase(),
        me: ctx.admin.name,
    };
});
export const appAdminsSave = wrap(async (ctx) => {
    const { app, perms } = await appFor(ctx, 'any');
    const owner = one<{ username: string }>('SELECT username FROM users WHERE id = ?', app.owner_id)?.username;
    if (!ctx.admin.isFullAdmin && owner?.toLowerCase() !== ctx.admin.name.toLowerCase()) throw new UserError('Only the app\'s owner can change its admins.');
    const b = body(ctx);
    const name = String(b.name ?? '').trim();
    if (!/^[\w.-]{3,20}$/.test(name)) throw new UserError('Use 3 to 20 letters, numbers, dots, dashes or underscores for the name.');
    const existing = txCore.adminStore.getAdminByName(name) as any;
    if (b.remove) {
        run('DELETE FROM app_admins WHERE app_id = ? AND username = ? COLLATE NOCASE', app.id, name);
        ctx.admin.logAction(`Removed ${name} from the admins of the app ${app.name}.`);
        return { success: true };
    }
    const given = (Array.isArray(b.permissions) ? b.permissions : []).filter((p: string) => perms.includes(p as AppPerm));
    let password: string | undefined;
    if (existing && !existing.servers) throw new UserError(`${existing.name} can already manage everything.`);
    if (!existing) {
        //a new account that only manages this app
        password = nanoid(12);
        await txCore.adminStore.addAdmin(name, false, false, password, [], {});
    }
    const real = (txCore.adminStore.getAdminByName(name) as any)?.name ?? name;
    run('INSERT INTO app_admins (app_id, username, perms) VALUES (?, ?, ?) ON CONFLICT(app_id, username) DO UPDATE SET perms = excluded.perms',
        app.id, real, JSON.stringify(given));
    ctx.admin.logAction(`${existing ? 'Changed what' : 'Added'} ${real} ${existing ? 'can do with' : 'as an admin of'} the app ${app.name}.`);
    addAppHistory(app, ctx.admin.name, 'change', `${existing ? 'Changed what' : 'Added'} <b>${String(real).replace(/[&<>]/g, '')}</b> ${existing ? 'can do' : 'as an admin'}`);
    return { success: true, password };
});

//MARK: Folders (the picker; the host's NAS)
export const folderRoots = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host picks folders.');
    return agentRequest(agentNode(Number(ctx.query.node) || null), 'GET', '/api/folders/roots');
});
export const folderList = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host picks folders.');
    const q = new URLSearchParams({ root: String(ctx.query.root ?? ''), path: String(ctx.query.path ?? '') });
    return agentRequest(agentNode(Number(ctx.query.node) || null), 'GET', `/api/folders?${q}`);
});
export const folderMake = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host makes folders.');
    return agentRequest(agentNode(Number(ctx.query.node) || null), 'POST', '/api/folders', body(ctx));
});

//MARK: The host's app list
/** POST /gmadmin/store/:sid/accounts {on}: accounts can add this app (or not) */
export const storeForAccounts = wrap(async (ctx) => {
    if (!ctx.admin.hostCan('host.library')) throw new UserError('Only the host can do this.');
    const sid = String((ctx as any).params.sid ?? '');
    const on = !!body(ctx).on;
    run('INSERT INTO app_store (store_id, for_accounts) VALUES (?, ?) ON CONFLICT(store_id) DO UPDATE SET for_accounts = excluded.for_accounts', sid, on ? 1 : 0);
    ctx.admin.logAction(`${on ? 'Turned on' : 'Turned off'} the app ${sid} for accounts.`);
    return { success: true };
});


//MARK: Ready-made apps
/** GET /gmadmin/ready-apps: app recipes and the host's own apps this person may add */
export const readyApps = wrap(async (ctx) => {
    const isHost = ctx.admin.isFullAdmin;
    //accounts: recipes of store apps the host turned on for them (and none with folders anywhere on the machine)
    const on = new Set(all<{ store_id: string }>('SELECT store_id FROM app_store WHERE for_accounts = 1').map((r) => r.store_id));
    const recipes = (await listAppRecipes()).filter((r) => isHost || (!Object.keys(r.appFolders ?? {}).length && on.has(String(r.app))));
    return {
        recipes: recipes.map((r) => ({
            id: r.id, name: r.name, description: r.description, app: r.app,
            folders: Object.entries(r.appFolders ?? {}).map(([key, f]) => ({ key, ask: f.ask, make: f.make })),
            setup: r.setup?.jellyfin ? { kind: 'jellyfin', libraries: r.setup.jellyfin.libraries.map((l) => l.name) } : null,
            //what it asks before it installs (host-only ones only for the host), with the lists to pick from
            settings: (r.settings ?? []).filter((x) => isHost || !x.hostOnly).map((x) => ({
                key: x.key, ask: x.ask, kind: x.kind, hint: x.hint, default: x.default, hostOnly: x.hostOnly,
                options: x.from ? SETTING_LISTS[x.from] : undefined,
            })),
            hasHostOnly: (r.settings ?? []).some((x) => x.hostOnly),
            //its folders (readonly/readwrite/temp-folders), what the host set for them, and the plans it is for
            slots: r.slots, fixed: recipeSettings(r.id).folders ?? {}, plans: recipePlans(r),
        })),
        own: listOwnApps().filter((o) => isHost || o.for_accounts).map((o) => ({ id: o.id, name: o.name, created: o.created_at, forAccounts: !!o.for_accounts })),
    };
});
/** GET /gmadmin/own-apps/:id: one of the host's own apps, to add it (what it asks for and its taken ports; never the file itself) */
export const ownAppGet = wrap(async (ctx) => {
    const own = getOwnApp(Number(ctx.params.id));
    if (!own || (!ctx.admin.isFullAdmin && !own.for_accounts)) throw new UserError('That app isn\'t offered here.');
    const node = ctx.query.node ? agentNode(Number(ctx.query.node)) : storeNode();
    const out = await agentRequest<any>(node, 'POST', '/api/custom/check', { compose: own.compose });
    return {
        id: own.id, name: own.name, vars: out.check?.vars ?? [], clashes: out.check?.clashes ?? [], services: out.check?.services ?? [],
        playitLinked: !!out.playitLinked, isHost: ctx.admin.isFullAdmin, ways: nodeWays(node), startSize: appStartSize(''),
    };
});
/**
 * POST /gmadmin/own-apps {compose, name, page, forAccounts}: a pasted docker-compose.yml goes in the Library (nothing is
 * installed: it is added from Add server → Apps, like the store apps)
 */
export const ownAppAdd = wrap(async (ctx) => {
    if (!ctx.admin.hostCan('host.library')) throw new UserError('Only the host changes the Library.');
    const b = body(ctx);
    const compose = String(b.compose ?? '');
    if (!compose.trim()) throw new UserError('Paste a docker-compose.yml first.');
    const name = String(b.name ?? '').trim().slice(0, 64);
    if (!name) throw new UserError('Give it a name.');
    //the agent checks it the same way as when it is installed
    const check = await agentRequest<any>(storeNode(), 'POST', '/api/custom/check', { compose });
    if (!check?.check?.services?.length) throw new UserError('That compose file runs nothing.');
    const id = keepOwnApp(name, compose, b.page ?? {}, !!b.forAccounts);
    ctx.admin.logAction(`Added ${name} to the Library (a pasted docker-compose.yml).`);
    return { success: true, id };
});

/** PUT /gmadmin/own-apps/:id {forAccounts} · DELETE: the host's own apps in the Library */
export const ownAppSet = wrap(async (ctx) => {
    if (!ctx.admin.hostCan('host.library')) throw new UserError('Only the host changes the Library.');
    const id = Number(ctx.params.id);
    if (ctx.method === 'DELETE') {
        run('DELETE FROM own_apps WHERE id = ?', id);
        ctx.admin.logAction(`Removed an own app from the Library (${id}).`);
        return { success: true };
    }
    run('UPDATE own_apps SET for_accounts = ? WHERE id = ?', body(ctx).forAccounts ? 1 : 0, id);
    return { success: true };
});


//MARK: Apps like games: Console, History, Players, Discord
/** POST /gmadmin/apps/:id/console {command, part}: runs a command inside the app (as its own user); it goes in History */
export const appConsoleRun = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.settings');
    const command = String(body(ctx).command ?? '').trim();
    if (!command) throw new UserError('Type a command.');
    if (command.length > 2000) throw new UserError('That command is too long.');
    const part = String(body(ctx).part ?? '').trim();
    let out = await agentRequest<{ code: number, out: string }>(node, 'POST', agentPath(app, '/exec'), { service: part, cmd: ['sh', '-c', command], timeout: 60 }, 75_000);
    //an image without a shell (only the app's own program): the command runs as typed, split on spaces
    if (out.code === 127 && /"sh": executable file not found/.test(out.out)) {
        out = await agentRequest<{ code: number, out: string }>(node, 'POST', agentPath(app, '/exec'), { service: part, cmd: command.split(/\s+/).filter(Boolean), timeout: 60 }, 75_000);
        out.out = `(this app has no shell: the command ran as typed, without && or pipes)\n${out.out}`;
    }
    addAppHistory(app, ctx.admin.name, 'command', `Ran <code>${command.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!)).slice(0, 300)}</code> in the Console`);
    ctx.admin.logAction(`Ran a command in ${app.name}: ${command.slice(0, 200)}`);
    return { code: out.code, out: out.out };
});
/** GET /gmadmin/apps/:id/history?q=&kind=&before= */
export const appHistoryGet = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.logs');
    return appHistoryOf(app, { q: String(ctx.query.q ?? '').trim() || undefined, kind: String(ctx.query.kind ?? '') || undefined, before: Number(ctx.query.before) || undefined });
});
/** GET /gmadmin/apps/:id/players: its players, allow list and bans, and its player settings */
export const appPlayersGet = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'any');
    const d = await agentRequest<any>(node, 'GET', agentPath(app)).catch(() => null);
    return {
        ...playersOf(app), settings: playerSettings(app), enforced: await playersEnforced(app), keySet: appKeySet(app),
        logDays: d?.logDays ?? 14, apiUrl: `/api/apps/${app.uuid}/players/allowed`,
    };
});
/** PUT /gmadmin/apps/:id/players/settings {on, allowlist, enforce, logDays} */
export const appPlayersSettings = wrap(async (ctx) => {
    const { app, node } = await appFor(ctx, 'app.settings');
    const b = body(ctx);
    const before = playerSettings(app);
    const s = savePlayerSettings(app, b);
    if (b.logDays !== undefined) await agentRequest(node, 'PUT', agentPath(app, '/logs/keep'), { days: Number(b.logDays) || 14 });
    if (before.on !== s.on || before.allowlist !== s.allowlist || before.enforce !== s.enforce) {
        addAppHistory(app, ctx.admin.name, 'change', `Changed the players settings (players ${s.on ? 'on' : 'off'}${s.on && s.allowlist ? ', allow list only' : ''})`);
    }
    return { settings: s };
});
const nameOfBody = (ctx: AuthedCtx) => { const n = String(body(ctx).name ?? '').trim(); if (!n) throw new UserError('Whose? Type their account name or email.'); return n; };
export const appAllowAdd = wrap(async (ctx) => { const { app } = await appFor(ctx, 'app.settings'); return { name: allowAdd(app, nameOfBody(ctx), ctx.admin.name) }; });
export const appAllowRemove = wrap(async (ctx) => { const { app } = await appFor(ctx, 'app.settings'); allowRemove(app, Number(param(ctx, 'userId')), ctx.admin.name); return { success: true }; });
export const appBanAdd = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    const b = body(ctx);
    return { name: banAdd(app, nameOfBody(ctx), { reason: b.reason, days: b.days ? Number(b.days) : null }, ctx.admin.name) };
});
export const appBanRevoke = wrap(async (ctx) => { const { app } = await appFor(ctx, 'app.settings'); banRevoke(app, Number(param(ctx, 'banId')), ctx.admin.name); return { success: true }; });
/** POST /gmadmin/apps/:id/players/key: a new key for the players API (shown once) */
export const appPlayersKey = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    addAppHistory(app, ctx.admin.name, 'change', 'Made a new key for the players API');
    return { key: newAppKey(app) };
});
/** GET/PUT /gmadmin/apps/:id/discord: status, alerts and logs in Discord (an own bot's token is never sent back) */
export const appDiscordGet = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    const { discordExtras } = await import('@modules/Hosting/appExtras');
    return { ...discordOf(app), hostBot: hostBotReady(), extras: discordExtras(app) };
});
export const appDiscordSet = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    const d = saveDiscord(app, body(ctx));
    addAppHistory(app, ctx.admin.name, 'change', 'Changed the Discord settings');
    return d;
});
