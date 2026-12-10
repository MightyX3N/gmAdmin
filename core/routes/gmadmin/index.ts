const modulename = 'WebServer:gmAdmin';
import { discordStatusOn } from '@modules/Hosting/builtinExtensions';
import { sfs } from '@modules/Hosting/serverFs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import fse from 'fs-extra';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import { serverContext } from '@lib/serverContext';
import { hostSteamApiKey } from '@modules/Hosting/db';
import consoleFactory from '@lib/console';
import type { AuthedCtx, InitializedCtx } from '@modules/WebServer/ctxTypes';
import { fetchCollectionItems, fetchItemDetails, GMOD_APPID } from '@modules/Workshop';
import { getGmodAddonList } from '@modules/GameAdapters/gmod/addons';
import { serverUpdater } from '@lib/serverUpdater';
const console = consoleFactory(modulename);

const ADDONS_PERM = 'commands.resources';
const sendError = (ctx: AuthedCtx, error: unknown) => {
    return ctx.send({ error: (error as Error)?.message ?? String(error) });
};
const getServerPath = () => {
    if (!txConfig.server.dataPath) throw new Error('The server is not set up yet.');
    return path.normalize(txConfig.server.dataPath);
};


/**
 * MARK: Server files update (SteamCMD)
 */
export const serverUpdateGet = async (ctx: AuthedCtx) => {
    const serverPath = txConfig.server.dataPath;
    return ctx.send({
        running: serverUpdater.running,
        log: serverUpdater.log,
        last: serverUpdater.last,
        apps: serverPath ? serverUpdater.getApps(serverPath) : [],
    });
};

export const serverUpdatePost = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('control.server', modulename)) {
        return ctx.send({ error: 'You don\'t have permission to control the server.' });
    }
    try {
        await serverUpdater.start(ctx.admin.name);
        return ctx.send({ success: true });
    } catch (error) {
        return sendError(ctx, error);
    }
};


/**
 * MARK: Game settings
 */
export const gameGet = async (ctx: AuthedCtx) => {
    const adapter = txCore.gameAdapters.current;
    const canSeeSecrets = ctx.admin.hasPermission('settings.write');
    const values = { ...txCore.gameAdapters.currentSettings };
    for (const def of adapter.settings) {
        if (def.type === 'secret' && values[def.key] && !canSeeSecrets) values[def.key] = '********';
    }
    return ctx.send({
        current: adapter.id,
        adapters: txCore.gameAdapters.list().map((a) => ({
            id: a.id,
            name: a.name,
            description: a.description,
            pluginId: a.pluginId,
            capabilities: a.capabilities,
        })),
        settings: adapter.settings,
        values,
        //on a node, settings marked fromNode are the egg's variables or the node's
        onNode: serverContext.current()?.runner === 'wings',
        serverPath: txConfig.server.dataPath,
        cfgPath: txConfig.server.cfgPath,
        startupArgs: txConfig.server.startupArgs,
        capabilities: adapter.capabilities,
        //the host's Discord status extension (each server's own bot is in its Settings → Discord)
        discordStatus: discordStatusOn(),
    });
};

export const gameSave = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('settings.write', modulename)) {
        return ctx.send({ error: 'You don\'t have permission to change settings.' });
    }
    const body = ctx.request.body as any;
    const gameId = typeof body?.game === 'string' ? body.game : txConfig.server.game;
    const adapter = txCore.gameAdapters.get(gameId);
    if (!adapter) return ctx.send({ error: 'Unknown game.' });
    if (typeof body?.values !== 'object' || body.values === null) return ctx.send({ error: 'Invalid request.' });

    //settings that aren't sent keep their current value (an API call may change one setting only)
    const current = (txConfig.server.game === adapter.id ? txConfig.server.gameSettings : {}) as Record<string, any>;
    const out: Record<string, string | number | boolean> = { ...current };
    for (const def of adapter.settings) {
        let val = body.values[def.key];
        if (val === undefined || val === null) continue;
        if (def.type === 'number') {
            val = Number(val);
            if (!Number.isFinite(val)) return ctx.send({ error: `${def.label} must be a number.` });
            if (def.min !== undefined && val < def.min) return ctx.send({ error: `${def.label} must be at least ${def.min}.` });
            if (def.max !== undefined && val > def.max) return ctx.send({ error: `${def.label} must be at most ${def.max}.` });
        } else if (def.type === 'boolean') {
            val = val === true || val === 'true';
        } else {
            val = String(val).trim();
            //Secrets shown masked stay as they were
            if (def.type === 'secret' && val === '********') {
                val = (txConfig.server.gameSettings as any)?.[def.key] ?? '';
            }
            if (val.length > 256) return ctx.send({ error: `${def.label} is too long.` });
        }
        out[def.key] = val;
    }
    //on a node the port is the one the node gave the server (Node settings change it), not a setting
    if (serverContext.current()?.runner === 'wings' && current.port !== undefined) out.port = current.port;
    if (out.workshopCollection && !/^\d{6,12}$/.test(String(out.workshopCollection))) {
        return ctx.send({ error: 'The Workshop collection must be the numeric ID (from the collection link).' });
    }

    try {
        txCore.configStore.saveConfigs({
            server: {
                game: adapter.id,
                gameSettings: out,
            },
        }, ctx.admin.name);
    } catch (error) {
        return sendError(ctx, error);
    }
    ctx.admin.logAction('Changing game settings.');
    return ctx.send({ success: true, restartNeeded: !!txCore.fxRunner.child?.isAlive });
};


/**
 * MARK: Addons
 */
export const addonsGet = async (ctx: AuthedCtx) => {
    try {
        const serverPath = getServerPath();
        const workshopFiles = new Map(txCore.workshop.items.filter((i) => i.fileName).map((i) => [i.fileName!, i]));
        const list = await getGmodAddonList(serverPath);
        return ctx.send({
            addons: list.map((a) => ({
                ...a,
                workshopId: workshopFiles.get(a.name)?.id,
                title: workshopFiles.get(a.name)?.title ?? a.title,
            })),
            serverOnline: !!txCore.fxRunner.child?.isAlive,
        });
    } catch (error) {
        return sendError(ctx, error);
    }
};

export const addonsAction = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(ADDONS_PERM, modulename)) {
        return ctx.send({ error: 'You don\'t have permission to manage addons.' });
    }
    const action = (ctx as any).params.action;
    const name = (ctx.request.body as any)?.name;
    if (typeof name !== 'string' || !/^[\w.\- ()]+$/.test(name) || name.startsWith('.')) {
        return ctx.send({ error: 'Invalid addon name.' });
    }
    if (name === 'gmadmin' || name.startsWith('gmadmin_plugin_')) {
        return ctx.send({ error: 'This addon is managed by gmAdmin.' });
    }
    try {
        const garrysmod = path.join(getServerPath(), 'garrysmod');
        const enabledPath = path.join(garrysmod, 'addons', name);
        const disabledPath = path.join(garrysmod, 'addons_disabled', name);
        if (action === 'disable') {
            if (!await sfs.exists(enabledPath)) throw new Error('Addon not found.');
            await sfs.move(enabledPath, disabledPath);
            ctx.admin.logAction(`Disabled addon ${name}`);
        } else if (action === 'enable') {
            if (!await sfs.exists(disabledPath)) throw new Error('Addon not found.');
            await sfs.move(disabledPath, enabledPath);
            ctx.admin.logAction(`Enabled addon ${name}`);
        } else if (action === 'delete') {
            const target = await sfs.exists(enabledPath) ? enabledPath : disabledPath;
            if (!await sfs.exists(target)) throw new Error('Addon not found.');
            const wsItem = txCore.workshop.items.find((i) => i.fileName === name);
            if (wsItem) {
                await txCore.workshop.removeItem(wsItem.id);
            } else {
                await sfs.rm(target);
            }
            ctx.admin.logAction(`Deleted addon ${name}`);
        } else {
            return ctx.send({ error: 'Unknown action.' });
        }
        return ctx.send({ success: true, restartNeeded: !!txCore.fxRunner.child?.isAlive });
    } catch (error) {
        return sendError(ctx, error);
    }
};


/**
 * MARK: Workshop
 */
export const workshopGet = async (ctx: AuthedCtx) => {
    const settings = txCore.gameAdapters.currentSettings;
    return ctx.send({
        items: txCore.workshop.items,
        autoUpdate: txCore.workshop.autoUpdate,
        isBusy: txCore.workshop.isBusy,
        busyText: txCore.workshop.busyText,
        log: txCore.workshop.lastLog.slice(-60),
        collection: {
            id: settings.workshopCollection || null,
            hasApiKey: !!(settings.steamApiKey || hostSteamApiKey()),
        },
    });
};

export const workshopCollectionGet = async (ctx: AuthedCtx) => {
    const id = String((ctx.query as any)?.id ?? txCore.gameAdapters.currentSettings.workshopCollection ?? '');
    if (!/^\d{6,12}$/.test(id)) return ctx.send({ items: [] });
    try {
        const ids = await fetchCollectionItems(id);
        const details: Awaited<ReturnType<typeof fetchItemDetails>> = [];
        for (let i = 0; i < ids.length; i += 100) {
            details.push(...await fetchItemDetails(ids.slice(i, i + 100)));
        }
        return ctx.send({
            items: details.map((d) => ({ id: d.id, title: d.title ?? d.id, sizeBytes: d.sizeBytes, previewUrl: d.previewUrl })),
        });
    } catch (error) {
        return sendError(ctx, error);
    }
};

/**
 * Browses the Steam Workshop of the server's game, like its public browse page on steamcommunity.com (no key needed).
 * The page carries its results as JSON (the same details as the Web API's QueryFiles).
 */
const WORKSHOP_SORTS: Record<string, string> = { subscribed: 'totaluniquesubscribers', recent: 'mostrecent', trend: 'trend' };
export const workshopBrowse = async (ctx: AuthedCtx) => {
    const q = ctx.query as Record<string, string | undefined>;
    const search = String(q.q ?? '').trim().slice(0, 200);
    const collections = q.type === 'collections';
    let sort = WORKSHOP_SORTS[String(q.sort)] ?? 'totaluniquesubscribers';
    //searching ranks by how well the text matches; collections can't be sorted by subscribers on the Workshop
    if (search && sort === 'totaluniquesubscribers') sort = 'textsearch';
    if (collections && sort === 'totaluniquesubscribers') sort = 'trend';
    const page = Math.max(1, Math.min(1000, Number(q.page) || 1));
    try {
        const html = await got('https://steamcommunity.com/workshop/browse/', {
            searchParams: {
                appid: GMOD_APPID, section: collections ? 'collections' : 'readytouseitems',
                browsesort: sort, ...(sort === 'trend' ? { days: 7 } : {}),
                ...(search ? { searchtext: search } : {}),
                numperpage: 30, p: page,
            },
            headers: { 'Accept-Language': 'en' },
            timeout: { request: 20_000 },
        }).text();
        const data = workshopBrowseData(html);
        if (!data) return ctx.send({ error: 'Could not read the Workshop page. Steam may have changed it.' });
        const items = (data.results ?? []).map((d: any) => ({
            id: String(d.publishedfileid),
            title: String(d.title ?? d.publishedfileid),
            previewUrl: d.preview_url || undefined,
            tags: (d.tags ?? []).map((t: any) => String(t.display_name ?? t.tag)).filter((t: string) => t && t !== 'Addon'),
            subscriptions: Number(d.subscriptions ?? 0) || undefined,
            sizeBytes: Number(d.file_size ?? 0) || undefined,
            children: collections ? Number(d.num_children ?? 0) : undefined,
        }));
        const current = Number(data.current_page) || page;
        return ctx.send({ items, next: items.length && current < Number(data.total_pages ?? 0) ? String(current + 1) : null, total: Number(data.total_count ?? items.length) });
    } catch (error) {
        return sendError(ctx, error);
    }
};
/** GET /gmadmin/workshop/item?id=: one Workshop item (a link or number), with Steam's type for it */
export const workshopItemInfo = async (ctx: AuthedCtx) => {
    const id = /(\d{6,12})/.exec(String((ctx.query as any).id ?? ''))?.[1];
    if (!id) return ctx.send({ error: 'Give a Workshop link or number.' });
    try {
        const [d] = await fetchItemDetails([id]);
        if (!d?.found) return ctx.send({ error: 'There is no public Workshop item with that number.' });
        if (d.appId && d.appId !== GMOD_APPID) return ctx.send({ error: 'That isn\'t a Garry\'s Mod item.' });
        return ctx.send({ id: d.id, title: d.title, previewUrl: d.previewUrl, sizeBytes: d.sizeBytes, type: d.type ?? null, collection: !!d.isCollection });
    } catch (error) {
        return sendError(ctx, error);
    }
};
/** The results in a Workshop browse page: its server-rendered data, the query named workshop_browse */
const workshopBrowseData = (html: string): any => {
    const m = /<script type="application\/json" id="valve-ssr-data"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    if (!m) return;
    const parse = (v: unknown) => typeof v === 'string' ? JSON.parse(v) : v;
    try {
        const ssr = JSON.parse(m[1]);
        const queries = parse(parse(ssr.renderContext)?.queryData)?.queries ?? [];
        return queries.find((x: any) => x?.queryKey?.[0] === 'workshop_browse')?.state?.data;
    } catch { }
};

export const workshopAction = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(ADDONS_PERM, modulename)) {
        return ctx.send({ error: 'You don\'t have permission to manage the Workshop.' });
    }
    const action = (ctx as any).params.action;
    const body = (ctx.request.body ?? {}) as any;
    try {
        if (action === 'add') {
            const inputs = typeof body.input === 'string' ? body.input.split(/[\s,]+/).filter(Boolean) : [];
            const added = await txCore.workshop.addItems(inputs, body.clientDownload !== false, ctx.admin.name);
            if (added.length) ctx.admin.logAction(`Added ${added.length} Workshop item(s): ${added.map((a) => a.id).join(', ')}`);
            if (added.length && body.download !== false) {
                txCore.workshop.downloadItems({ ids: added.map((a) => a.id) }).catch((error) => {
                    console.error(`Workshop download failed: ${(error as Error).message}`);
                });
            }
            return ctx.send({ success: true, added: added.length });
        } else if (action === 'remove') {
            await txCore.workshop.removeItem(String(body.id));
            ctx.admin.logAction(`Removed Workshop item ${body.id}`);
            return ctx.send({ success: true });
        } else if (action === 'clientDownload') {
            await txCore.workshop.setClientDownload(String(body.id), body.value === true);
            return ctx.send({ success: true });
        } else if (action === 'autoUpdate') {
            await txCore.workshop.setAutoUpdate(body.value === true);
            return ctx.send({ success: true });
        } else if (action === 'update') {
            const ids = body.id ? [String(body.id)] : undefined;
            txCore.workshop.downloadItems({ ids, onlyOutdated: !body.force && !ids }).catch((error) => {
                console.error(`Workshop download failed: ${(error as Error).message}`);
            });
            ctx.admin.logAction(ids ? `Updating Workshop item ${ids[0]}` : 'Updating Workshop items');
            return ctx.send({ success: true });
        }
        return ctx.send({ error: 'Unknown action.' });
    } catch (error) {
        return sendError(ctx, error);
    }
};


/**
 * MARK: Plugins
 */
export const pluginsGet = async (ctx: AuthedCtx) => {
    let verified: any[] = [];
    try {
        verified = await txCore.pluginManager.getVerifiedList();
    } catch (error) { }
    return ctx.send({
        installed: txCore.pluginManager.list(),
        verified,
        isBusy: txCore.pluginManager.isBusy,
    });
};

export const pluginsAction = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('all_permissions', modulename)) {
        return ctx.send({ error: 'Only admins with all permissions can manage plugins.' });
    }
    const action = (ctx as any).params.action;
    const body = (ctx.request.body ?? {}) as any;
    try {
        if (action === 'installVerified') {
            const res = await txCore.pluginManager.install({ verifiedId: String(body.id) });
            ctx.admin.logAction(`Installed verified plugin ${res.id} v${res.version}`);
            return ctx.send({ success: true, ...res });
        } else if (action === 'installUrl') {
            if (body.acceptRisk !== true) return ctx.send({ error: 'You need to accept the warning first.' });
            const res = await txCore.pluginManager.install({ url: String(body.url ?? '') });
            ctx.admin.logAction(`Installed plugin ${res.id} v${res.version} from ${body.url}`);
            return ctx.send({ success: true, ...res });
        } else if (action === 'enable' || action === 'disable') {
            txCore.pluginManager.setEnabled(String(body.id), action === 'enable');
            ctx.admin.logAction(`${action === 'enable' ? 'Enabled' : 'Disabled'} plugin ${body.id}`);
            return ctx.send({ success: true });
        } else if (action === 'remove') {
            await txCore.pluginManager.remove(String(body.id));
            ctx.admin.logAction(`Removed plugin ${body.id}`);
            return ctx.send({ success: true });
        } else if (action === 'reload') {
            txCore.pluginManager.reload(String(body.id));
            return ctx.send({ success: true });
        }
        return ctx.send({ error: 'Unknown action.' });
    } catch (error) {
        return sendError(ctx, error);
    }
};

/**
 * POST /gmadmin/plugins/upload?name=: an extension's .zip, sent as the request body
 */
export const pluginsUpload = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('all_permissions', modulename)) {
        return ctx.send({ error: 'Only admins with all permissions can manage plugins.' });
    }
    try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of ctx.req) {
            size += chunk.length;
            if (size > 100 * 1024 * 1024) return ctx.send({ error: 'The file is bigger than 100MB.' });
            chunks.push(chunk as Buffer);
        }
        const zip = Buffer.concat(chunks);
        if (zip.length < 4 || zip.readUInt32LE(0) !== 0x04034b50) return ctx.send({ error: 'That isn\'t a .zip file.' });
        const res = await txCore.pluginManager.install({ zip, fileName: String((ctx.query as any).name ?? '') });
        ctx.admin.logAction(`Installed plugin ${res.id} v${res.version} from an uploaded file`);
        return ctx.send({ success: true, ...res });
    } catch (error) {
        return sendError(ctx, error);
    }
};

/** A global extension runs in the main context, whatever server the panel looks at */
const inPluginContext = <T>(id: string, fn: () => T): T => {
    const main = serverContext.main();
    const mainPm = main?.modules?.pluginManager;
    const here = txCore.pluginManager.getPlugin(id);
    if (main && mainPm && (here?.manifest.global || (!here && mainPm.getPlugin(id)?.manifest.global))) return serverContext.run(main, fn);
    return fn();
};

export const pluginApi = async (ctx: AuthedCtx) => {
    const id = (ctx as any).params.id;
    return inPluginContext(id, () => txCore.pluginManager.handleApiRequest(ctx));
};

/**
 * Public hooks of global extensions (no login): /plugins/:id/hook/...
 */
export const pluginHook = async (ctx: InitializedCtx) => {
    const main = serverContext.main();
    if (!main?.modules?.pluginManager) return ctx.utils.error(404, 'Not found.');
    return serverContext.run(main, () => main.modules.pluginManager.handleHook(ctx));
};

/**
 * Plugin page files. HTML gets a small script with what the page needs to call its API.
 */
export const pluginPage = async (ctx: AuthedCtx) => {
    const id = (ctx as any).params.id;
    return inPluginContext(id, () => pluginPageHere(ctx, id));
};
const pluginPageHere = async (ctx: AuthedCtx, id: string) => {
    const rawPath = ((ctx as any).params[0] ?? '') as string;
    const plugin = txCore.pluginManager.getPlugin(id);
    if (!plugin?.loaded) return ctx.utils.error(404, 'Plugin not loaded.');
    const relPath = rawPath.replace(/^\/+/, '') || 'index.html';
    const filePath = path.resolve(plugin.dir, relPath);
    if (!filePath.startsWith(plugin.dir + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return ctx.utils.error(404, 'File not found.');
    }
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.html') {
        let html = await fsp.readFile(filePath, 'utf8');
        const inject = `<script>window.gmAdmin = ${JSON.stringify({
            pluginId: id,
            apiBase: `/plugins/${id}/api/`,
            csrfToken: ctx.admin.csrfToken ?? 'not_set',
            admin: ctx.admin.name,
            permissions: ctx.admin.permissions,
        }).replace(/</g, '\\u003c')};
            //pages shown inside another page (like Credits & payments) tell it how tall they are
            if (window.parent !== window) new ResizeObserver(() => window.parent.postMessage({ gmAdminPluginHeight: document.documentElement.scrollHeight, pluginId: ${JSON.stringify(id)} }, '*')).observe(document.documentElement);
        </script>`;
        html = html.includes('</head>') ? html.replace('</head>', `${inject}</head>`) : inject + html;
        ctx.type = 'text/html';
        ctx.body = html;
        return;
    }
    ctx.type = ext;
    ctx.body = fs.createReadStream(filePath);
};


