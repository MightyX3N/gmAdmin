import fs from 'node:fs';
import path from 'node:path';
import consoleFactory from '@lib/console';
import { MAIN_SERVER_ID, serverContext, type ServerInstance, type ServerRunnerKind } from '@lib/serverContext';
import { txEnv } from '@core/globalData';
import { firstFreePort } from '@lib/host/portFree';

import TxManager from './txManager';
import ConfigStore from '@modules/ConfigStore';
import AdminStore from '@modules/AdminStore';
import DiscordBot from '@modules/DiscordBot';
import FxRunner from '@modules/FxRunner';
import Logger from '@modules/Logger';
import FxMonitor from '@modules/FxMonitor';
import FxScheduler from '@modules/FxScheduler';
import Metrics from '@modules/Metrics';
import Translator from '@modules/Translator';
import WebServer from '@modules/WebServer';
import FxResources from '@modules/FxResources';
import FxPlayerlist from '@modules/FxPlayerlist';
import Database from '@modules/Database';
import CacheStore from '@modules/CacheStore';
import UpdateChecker from '@modules/UpdateChecker';
import GameAdapters from '@modules/GameAdapters';
import Workshop from '@modules/Workshop';
import PluginManager from '@modules/PluginManager';
import Hosting from '@modules/Hosting';
const console = consoleFactory();


export type TxCoreType = {
    //Storage
    adminStore: AdminStore;
    cacheStore: CacheStore;
    configStore: ConfigStore;
    database: Database;
    logger: Logger;
    metrics: Metrics;

    //Game server
    fxMonitor: FxMonitor;
    fxPlayerlist: FxPlayerlist;
    fxResources: FxResources;
    fxRunner: FxRunner;
    fxScheduler: FxScheduler;

    //gmAdmin
    gameAdapters: GameAdapters;
    workshop: Workshop;
    pluginManager: PluginManager;

    //Other
    discordBot: DiscordBot;
    translator: Translator;
    updateChecker: UpdateChecker;
    webServer: WebServer;
    hosting: Hosting;
}

/**
 * Modules every game server has its own copy of. txCore.<one of these> gives the copy of the
 * server the current code runs for (see serverContext). The rest is shared by all servers.
 */
export const PER_SERVER_MODULES = [
    'configStore', 'database', 'fxMonitor', 'discordBot', 'logger', 'fxRunner',
    'fxScheduler', 'metrics', 'fxResources', 'fxPlayerlist', 'cacheStore', 'workshop', 'pluginManager',
] as const;
const perServerSet = new Set<string>(PER_SERVER_MODULES);
/** Config scopes that belong to gmAdmin as a whole: always read from the main server's config */
export const SHARED_CONFIG_SCOPES = ['webServer'] as const;
const sharedScopes = new Set<string>(SHARED_CONFIG_SCOPES);

const shared: Partial<TxCoreType> = {};


//MARK: Globals
/**
 * txCore: shared modules directly, per-server modules from the current server
 */
const installGlobals = () => {
    (globalThis as any).txCore = new Proxy(shared, {
        get(target, prop) {
            if (typeof prop === 'string' && perServerSet.has(prop)) {
                const srv = serverContext.current();
                const mod = srv?.modules[prop];
                if (!mod) throw new Error(`txCore.${prop} accessed before the server '${srv?.id ?? '?'}' started it`);
                return mod;
            }
            const mod = Reflect.get(target, prop);
            if (mod === undefined && typeof prop === 'string' && !prop.startsWith('then')) {
                throw new Error(`txCore.${prop} accessed before it was started`);
            }
            return mod;
        },
        ownKeys() {
            return [...Object.keys(shared), ...PER_SERVER_MODULES];
        },
        getOwnPropertyDescriptor() {
            return { enumerable: true, configurable: true };
        },
    });

    //txConfig: the current server's config, with the gmAdmin-wide scopes from the main server
    Object.defineProperty(globalThis, 'txConfig', {
        configurable: true,
        get() {
            const srv = serverContext.current();
            const main = serverContext.main();
            if (!srv?.config) return main?.config;
            if (!main?.config || srv === main) return srv.config;
            //the server's config is frozen, so the proxy sits on an empty object (a proxy may not answer a frozen
            //target's property with another value)
            const pick = (prop: string | symbol) => (typeof prop === 'string' && sharedScopes.has(prop) ? main.config : srv.config) as any;
            return new Proxy({}, {
                get: (_t, prop) => Reflect.get(pick(prop), prop),
                has: (_t, prop) => prop in pick(prop),
                ownKeys: () => Reflect.ownKeys(srv.config),
                getOwnPropertyDescriptor: (_t, prop) => (prop in pick(prop) ? { enumerable: true, configurable: true, writable: false, value: pick(prop)[prop] } : undefined),
            });
        },
    });
};


//MARK: Module boot
type StartModuleFn = <T>(Class: GenericTxModule<T>) => T;
const makeStarter = (configStore: () => ConfigStore, server?: ServerInstance): StartModuleFn => {
    return <T>(Class: GenericTxModule<T>): T => {
        const instance = new Class();
        if (Array.isArray(Class.configKeysWatched) && Class.configKeysWatched.length > 0) {
            if (!('handleConfigUpdate' in instance) || typeof (instance as any)?.handleConfigUpdate !== 'function') {
                throw new Error(`Module '${Class.name}' has configKeysWatched[] but no handleConfigUpdate()`);
            }
            const cb = (instance as any).handleConfigUpdate.bind(instance);
            //per-server modules follow their own server's config, shared ones the main server's
            configStore().registerUpdateCallback(Class.name, Class.configKeysWatched, cb);
        }
        if ((instance as any)?.handleShutdown) {
            const handler = (instance as any).handleShutdown.bind(instance);
            txManager.addShutdownHandler(server ? () => serverContext.run(server, handler) : handler);
        }
        return instance as T;
    };
};

/**
 * Starts the per-server modules of one server (inside its context, so all they start stays theirs)
 */
const bootServerModules = (server: ServerInstance) => {
    serverContext.run(server, () => {
        server.modules.configStore ??= new ConfigStore();
        const start = makeStarter(() => server.modules.configStore, server);
        server.modules.database = start(Database);
        server.modules.fxMonitor = start(FxMonitor);
        server.modules.discordBot = start(DiscordBot);
        server.modules.logger = start(Logger);
        server.modules.fxRunner = start(FxRunner);
        server.modules.fxScheduler = start(FxScheduler);
        server.modules.metrics = start(Metrics);
        server.modules.fxResources = start(FxResources);
        server.modules.fxPlayerlist = start(FxPlayerlist);
        server.modules.cacheStore = start(CacheStore);
        server.modules.workshop = start(Workshop);
        server.modules.pluginManager = start(PluginManager);
        server.state = 'running';
    });
};


//MARK: Server list
export type StoredServer = { id: string, runner: ServerRunnerKind, createdAt: number };
const serversFile = () => path.join(txEnv.baseProfilePath, 'servers.json');
const serverProfilePath = (id: string) => id === MAIN_SERVER_ID
    ? txEnv.baseProfilePath
    : path.join(txEnv.baseProfilePath, 'servers', id);

export const readStoredServers = (): StoredServer[] => {
    try {
        const list = JSON.parse(fs.readFileSync(serversFile(), 'utf8'));
        if (Array.isArray(list)) return list.filter((s) => s && typeof s.id === 'string' && s.id !== MAIN_SERVER_ID);
    } catch { }
    return [];
};
const writeStoredServers = (list: StoredServer[]) => {
    const tmp = serversFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
    fs.renameSync(tmp, serversFile());
};

/** A new server's folder: its own config.json, data/ and logs/ */
const ensureServerFolder = (profilePath: string, initialConfig?: Record<string, any>) => {
    fs.mkdirSync(path.join(profilePath, 'data'), { recursive: true });
    fs.mkdirSync(path.join(profilePath, 'logs'), { recursive: true });
    const cfg = path.join(profilePath, 'config.json');
    if (!fs.existsSync(cfg)) {
        fs.writeFileSync(cfg, JSON.stringify({ ...ConfigStore.getEmptyConfigFile(), ...initialConfig }, null, 2));
    }
};

/**
 * A game port for a new server: the default one of its game, or the next one up that no other
 * server uses and nothing on the machine is listening on.
 */
const pickGamePort = async () => {
    const taken = serverContext.list().map((srv) => serverContext.run(srv, () => {
        try { return Number(txCore.gameAdapters.currentSettings.port); } catch { return NaN; }
    })).filter(Number.isFinite);
    const base = Number(serverContext.run(serverContext.main()!, () => {
        const def = txCore.gameAdapters.get('gmod')?.settings.find((d) => d.key === 'port')?.default;
        return def ?? 27015;
    }));
    return await firstFreePort(base, taken);
};

const makeInstance = (id: string, runner: ServerRunnerKind): ServerInstance => ({
    id,
    runner,
    profilePath: serverProfilePath(id),
    modules: {},
    config: undefined,
    state: 'booting',
});

/**
 * Adds a server to gmAdmin while it runs. It starts like the main server does at boot:
 * not configured yet, until its setup is saved.
 */
export const addServer = async (runner: ServerRunnerKind = 'local', initialConfig?: Record<string, any>) => {
    let id: string;
    do {
        id = Math.random().toString(36).slice(2, 8);
    } while (serverContext.get(id) || id === MAIN_SERVER_ID);
    const server = makeInstance(id, runner);
    //a server on a node comes with its config (ports from the node), a local one gets a free port here
    const port = initialConfig ? null : await pickGamePort();
    ensureServerFolder(server.profilePath, initialConfig ?? (port ? { server: { gameSettings: { port } } } : undefined));
    writeStoredServers([...readStoredServers(), { id, runner, createdAt: Date.now() }]);
    serverContext.add(server);
    bootServerModules(server);
    //a server on a node starts once its install finished (the install watcher does that)
    if (runner === 'local') serverContext.run(server, () => txCore.fxRunner.signalStartReady());
    console.ok(`Added server ${id}.`);
    return server;
};

/**
 * Stops a server and removes it from gmAdmin. Its folder is kept (renamed), nothing is deleted.
 */
export const removeServer = async (id: string) => {
    if (id === MAIN_SERVER_ID) throw new Error('The main server can not be removed.');
    const server = serverContext.get(id);
    if (!server) throw new Error('Unknown server.');
    server.state = 'stopping';
    await serverContext.run(server, async () => {
        try { await txCore.fxRunner.killServer('removed', 'gmAdmin', false); } catch { }
        for (const mod of Object.values(server.modules)) {
            for (const timer of (mod as any)?.timers ?? []) clearInterval(timer);
            try { await (mod as any)?.handleShutdown?.(); } catch { }
        }
    });
    serverContext.remove(id);
    writeStoredServers(readStoredServers().filter((s) => s.id !== id));
    try {
        fs.renameSync(server.profilePath, `${server.profilePath}.removed-${Date.now()}`);
    } catch { }
    //nobody keeps access to a server that is gone
    await txCore.adminStore.forgetServer(id).catch(() => { });
    console.ok(`Removed server ${id}.`);
};


//MARK: Boot
export default function bootTxAdmin() {
    installGlobals();

    //The main server (the profile folder itself), its config first: shared modules read it too
    const main = makeInstance(MAIN_SERVER_ID, 'local');
    serverContext.add(main);
    serverContext.run(main, () => {
        main.modules.configStore = new ConfigStore();
    });
    if (!txConfig || typeof txConfig !== 'object') {
        throw new Error('txConfig is not defined');
    }

    //Initialize the txManager
    (globalThis as any).txManager = new TxManager();

    //Shared modules (inside the main server's context, so their config follows the main config)
    serverContext.run(main, () => {
        const start = makeStarter(() => main.modules.configStore);
        //Game adapters must exist before anything that spawns or monitors the server
        shared.gameAdapters = start(GameAdapters);
        shared.adminStore = start(AdminStore);
        shared.webServer = start(WebServer);
        shared.translator = start(Translator);
        shared.hosting = start(Hosting);
    });

    //Per-server modules: the main server, then the others
    bootServerModules(main);
    for (const stored of readStoredServers()) {
        try {
            const srv = makeInstance(stored.id, stored.runner ?? 'local');
            ensureServerFolder(srv.profilePath);
            serverContext.add(srv);
            bootServerModules(srv);
        } catch (error) {
            console.error(`Failed to start server ${stored.id}: ${(error as Error).message}`);
            serverContext.remove(stored.id);
        }
    }

    //Very Low Priority
    serverContext.run(main, () => {
        shared.updateChecker = makeStarter(() => main.modules.configStore)(UpdateChecker);
    });
    (globalThis as any).txCoreReady = true;
}
