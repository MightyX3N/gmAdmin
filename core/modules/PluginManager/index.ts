import { sfs } from '@modules/Hosting/serverFs';
import fs from 'node:fs';
import { mapData, type MapPoint } from '@lib/mapData';
import path from 'node:path';
import { createRequire } from 'node:module';
import fse from 'fs-extra';
import StreamZip from 'node-stream-zip';
import { z } from 'zod';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import { serverContext } from '@lib/serverContext';
import { one } from '@modules/Hosting/db';
import consoleFactory from '@lib/console';
import { SYM_SYSTEM_AUTHOR } from '@lib/symbols';
import type { GameAdapter } from '@modules/GameAdapters/types';
import type { InitializedCtx, AuthedCtx } from '@modules/WebServer/ctxTypes';
import { clearPayInfo, paymentsApi } from '@modules/Hosting/payments';
import { registerTunnel } from '@modules/Hosting/tunnels';
import { discordSendExtra, registerDiscordExtra } from '@modules/Hosting/appExtras';
import { registerUi } from '@modules/Hosting/extensionUi';
import { hostingConfig } from '@modules/Hosting/config';

export type PluginHookRequest = { body: any, rawBody: string, query: Record<string, any>, headers: Record<string, any>, ip: string };
const hostingPublicUrl = () => hostingConfig.publicUrl().replace(/\/+$/, '');
const console = consoleFactory('Plugins');

const VERIFIED_LIST_URL = 'https://raw.githubusercontent.com/MightyX3N/gmAdmin/main/plugins/verified.json';
const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export const pluginManifestSchema = z.object({
    id: z.string().regex(PLUGIN_ID_REGEX, 'id must be 2-32 lowercase letters, numbers, - or _'),
    name: z.string().min(1).max(64),
    version: z.string().min(1).max(32),
    description: z.string().max(500).optional(),
    author: z.string().max(64).optional(),
    homepage: z.string().url().optional(),
    /** JS entry (CommonJS) exporting register(api) */
    main: z.string().optional(),
    /** Pages shown in the panel sidebar, rendered in an iframe */
    pages: z.array(z.object({
        id: z.string().regex(/^[a-z0-9_-]{1,32}$/),
        title: z.string().min(1).max(32),
        path: z.string().min(1),
        permission: z.string().optional(),
        /** Where the page shows: a server's side menu (default), or a section of Host area > Payments */
        place: z.enum(['server', 'credits']).optional(),
    })).optional(),
    /** Runs once for all of gmAdmin (not a copy per server): payment extensions, things about accounts */
    global: z.boolean().optional(),
    /** Folder with a GMod addon, copied into garrysmod/addons while the plugin is enabled */
    gmodAddon: z.string().optional(),
    /** Only for servers of these games (a game's name in the library, like "Garrys Mod", or a game adapter id, like "gmod"). Empty: every server */
    games: z.array(z.string().min(1).max(64)).max(50).optional(),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

export const verifiedEntrySchema = z.object({
    id: z.string().regex(PLUGIN_ID_REGEX),
    name: z.string(),
    description: z.string().optional(),
    author: z.string().optional(),
    homepage: z.string().optional(),
    /** GitHub owner/repo, the plugin zip is an asset of the latest release */
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    asset: z.string().default('gmadmin-plugin.zip'),
});
export type VerifiedPluginEntry = z.infer<typeof verifiedEntrySchema>;

type PluginRouteHandler = (ctx: AuthedCtx) => any;
type PluginRoute = {
    method: 'GET' | 'POST';
    subpath: string;
    permission?: string;
    handler: PluginRouteHandler;
};

type LoadedPlugin = {
    manifest: PluginManifest;
    dir: string;
    enabled: boolean;
    loaded: boolean;
    /** false: not for this server's game (manifest.games), so it isn't running here */
    forThisServer: boolean;
    error?: string;
    source?: string;
    verified: boolean;
    routes: PluginRoute[];
    /** Public addresses (no login) of a global extension: /plugins/<id>/hook/<subpath> */
    hooks: PluginRoute[];
    serverEventHandlers: ((data: any) => void)[];
    shutdownHandlers: (() => void)[];
};

type StateFile = {
    enabled: Record<string, boolean>;
    sources: Record<string, string>;
};


/** The game of the server this code runs for: its library name (servers on nodes) and its game adapter */
const currentGame = () => {
    const names: string[] = [];
    try { names.push(String(txCore.gameAdapters.current.id)); } catch { }
    try {
        const srv = serverContext.current();
        if (srv) {
            const row = one<{ name: string }>('SELECT g.name FROM servers s JOIN games g ON g.id = s.game_id WHERE s.gm_server_id = ?', srv.id);
            if (row) names.push(row.name);
        }
    } catch { }
    return names.map((n) => n.toLowerCase());
};

/**
 * gmAdmin plugins (extensions): extra game adapters, panel pages, API routes, recipe tasks and GMod addons.
 * They are installed once for all servers, in txData/<profile>/plugins/<id> (the main profile), and each server
 * runs its own copy of them (with its own data). A plugin can be only for some games (manifest.games).
 * See docs/plugins.md.
 */
export default class PluginManager {
    private readonly pluginsPath = path.join(txEnv.baseProfilePath, 'plugins');
    private readonly statePath = path.join(txEnv.baseProfilePath, 'data', 'plugins.json');
    private state: StateFile = { enabled: {}, sources: {} };
    private readonly plugins = new Map<string, LoadedPlugin>();
    private verifiedCache: { ts: number, list: VerifiedPluginEntry[] } | null = null;
    /** Extra recipe steps: shell (POSIX sh) run on the node in the server's install container, after the game's install */
    public readonly recipeTasks = new Map<string, { validate: (options: any) => boolean, script: (options: any, vars: Record<string, string>) => string }>();
    public isBusy = false;

    constructor() {
        try {
            if (fs.existsSync(this.statePath)) {
                const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
                this.state.enabled = raw?.enabled ?? {};
                this.state.sources = raw?.sources ?? {};
            }
        } catch (error) {
            console.error(`Failed to read plugins.json: ${(error as Error).message}`);
        }
        fse.ensureDirSync(this.pluginsPath);
        //older versions kept each server's plugins in its own profile: they become everyone's
        const ownPath = txEnv.profileSubPath('plugins');
        if (path.resolve(ownPath) !== path.resolve(this.pluginsPath) && fs.existsSync(ownPath)) {
            for (const entry of fs.readdirSync(ownPath, { withFileTypes: true })) {
                if (!entry.isDirectory() || fs.existsSync(path.join(this.pluginsPath, entry.name))) continue;
                try {
                    fse.moveSync(path.join(ownPath, entry.name), path.join(this.pluginsPath, entry.name));
                    console.ok(`Plugin ${entry.name} is now installed for all servers.`);
                } catch (error) {
                    console.error(`Could not move plugin ${entry.name}: ${(error as Error).message}`);
                }
            }
        }
        for (const entry of fs.readdirSync(this.pluginsPath, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            try {
                this.loadPlugin(entry.name);
            } catch (error) {
                console.error(`Plugin ${entry.name}: ${(error as Error).message}`);
            }
        }
    }

    private saveState() {
        fse.outputJsonSync(this.statePath, this.state, { spaces: 2 });
    }
    private readState() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
            this.state.enabled = raw?.enabled ?? {};
            this.state.sources = raw?.sources ?? {};
        } catch { }
    }

    /**
     * Another server's copy changed a plugin (installed, updated, turned on or off, removed): this one follows
     */
    public applyChange(id: string) {
        this.readState();
        const dir = path.join(this.pluginsPath, id);
        if (!fs.existsSync(dir)) {
            this.unloadPlugin(id);
            this.plugins.delete(id);
            return;
        }
        try {
            const plugin = this.loadPlugin(id);
            if (!plugin.enabled) this.unloadPlugin(id);
        } catch (error) {
            console.error(`Plugin ${id}: ${(error as Error).message}`);
        }
    }
    /** Tells every other server's copy about a change made here */
    private broadcast(id: string) {
        const here = serverContext.current()?.id;
        serverContext.forEach((srv) => {
            if (srv.id === here) return;
            srv.modules?.pluginManager?.applyChange(id);
        });
    }

    private readManifest(dir: string) {
        const manifestPath = path.join(dir, 'plugin.json');
        if (!fs.existsSync(manifestPath)) throw new Error('plugin.json not found');
        const parsed = pluginManifestSchema.safeParse(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
        if (!parsed.success) throw new Error(`Invalid plugin.json: ${parsed.error.issues.map((i) => i.message).join(', ')}`);
        return parsed.data;
    }

    /**
     * Reads a plugin folder and runs its register() when enabled
     */
    private loadPlugin(folderName: string) {
        const dir = path.join(this.pluginsPath, folderName);
        const manifest = this.readManifest(dir);
        if (manifest.id !== folderName) throw new Error(`plugin.json id (${manifest.id}) doesn't match the folder name.`);
        const previous = this.plugins.get(manifest.id);
        if (previous?.loaded) this.unloadPlugin(manifest.id);

        const plugin: LoadedPlugin = {
            manifest,
            dir,
            enabled: this.state.enabled[manifest.id] !== false,
            loaded: false,
            forThisServer: manifest.global
                ? serverContext.current() === serverContext.main()
                : !manifest.games?.length || manifest.games.some((g) => currentGame().includes(g.toLowerCase())),
            source: this.state.sources[manifest.id],
            verified: false,
            routes: [],
            hooks: [],
            serverEventHandlers: [],
            shutdownHandlers: [],
        };
        this.plugins.set(manifest.id, plugin);
        if (!plugin.enabled || !plugin.forThisServer) return plugin;

        if (manifest.main) {
            const mainPath = path.resolve(dir, manifest.main);
            if (!mainPath.startsWith(dir + path.sep)) throw new Error('main must be inside the plugin folder');
            try {
                const req = createRequire(mainPath);
                delete req.cache[req.resolve(mainPath)];
                const mod = req(mainPath);
                const register = mod?.register ?? mod?.default?.register;
                if (typeof register !== 'function') throw new Error('main does not export register(api)');
                register(this.makeApi(plugin));
            } catch (error) {
                plugin.error = (error as Error).message;
                console.error(`Plugin ${manifest.id} failed to load: ${plugin.error}`);
                this.unloadPlugin(manifest.id);
                plugin.loaded = false;
                return plugin;
            }
        }
        plugin.loaded = true;
        console.ok(`Loaded plugin ${manifest.name} v${manifest.version}`);
        return plugin;
    }

    private unloadPlugin(id: string) {
        const plugin = this.plugins.get(id);
        if (!plugin) return;
        for (const handler of plugin.shutdownHandlers) {
            try { handler(); } catch (error) { }
        }
        plugin.routes = [];
        plugin.hooks = [];
        plugin.serverEventHandlers = [];
        plugin.shutdownHandlers = [];
        txCore.gameAdapters?.unregisterPlugin(id);
        if (plugin.manifest.global && serverContext.current() === serverContext.main()) clearPayInfo(id);
        for (const [name, task] of this.recipeTasks) {
            if ((task as any).pluginId === id) this.recipeTasks.delete(name);
        }
        plugin.loaded = false;
    }

    /**
     * The object plugins get in register(api)
     */
    private makeApi(plugin: LoadedPlugin) {
        const id = plugin.manifest.id;
        const pluginConsole = consoleFactory(`Plugin:${id}`);
        const dataPath = txEnv.profileSubPath('data', 'plugins', id);
        fse.ensureDirSync(dataPath);
        return Object.freeze({
            plugin: Object.freeze({ id, version: plugin.manifest.version, dir: plugin.dir, dataPath }),
            gmAdminVersion: txEnv.txaVersion,
            log: (...args: any[]) => pluginConsole.log(...args),
            warn: (...args: any[]) => pluginConsole.warn(...args),
            error: (...args: any[]) => pluginConsole.error(...args),

            /** Adds a game to the "Game" setting */
            registerGameAdapter: (adapter: GameAdapter) => {
                (adapter as any).pluginId = id;
                txCore.gameAdapters.register(adapter);
            },
            /** Mounted at /plugins/<id>/api/<subpath>, needs a logged in admin */
            registerRoute: (method: 'GET' | 'POST', subpath: string, handler: PluginRouteHandler, opts: { permission?: string } = {}) => {
                const clean = subpath.replace(/^\/+/, '');
                if (!/^[\w\-/]*$/.test(clean)) throw new Error('invalid route path');
                plugin.routes.push({ method: method.toUpperCase() as any, subpath: clean, handler, permission: opts.permission });
            },
            /**
             * A public address (no login), for other services to call: /plugins/<id>/hook/<subpath>.
             * Only for global extensions. The handler gets { body, rawBody, query, headers, ip } and returns the reply.
             */
            registerHook: (method: 'GET' | 'POST', subpath: string, handler: (req: PluginHookRequest) => unknown) => {
                if (!plugin.manifest.global) throw new Error('registerHook is for global extensions ("global": true in plugin.json)');
                const clean = subpath.replace(/^\/+/, '');
                if (!/^[\w\-/]*$/.test(clean)) throw new Error('invalid hook path');
                plugin.hooks.push({ method: method.toUpperCase() as any, subpath: clean, handler: handler as any });
            },
            /** The address of a hook, for pasting into the other service */
            hookUrl: (subpath: string) => `${hostingPublicUrl()}/plugins/${id}/hook/${subpath.replace(/^\/+/, '')}`,
            /** Credits, accounts and plans (global extensions only): see docs/plugins.md */
            payments: plugin.manifest.global ? paymentsApi(id) : undefined,
            /** The shop (global extensions): ways to pay and its events. The same as api.payments, by part. */
            shop: plugin.manifest.global ? (() => {
                const pay = paymentsApi(id);
                return Object.freeze({
                    payments: Object.freeze({ register: pay.addGateway, orderPaid: pay.orderPaid, orderFailed: pay.orderFailed, renewed: pay.renewed, renewFailed: pay.renewFailed }),
                    on: pay.on, settings: pay.settings, money: pay.money,
                });
            })() : undefined,
            /**
             * Ways to reach servers, apps and gmAdmin (global extensions): register({ id, name, carries: ['tcp','udp','http'],
             * make(target) → { address }, remove(target) }). The host turns it on per node.
             */
            tunnels: plugin.manifest.global ? Object.freeze({
                register: (t: any) => {
                    if (typeof t?.make !== 'function' || typeof t?.remove !== 'function') throw new Error('a tunnel needs make(target) and remove(target)');
                    const carries = (Array.isArray(t.carries) ? t.carries : []).filter((c: string) => ['tcp', 'udp', 'http'].includes(c));
                    if (!carries.length) throw new Error('say what the tunnel carries: tcp, udp and/or http');
                    const off = registerTunnel({ id: `${id}-${String(t.id ?? 'tunnel').replace(/[^\w-]/g, '')}`.slice(0, 64), name: String(t.name ?? plugin.manifest.name).slice(0, 60), from: plugin.manifest.name, owner: id, carries, hint: t.hint, make: t.make, remove: t.remove });
                    plugin.shutdownHandlers.push(() => { off(); });
                },
            }) : undefined,
            /**
             * More for the Discord bot to send for apps (global extensions): register({ key, label, hint?, forApps?(app) }),
             * then send(appId, key, text): only sent when the app's owner turned it on (its Discord page → More).
             */
            discord: plugin.manifest.global ? Object.freeze({
                register: (x: any) => {
                    const key = String(x?.key ?? '').replace(/[^\w-]/g, '');
                    if (!key) throw new Error('a Discord thing needs a key');
                    const off = registerDiscordExtra({ key, label: String(x.label ?? key).slice(0, 80), hint: x.hint ? String(x.hint).slice(0, 200) : undefined, from: id, forApps: typeof x.forApps === 'function' ? (a) => { try { return !!x.forApps({ id: a.uuid, name: a.name, storeId: a.store_id }); } catch { return false; } } : undefined });
                    plugin.shutdownHandlers.push(() => { off(); });
                },
                send: async (appId: string, key: string, text: string) => {
                    const { getApp } = await import('@modules/Hosting/apps');
                    const app = getApp(String(appId));
                    return app ? discordSendExtra(app, `${id}:${key}`, String(text ?? '')) : false;
                },
            }) : undefined,
            /**
             * Players of apps (global extensions): check(appId, who) says if an account may use the app (banned, allow
             * list), the same as the players API; saw(appId, who) adds someone to its Players.
             */
            players: plugin.manifest.global ? Object.freeze({
                check: async (appId: string, who: string) => {
                    const { getApp } = await import('@modules/Hosting/apps');
                    const { playerCheck, playerSettings } = await import('@modules/Hosting/appExtras');
                    const app = getApp(String(appId));
                    if (!app) throw new Error('No such app.');
                    const u = (await import('@modules/Hosting/db')).one<any>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', String(who), String(who));
                    if (!u) return { allowed: !playerSettings(app).on || !playerSettings(app).allowlist, known: false };
                    const c = playerCheck(app, u);
                    return { allowed: c.ok, known: true, why: c.why };
                },
                saw: async (appId: string, who: string) => {
                    const { getApp } = await import('@modules/Hosting/apps');
                    const { sawPlayer } = await import('@modules/Hosting/appExtras');
                    const app = getApp(String(appId));
                    const u = (await import('@modules/Hosting/db')).one<any>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', String(who), String(who));
                    if (app && u) sawPlayer(app, u, 'from an extension');
                },
            }) : undefined,
            /**
             * A page in Host area: register({ where: 'host', id, label }) links one of the extension's pages (its page
             * files, like its server pages) on its card in Host area → Extensions.
             */
            ui: Object.freeze({
                register: (x: any) => {
                    const where = x?.where === 'host' ? 'host' : null;
                    if (!where) throw new Error('where: host');
                    const off = registerUi({ where, id: String(x.id ?? 'page').replace(/[^\w-]/g, ''), label: String(x.label ?? plugin.manifest.name).slice(0, 40), from: id });
                    plugin.shutdownHandlers.push(() => { off(); });
                },
            }),
            /** Extra recipe step, used as `action: <id>_<name>` */
            registerRecipeTask: (name: string, task: { validate: (o: any) => boolean, script: (o: any, vars: Record<string, string>) => string }) => {
                if (typeof task?.script !== 'function') throw new Error('a recipe task needs script(options, vars), returning the shell to run');
                const fullName = `${id}_${name}`.replace(/-/g, '_');
                this.recipeTasks.set(fullName, Object.assign({}, task, { pluginId: id }));
            },
            /** Data sent from Lua with GMADMIN.SendPluginEvent("<id>", data) */
            onServerEvent: (handler: (data: any) => void) => {
                plugin.serverEventHandlers.push(handler);
            },
            /** Fires the gmAdmin_Event_plugin_<id>_<name> hook in Lua */
            sendServerEvent: (name: string, data: object = {}) => {
                return txCore.fxRunner.sendEvent(`plugin_${id}_${name}`.replace(/[^\w]/g, '_'), data);
            },
            /** Runs a console command on the game server */
            runCommand: (command: string) => {
                return txCore.fxRunner.sendRawCommand(command, SYM_SYSTEM_AUTHOR);
            },
            getPlayers: () => txCore.fxPlayerlist.getPlayerList(),
            /** gmAdmin's map API: waypoints shared between the game, gmAdmin and plugins */
            map: Object.freeze({
                getWaypoint: (netid: number) => mapData.getWaypoint(netid),
                getWaypoints: () => mapData.getWaypoints(),
                /** point = { x, y, z, label? } or null to clear. Also sent to the game server. */
                setWaypoint: (netid: number, point: MapPoint | null) => mapData.setWaypoint(netid, point, `plugin:${id}`),
                onWaypoint: (handler: (netid: number, point: MapPoint | null, source: string) => void) => {
                    const off = mapData.onWaypoint(handler);
                    plugin.shutdownHandlers.push(() => { off(); });
                },
            }),
            isServerOnline: () => !!txCore.fxRunner.child?.isAlive,
            getServerPath: () => txConfig.server.dataPath,
            onShutdown: (handler: () => void) => {
                plugin.shutdownHandlers.push(handler);
            },
        });
    }


    //MARK: Info
    public list(): any[] {
        //global extensions run in the main context: their state comes from there
        const main = serverContext.main();
        const mainPm = main && main.modules?.pluginManager !== this ? main.modules?.pluginManager as PluginManager | undefined : undefined;
        return [...this.plugins.values()].map((p) => (p.manifest.global && mainPm?.getPlugin(p.manifest.id)) || p).map((p) => ({
            id: p.manifest.id,
            name: p.manifest.name,
            version: p.manifest.version,
            description: p.manifest.description,
            author: p.manifest.author,
            homepage: p.manifest.homepage,
            enabled: p.enabled,
            loaded: p.loaded,
            forThisServer: p.forThisServer,
            games: p.manifest.games ?? [],
            error: p.error,
            source: p.source,
            pages: p.manifest.pages ?? [],
            hasGmodAddon: !!p.manifest.gmodAddon,
            global: !!p.manifest.global,
        }));
    }

    public getPlugin(id: string) {
        return this.plugins.get(id);
    }

    /**
     * Verified plugins list: from the gmAdmin repo, falling back to the copy shipped with this version
     */
    public async getVerifiedList(): Promise<VerifiedPluginEntry[]> {
        if (this.verifiedCache && Date.now() - this.verifiedCache.ts < 10 * 60_000) {
            return this.verifiedCache.list;
        }
        let raw: any;
        try {
            raw = await got(VERIFIED_LIST_URL, { timeout: { request: 8000 } }).json();
        } catch (error) {
            try {
                raw = JSON.parse(fs.readFileSync(path.join(txEnv.txaPath, 'plugins', 'verified.json'), 'utf8'));
            } catch (error2) {
                raw = { plugins: [] };
            }
        }
        const list: VerifiedPluginEntry[] = [];
        for (const entry of raw?.plugins ?? []) {
            const parsed = verifiedEntrySchema.safeParse(entry);
            if (parsed.success) list.push(parsed.data);
        }
        this.verifiedCache = { ts: Date.now(), list };
        return list;
    }


    //MARK: Install
    /**
     * Downloads the zip of the latest GitHub release asset
     */
    private async resolveGithubAsset(repo: string, assetName?: string) {
        const release = await got(`https://api.github.com/repos/${repo}/releases/latest`, {
            headers: { 'User-Agent': 'gmAdmin', Accept: 'application/vnd.github+json' },
            timeout: { request: 15_000 },
        }).json<any>().catch((error: any) => {
            if (error?.response?.statusCode === 404) {
                throw new Error(`${repo} has no published release yet.`);
            }
            throw error;
        });
        const assets: any[] = release?.assets ?? [];
        const asset = assetName
            ? assets.find((a) => a.name === assetName)
            : assets.find((a) => /gmadmin.*plugin.*\.zip$/i.test(a.name)) ?? assets.find((a) => a.name.endsWith('.zip'));
        if (!asset) {
            throw new Error(`The latest release of ${repo} (${release?.tag_name}) has no ${assetName ?? 'plugin .zip'} asset.`);
        }
        return { url: asset.browser_download_url as string, tag: release.tag_name as string };
    }

    /**
     * Installs (or updates) a plugin from a zip URL, a GitHub owner/repo, or a verified id
     */
    public async install(input: { verifiedId?: string, url?: string, zip?: Buffer, fileName?: string }) {
        if (this.isBusy) throw new Error('Another plugin install is running.');
        this.isBusy = true;
        const tmpDir = txEnv.profileSubPath('data', 'plugin-tmp');
        try {
            let zipUrl = '';
            let source: string;
            let expectedId: string | undefined;
            let isVerified = false;
            if (input.verifiedId) {
                const entry = (await this.getVerifiedList()).find((e) => e.id === input.verifiedId);
                if (!entry) throw new Error('This plugin is not in the verified list.');
                const res = await this.resolveGithubAsset(entry.repo, entry.asset);
                zipUrl = res.url;
                source = `verified:${entry.repo}@${res.tag}`;
                expectedId = entry.id;
                isVerified = true;
            } else if (input.url) {
                const trimmed = input.url.trim();
                const ghMatch = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(trimmed);
                if (ghMatch && !trimmed.endsWith('.zip')) {
                    const res = await this.resolveGithubAsset(ghMatch[1]);
                    zipUrl = res.url;
                    source = `github:${ghMatch[1]}@${res.tag}`;
                } else if (
                    /^https:\/\/.+\.zip(\?.*)?$/i.test(trimmed)
                    //plugin developers testing a zip served from their own machine
                    || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/.+\.zip$/i.test(trimmed)
                ) {
                    zipUrl = trimmed;
                    source = `url:${trimmed}`;
                } else {
                    throw new Error('Use a GitHub owner/repo, a github.com link or an https link to a .zip file.');
                }
            } else if (input.zip) {
                //uploaded in the panel
                source = `upload:${String(input.fileName ?? 'plugin.zip').replace(/[^\w.-]/g, '_').slice(0, 80)}`;
            } else {
                throw new Error('Nothing to install.');
            }

            //Download & extract
            await fse.emptyDir(tmpDir);
            const zipPath = path.join(tmpDir, 'plugin.zip');
            const buffer = input.zip ?? await got(zipUrl, { timeout: { request: 120_000 }, headers: { 'User-Agent': 'gmAdmin' } }).buffer();
            if (buffer.length > 100 * 1024 * 1024) throw new Error('Plugin zip is bigger than 100MB.');
            await fse.writeFile(zipPath, buffer);
            const extractDir = path.join(tmpDir, 'extract');
            await fse.ensureDir(extractDir);
            const zip = new StreamZip.async({ file: zipPath });
            for (const entry of Object.values(await zip.entries())) {
                const target = path.resolve(extractDir, entry.name);
                if (!target.startsWith(extractDir + path.sep)) throw new Error('The zip has unsafe paths.');
            }
            await zip.extract(null, extractDir);
            await zip.close();

            //plugin.json may be at the root or inside one folder
            let pluginRoot = extractDir;
            if (!fs.existsSync(path.join(pluginRoot, 'plugin.json'))) {
                const dirs = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
                const found = dirs.find((d) => fs.existsSync(path.join(extractDir, d.name, 'plugin.json')));
                if (!found) throw new Error('No plugin.json found in the zip.');
                pluginRoot = path.join(extractDir, found.name);
            }
            const manifest = this.readManifest(pluginRoot);
            if (expectedId && manifest.id !== expectedId) {
                throw new Error(`The downloaded plugin has id "${manifest.id}", expected "${expectedId}".`);
            }

            //Replace the old version
            const dest = path.join(this.pluginsPath, manifest.id);
            if (this.plugins.has(manifest.id)) this.unloadPlugin(manifest.id);
            await fse.remove(dest);
            await fse.move(pluginRoot, dest);
            this.state.sources[manifest.id] = source;
            if (this.state.enabled[manifest.id] === undefined) this.state.enabled[manifest.id] = true;
            this.saveState();
            const loaded = this.loadPlugin(manifest.id);
            loaded.verified = isVerified;
            this.broadcast(manifest.id);
            return { id: manifest.id, name: manifest.name, version: manifest.version, error: loaded.error };
        } finally {
            this.isBusy = false;
            await fse.remove(tmpDir).catch(() => { });
        }
    }

    public setEnabled(id: string, enabled: boolean) {
        const plugin = this.plugins.get(id);
        if (!plugin) throw new Error('Plugin not found.');
        this.state.enabled[id] = enabled;
        this.saveState();
        if (enabled) {
            this.loadPlugin(id);
        } else {
            this.unloadPlugin(id);
            plugin.enabled = false;
        }
        this.broadcast(id);
    }

    public async remove(id: string) {
        const plugin = this.plugins.get(id);
        if (!plugin) throw new Error('Plugin not found.');
        this.unloadPlugin(id);
        this.plugins.delete(id);
        delete this.state.enabled[id];
        delete this.state.sources[id];
        this.saveState();
        await fse.remove(plugin.dir);
        this.broadcast(id);
        //The GMod addon goes away on the next start
    }

    public reload(id: string) {
        if (!this.plugins.has(id)) throw new Error('Plugin not found.');
        this.loadPlugin(id);
        this.broadcast(id);
    }


    //MARK: Runtime
    /**
     * Payload from Lua: GMADMIN.SendPluginEvent(pluginId, data)
     */
    public handleServerEvent(payload: any) {
        const plugin = typeof payload?.plugin === 'string' ? this.plugins.get(payload.plugin) : undefined;
        if (!plugin?.loaded) return;
        for (const handler of plugin.serverEventHandlers) {
            try {
                handler(payload.data);
            } catch (error) {
                console.error(`Plugin ${plugin.manifest.id} server event handler failed: ${(error as Error).message}`);
            }
        }
    }

    /**
     * Koa handler for /plugins/:id/api/(.*)
     */
    /** A public hook of a global extension (no login) */
    public async handleHook(ctx: InitializedCtx) {
        const id = (ctx as any).params.id;
        const subpath = ((ctx as any).params[0] ?? '').replace(/^\/+/, '');
        const plugin = this.plugins.get(id);
        if (!plugin?.loaded || !plugin.manifest.global) {
            ctx.status = 404;
            ctx.body = { error: 'Not found.' };
            return;
        }
        const hook = plugin.hooks.find((r) => r.method === ctx.method && r.subpath === subpath);
        if (!hook) {
            ctx.status = 404;
            ctx.body = { error: 'Not found.' };
            return;
        }
        try {
            const req = ctx.request as any;
            const result = await (hook.handler as any)({
                body: req.body ?? {},
                rawBody: typeof req.rawBody === 'string' ? req.rawBody : '',
                query: { ...ctx.query },
                headers: { ...ctx.headers },
                ip: ctx.ip,
            } satisfies PluginHookRequest);
            ctx.status = 200;
            ctx.body = result ?? { ok: true };
        } catch (error) {
            console.error(`Plugin ${id} hook ${subpath} failed: ${(error as Error).message}`);
            ctx.status = 500;
            ctx.body = { error: 'The extension failed to handle this.' };
        }
    }

    /** Loaded global extensions with pages for a place (like Payments) */
    public pagesFor(place: 'credits') {
        return [...this.plugins.values()].filter((p) => p.loaded && p.manifest.global).flatMap((p) => (p.manifest.pages ?? [])
            .filter((pg) => pg.place === place)
            .map((pg) => ({ pluginId: p.manifest.id, name: p.manifest.name, description: p.manifest.description ?? '', pageId: pg.id, title: pg.title, url: `/plugins/${p.manifest.id}/page/${pg.path}` })));
    }

    public async handleApiRequest(ctx: AuthedCtx) {
        const id = (ctx as any).params.id;
        const subpath = ((ctx as any).params[0] ?? '').replace(/^\/+/, '');
        const plugin = this.plugins.get(id);
        if (!plugin?.loaded) return ctx.send({ error: 'Plugin not loaded.' });
        const route = plugin.routes.find((r) => r.method === ctx.method && r.subpath === subpath);
        if (!route) return ctx.utils.error(404, 'Plugin route not found.');
        if (route.permission && !ctx.admin.hasPermission(route.permission)) {
            return ctx.send({ error: 'You don\'t have permission for this.' });
        }
        try {
            const result = await route.handler(ctx);
            if (result !== undefined && ctx.body === undefined) ctx.send(result);
        } catch (error) {
            console.error(`Plugin ${id} route ${subpath} failed: ${(error as Error).message}`);
            ctx.send({ error: (error as Error).message });
        }
    }

    /**
     * GMod addons of enabled plugins go into garrysmod/addons/gmadmin_plugin_<id>, disabled/removed ones are deleted
     */
    public async syncGmodAddons(serverPath: string) {
        const addonsDir = path.join(serverPath, 'garrysmod', 'addons');
        await sfs.mkdir(addonsDir);
        const wanted = new Set<string>();
        for (const plugin of this.plugins.values()) {
            if (!plugin.loaded || !plugin.manifest.gmodAddon) continue;
            const src = path.resolve(plugin.dir, plugin.manifest.gmodAddon);
            if (!src.startsWith(plugin.dir + path.sep) || !fs.existsSync(src)) continue;
            const destName = `gmadmin_plugin_${plugin.manifest.id}`;
            wanted.add(destName);
            await sfs.copyInFromLocal(src, path.join(addonsDir, destName));
        }
        for (const entry of await sfs.readdir(addonsDir)) {
            if (entry.name.startsWith('gmadmin_plugin_') && !wanted.has(entry.name)) {
                await sfs.rm(path.join(addonsDir, entry.name));
            }
        }
    }

    public handleShutdown() {
        for (const id of this.plugins.keys()) this.unloadPlugin(id);
    }
}
