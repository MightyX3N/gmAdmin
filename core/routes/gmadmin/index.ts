const modulename = 'WebServer:gmAdmin';
import { sfs } from '@modules/Hosting/serverFs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import fse from 'fs-extra';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import consoleFactory from '@lib/console';
import type { AuthedCtx, InitializedCtx } from '@modules/WebServer/ctxTypes';
import { fetchCollectionItems, fetchItemDetails } from '@modules/Workshop';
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
        serverPath: txConfig.server.dataPath,
        cfgPath: txConfig.server.cfgPath,
        startupArgs: txConfig.server.startupArgs,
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

    const out: Record<string, string | number | boolean> = {};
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
            hasApiKey: !!settings.steamApiKey,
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
            ctx.admin.logAction(`Added ${added.length} Workshop item(s): ${added.map((a) => a.id).join(', ')}`);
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

export const pluginApi = async (ctx: AuthedCtx) => {
    return txCore.pluginManager.handleApiRequest(ctx);
};

/**
 * Plugin page files. HTML gets a small script with what the page needs to call its API.
 */
export const pluginPage = async (ctx: AuthedCtx) => {
    const id = (ctx as any).params.id;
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
        }).replace(/</g, '\\u003c')};</script>`;
        html = html.includes('</head>') ? html.replace('</head>', `${inject}</head>`) : inject + html;
        ctx.type = 'text/html';
        ctx.body = html;
        return;
    }
    ctx.type = ext;
    ctx.body = fs.createReadStream(filePath);
};


/**
 * MARK: Recipes
 */
const REMOTE_RECIPES_INDEX = 'https://raw.githubusercontent.com/MightyX3N/gmAdmin/main/recipes/index.json';
export const recipesIndex = async (ctx: InitializedCtx) => {
    let list: any[] = [];
    try {
        list = JSON.parse(await fsp.readFile(path.join(txEnv.txaPath, 'recipes', 'index.json'), 'utf8'));
    } catch (error) { }
    //Newer recipes published in the gmAdmin repo
    try {
        const remote = await got(REMOTE_RECIPES_INDEX, { timeout: { request: 3000 } }).json<any[]>();
        if (Array.isArray(remote)) {
            for (const entry of remote) {
                if (!entry?.id || typeof entry.url !== 'string') continue;
                if (list.some((l) => l.id === entry.id)) continue;
                if (entry.url.startsWith('builtin:')) continue;
                list.push(entry);
            }
        }
    } catch (error) { }
    return ctx.send(list);
};
