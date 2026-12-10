const modulename = 'WebServer:Apps';
import { appMounts, checkRecipePlan, fillSlots, recipePlans, recipeSettings } from '@modules/Hosting/sharedFolders';
import { checkWay, domainPublic, domainsFor, nameOf, namePublic, nodeIpOf, nodeWays, removeName, setHostName, setOwnName } from '@modules/Hosting/domains';
import { finishAppRecipe, getOwnApp, keepOwnApp, listAppRecipes, listOwnApps, prepareAppRecipe } from '@modules/Hosting/appRecipes';
import { nanoid } from 'nanoid';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { all, one, run } from '@modules/Hosting/db';
import { getPoolUsage, UserError, type UserRow } from '@modules/Hosting/servers';
import { agentNode, agentOf, agentRaw, agentRequest } from '@modules/Hosting/agent';
import {
    APP_PERMS, appNode, appPermsFor, fetchKindName, getApp, newAppUuid, pickAppNode, removeApp, saveApp, type AppPerm, type AppRow,
} from '@modules/Hosting/apps';
import { hostingEnabled, hostingUserFor } from '@modules/Hosting/accounts';
import {
    cancelNewSub, checkFitsSub, freePlan, freeServerBlocked, getPlan, getSub, plansInUse, subscribe, subUsage,
} from '@modules/Hosting/billing';
import { shareAllows } from '@modules/Hosting/shares';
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
    return { ...d, node: { id: node.id, name: node.local ? 'This machine' : node.name }, nodes: nodes.map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name, groupId: n.group_id })), isHost: ctx.admin.isFullAdmin, ways: nodeWays(node) };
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
    const b = body(ctx);
    const isHost = ctx.admin.isFullAdmin;
    if (!isHost && !hostingEnabled()) throw new UserError('Only the host can add apps.');
    const me = hostingUserFor(ctx.admin.name, isHost);
    let owner = me;
    if (b.ownerId && Number(b.ownerId) !== me.id) {
        const other = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(b.ownerId));
        if (!other || !shareAllows(other.id, me.id, 'create')) throw new UserError('You can\'t make apps for that account.');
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
    if (recipe) {
        const planId = b.subscriptionId ? getSub(Number(b.subscriptionId))?.plan_id ?? null : b.planId ? Number(b.planId) : null;
        checkRecipePlan(recipe, isHost, planId);
    }
    if (!custom && !isHost && !one('SELECT 1 FROM app_store WHERE store_id = ? AND for_accounts = 1', String(b.storeId ?? ''))) {
        throw new UserError('That app isn\'t offered here.');
    }
    //accounts don't pick folders on the host's NAS: an app's files stay in its own folder
    const folders: Record<string, any> = isHost ? b.folders ?? {} : {};
    if (!isHost && b.gpu) b.gpu = false;
    //the plan: like servers
    let subId: number | undefined;
    let newSubId: number | undefined;
    const size = { memory: Number(b.memory ?? 0), disk: Number(b.disk ?? 0), cpu: Number(b.cpu ?? 0) };
    if (b.subscriptionId) {
        const sub = getSub(Number(b.subscriptionId));
        if (!sub || sub.user_id !== owner.id) throw new UserError('That plan isn\'t yours.');
        subId = sub.id;
    } else if (b.planId) {
        const plan = getPlan(Number(b.planId));
        if (!plan) throw new UserError('That plan doesn\'t exist.');
        if (plan.kind === 'games') throw new UserError(`The ${plan.name} plan is for games only.`);
        if (b.period === 'free') {
            if (plan.id !== freePlan()?.id) throw new UserError('That plan isn\'t free.');
            const blocked = freeServerBlocked(owner as any);
            if (blocked) throw new UserError(blocked);
            newSubId = subscribe(owner, plan, { source: 'free' }).id;
        } else {
            if (!plan.self_pick && !isHost) throw new UserError('That plan can only be given by the host.');
            newSubId = subscribe(owner, plan, { period: b.period, source: 'credits' }).id;
        }
        subId = newSubId;
    } else if (!isHost && plansInUse() && !(b.pool && owner.can_create)) {
        throw new UserError('Pick a plan for the app.');
    }
    //not on a plan: an account's app comes out of its own pool, like its servers (apps always run)
    if (!subId && !isHost) {
        if (!owner.can_create) throw new UserError('Your account can\'t add apps. Ask the host.');
        const used = getPoolUsage(owner.id);
        //not asked: it gets what is left of the pool (like on a plan)
        if (!size.memory && owner.limit_memory !== null) size.memory = Math.max(0, owner.limit_memory - used.memory);
        if (!size.disk && owner.limit_disk !== null) size.disk = Math.max(0, owner.limit_disk - used.disk);
        if (!size.cpu && owner.limit_cpu !== null) size.cpu = Math.max(0, owner.limit_cpu - used.cpu);
        if ((owner.limit_memory !== null && !size.memory) || (owner.limit_disk !== null && !size.disk)) throw new UserError('Your account has no room left for an app. Ask the host, or remove something.');
        const over = (limit: number | null, use: number, want: number) => limit !== null && use + want > limit;
        if (over(owner.limit_memory, used.memory, size.memory)) throw new UserError(`That's more RAM than your account has left (${Math.max(0, owner.limit_memory! - used.memory)} MB).`);
        if (over(owner.limit_disk, used.disk, size.disk)) throw new UserError(`That's more storage than your account has left (${Math.max(0, owner.limit_disk! - used.disk)} MB).`);
        if (over(owner.limit_cpu, used.cpu, size.cpu)) throw new UserError('That\'s more CPU than your account has left.');
    }
    const sub = subId ? getSub(subId) : undefined;
    const plan = sub ? getPlan(sub.plan_id) : undefined;
    if (plan?.kind === 'games') {
        if (newSubId) cancelNewSub(newSubId);
        throw new UserError(`The ${plan.name} plan is for games only.`);
    }
    try {
        if (sub && plan) {
            //not asked: the app gets what is left of the plan
            const used = subUsage(sub.id);
            if (!size.memory && plan.memory) size.memory = Math.max(0, plan.memory - used.memory);
            if (!size.disk && plan.disk) size.disk = Math.max(0, plan.disk - used.disk);
            if (!size.cpu && plan.cpu) size.cpu = Math.max(0, plan.cpu - used.cpu);
            checkFitsSub(sub, size, { running: true }); //apps always run
        }
        let node: NodeRow;
        try {
            node = pickAppNode(fill?.nodeId ?? (b.nodeId ? Number(b.nodeId) : undefined), { groupId: plan?.group_id, wholeNodeId: plan?.whole && !fill?.nodeId ? sub?.node_id : null, ownerId: owner.id });
            if (fill?.nodeId && node.id !== fill.nodeId) throw new UserError('');
        } catch (error) {
            if (!fill?.nodeId) throw error;
            const n = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', fill.nodeId);
            throw new UserError(`Its shared folder is on ${n?.local ? 'this machine' : n?.name ?? 'another machine'}, which ${plan ? `the ${plan.name} plan doesn't use` : 'can\'t take this app'}.`);
        }
        const mounts = fill ? appMounts(fill.folders) : [];
        const appUuid = newAppUuid();
        //an account's store app gets folders of its own on the machine (not the folder every app of that kind shares)
        if (!isHost && !custom) {
            const sa = await agentRequest<any>(node, 'GET', `/api/store/${encodeURIComponent(String(b.storeId))}`, undefined, 30_000).catch(() => null);
            for (const f of (sa?.app?.folders ?? []) as { key: string }[]) {
                const part = f.key.replace(/\$\{[^}]*\}/g, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'data';
                folders[f.key] = { root: 'local', path: `/accounts/app-${appUuid}/${part}` };
            }
        }
        const limits = size.memory || size.cpu ? { memoryMb: size.memory || 0, cpuPercent: size.cpu || 0 } : undefined;
        const name = String(b.name ?? '').trim().slice(0, 64);
        //the way it is reached must be one its machine offers
        checkWay(node, String(b.net ?? 'home'));
        if (recipe) Object.assign(folders, await prepareAppRecipe(node, recipe, b.recipe ?? { folders: {} }));
        const ports = b.ports && typeof b.ports === 'object' ? Object.fromEntries(Object.entries(b.ports).map(([k, v]) => [k, Number(v)])) : undefined;
        const out = custom
            ? await agentRequest<{ job: string, appId: string }>(node, 'POST', '/api/custom', {
                name, compose: b.compose, page: b.page ?? {}, folders, env: b.env ?? {}, files: b.files ?? {}, net: b.net ?? 'home',
                tell: b.tell ?? [], outside: b.outside ?? [], limits, domain: b.domain, ports, mounts,
            }, 120_000)
            : await agentRequest<{ job: string, appId: string }>(node, 'POST', '/api/apps', {
                storeId: b.storeId, env: b.env ?? {}, folders, gpu: !!b.gpu, net: b.net ?? 'home', outside: b.outside ?? [], name, limits, domain: b.domain, ports, mounts,
            }, 120_000);
        const kindName = await fetchKindName(node, out.appId);
        const app = saveApp({
            uuid: appUuid, name: name || kindName || String(b.storeId ?? 'App'), kind_name: kindName, owner_id: owner.id, node_id: node.id, agent_id: out.appId,
            store_id: custom ? '' : String(b.storeId), subscription_id: subId ?? null, memory: size.memory, disk: size.disk, cpu: size.cpu,
        });
        if (fill) run('UPDATE apps SET folders = ? WHERE id = ?', JSON.stringify(fill.folders), app.id);
        if (owner.id !== me.id) {
            const { addServerToShare } = await import('@modules/Hosting/shares');
            await addServerToShare(owner.id, me.id, `app-${app.uuid}`);
        }
        //a pasted compose file the host keeps in the Library
        if (custom && isHost && b.keep) keepOwnApp(app.name, String(b.compose), b.page ?? {});
        if (recipe) finishAppRecipe(node, out.appId, out.job, recipe, b.recipe ?? { folders: {} }, { userId: owner.id, appId: app.id }).catch(() => { });
        ctx.admin.logAction(`Added the app ${app.name}${recipe ? ` (recipe: ${recipe.name})` : ''}.`);
        return { success: true, id: app.uuid, job: out.job };
    } catch (error) {
        if (newSubId) cancelNewSub(newSubId);
        throw error;
    }
});

//MARK: One app
/** GET /gmadmin/apps/:id: the app as its agent knows it, with its owner, plan and what this admin may do */
export const appGet = wrap(async (ctx) => {
    const { app, node, perms } = await appFor(ctx, 'any');
    const d = await agentRequest<any>(node, 'GET', agentPath(app));
    const sub = app.subscription_id ? getSub(app.subscription_id) : undefined;
    const plan = sub ? getPlan(sub.plan_id) : undefined;
    const owner = one<{ username: string }>('SELECT username FROM users WHERE id = ?', app.owner_id)?.username ?? null;
    return {
        ...d,
        gm: {
            id: app.uuid, name: app.name, owner, node: { id: node.id, name: node.local ? 'This machine' : node.name, ip: node.public_ip !== '0.0.0.0' ? node.public_ip : node.fqdn },
            plan: plan ? { name: plan.name, locked: !!plan.locked, free: sub?.period === 'free' } : null,
            perms, isHost: ctx.admin.isFullAdmin, isOwner: ctx.admin.isFullAdmin || one<{ id: number }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', ctx.admin.name)?.id === app.owner_id,
            limits: { memory: app.memory, disk: app.disk, cpu: app.cpu },
            //how it may be reached on its machine, and its name
            ways: nodeWays(node),
            dnsName: namePublic(nameOf(`app:${app.uuid}`)),
            domains: domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: all<{ plan_id: number }>('SELECT DISTINCT plan_id FROM subscriptions WHERE user_id = ?', app.owner_id).map((r) => r.plan_id) }).map(domainPublic),
        },
    };
});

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
    if (opts.log) ctx.admin.logAction(`${opts.log} ${app.name}.`);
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
    let domain = typeof b.domain === 'string' ? b.domain : undefined;
    if (way === 'domain' && b.name?.kind) {
        const ways = nodeWays(node);
        const ip = await nodeIpOf(node);
        if (!ip) throw new UserError('The machine\'s address isn\'t known yet (Host area → Nodes).');
        if (b.name.kind === 'host') {
            if (!ways.hostDomains) throw new UserError('Names on the host\'s domains aren\'t offered on this machine.');
            const allowed = domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: all<{ plan_id: number }>('SELECT DISTINCT plan_id FROM subscriptions WHERE user_id = ?', app.owner_id).map((r) => r.plan_id) });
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
    ctx.admin.logAction(`Changed how people reach ${app.name}${domain && way === 'domain' ? ` (${domain})` : ''}.`);
    return out ?? { success: true };
});
/** PUT /gmadmin/apps/:id/ports { changes: {"8096/tcp": 8097}, add: [{service, container, host, proto}], remove: ["7359/udp"] } */
export const appPorts = action('app.settings', 'PUT', '/ports', { log: 'Changed the ports of', timeout: 180_000 });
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
    return out;
});

/** PUT /gmadmin/apps/:id/name */
export const appRename = wrap(async (ctx) => {
    const { app } = await appFor(ctx, 'app.settings');
    const name = String(body(ctx).name ?? '').trim();
    if (!name || name.length > 64) throw new UserError('Give the app a name (up to 64 characters).');
    run('UPDATE apps SET name = ? WHERE id = ?', name, app.id);
    return { success: true };
});

/** DELETE /gmadmin/apps/:id?data=1: removes it (its own data too when asked; NAS folders never) */
export const appRemove = wrap(async (ctx) => {
    const app = getApp(param(ctx, 'id'));
    if (!app) throw new UserError('No such app.');
    const me = hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
    const isOwner = me.id === app.owner_id || shareAllows(app.owner_id, me.id, 'delete');
    if (!ctx.admin.isFullAdmin && !isOwner) throw new UserError('Only the app\'s owner can remove it.');
    await removeApp(app, String(ctx.query.data ?? '') === '1', { userId: me.id, ip: ctx.ip });
    //a plan with nothing on it anymore ends
    const sub = app.subscription_id ? getSub(app.subscription_id) : undefined;
    if (sub && !one('SELECT id FROM servers WHERE subscription_id = ? LIMIT 1', sub.id) && !one('SELECT id FROM apps WHERE subscription_id = ? LIMIT 1', sub.id)) {
        const { endSubscription } = await import('@modules/Hosting/billing');
        await endSubscription(sub, 'Its last app was removed');
    }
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
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host can do this.');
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
    const recipes = (await listAppRecipes()).filter((r) => isHost || !Object.keys(r.appFolders ?? {}).length);
    return {
        recipes: recipes.map((r) => ({
            id: r.id, name: r.name, description: r.description, app: r.app,
            folders: Object.entries(r.appFolders ?? {}).map(([key, f]) => ({ key, ask: f.ask, make: f.make })),
            setup: r.setup?.jellyfin ? { kind: 'jellyfin', libraries: r.setup.jellyfin.libraries.map((l) => l.name) } : null,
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
        playitLinked: !!out.playitLinked, isHost: ctx.admin.isFullAdmin, ways: nodeWays(node),
    };
});
/** PUT /gmadmin/own-apps/:id {forAccounts} · DELETE: the host's own apps in the Library */
export const ownAppSet = wrap(async (ctx) => {
    if (!ctx.admin.isFullAdmin) throw new UserError('Only the host changes the Library.');
    const id = Number(ctx.params.id);
    if (ctx.method === 'DELETE') {
        run('DELETE FROM own_apps WHERE id = ?', id);
        ctx.admin.logAction(`Removed an own app from the Library (${id}).`);
        return { success: true };
    }
    run('UPDATE own_apps SET for_accounts = ? WHERE id = ?', body(ctx).forAccounts ? 1 : 0, id);
    return { success: true };
});
