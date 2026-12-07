import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * gmAdmin runs several game servers in one process.
 * Each server has its own set of "per-server" modules (runner, monitor, player list, config, database...),
 * and code finds the right one through the server it is running for: web requests and socket
 * connections say which server they are about, and everything a server's modules start (timers,
 * child processes, promises) keeps running "for" that server automatically (AsyncLocalStorage).
 * Code that runs outside of any server (boot, shared modules) gets the main server, so a
 * single-server gmAdmin behaves exactly like before.
 *
 * NOTE: no imports of other gmAdmin files here, this is used by globalData.
 */
export type ServerRunnerKind = 'local' | 'wings';

export type ServerInstance = {
    /** 'main' for the server in the profile folder itself, otherwise a short random id */
    id: string;
    /** Where this server's config.json, data/ and logs/ live */
    profilePath: string;
    runner: ServerRunnerKind;
    /** The per-server modules (fxRunner, fxMonitor, configStore, ...) */
    modules: Record<string, any>;
    /** This server's active config (what txConfig gives) */
    config: any;
    /** The server's setup deployer while one runs */
    deployer?: any;
    /** The token this server's game uses to talk to gmAdmin (made on first use) */
    luaComToken?: string;
    /** Small per-server state of shared code (see serverState) */
    stateBag?: Map<string, any>;
    /** Set while the server's modules are being started or stopped */
    state: 'booting' | 'running' | 'stopping' | 'removed';
};

export const MAIN_SERVER_ID = 'main';

const als = new AsyncLocalStorage<ServerInstance>();
const servers = new Map<string, ServerInstance>();

export const serverContext = {
    /** The server the current code runs for (main when none) */
    current(): ServerInstance | undefined {
        return als.getStore() ?? servers.get(MAIN_SERVER_ID);
    },
    /** Like current(), but only when some server was explicitly selected */
    explicit(): ServerInstance | undefined {
        return als.getStore();
    },
    main(): ServerInstance | undefined {
        return servers.get(MAIN_SERVER_ID);
    },
    get(id: string): ServerInstance | undefined {
        return servers.get(id);
    },
    list(): ServerInstance[] {
        return [...servers.values()].filter((s) => s.state !== 'removed');
    },
    add(server: ServerInstance) {
        servers.set(server.id, server);
    },
    remove(id: string) {
        const srv = servers.get(id);
        if (srv) srv.state = 'removed';
        servers.delete(id);
    },
    /** The server whose game uses this token */
    byGameToken(token: unknown): ServerInstance | undefined {
        if (typeof token !== 'string' || !token) return undefined;
        return serverContext.list().find((s) => s.luaComToken === token);
    },
    /** Runs fn for that server (everything it starts stays with that server) */
    run<T>(server: ServerInstance, fn: () => T): T {
        return als.run(server, fn);
    },
    /** Runs fn once for every server */
    forEach(fn: (server: ServerInstance) => void) {
        for (const srv of serverContext.list()) {
            if (srv.state !== 'running') continue;
            try {
                als.run(srv, () => fn(srv));
            } catch (error) {
                console.error(`[servers] error while running for server ${srv.id}:`, error);
            }
        }
    },
};

/**
 * State that shared code (like a game adapter) keeps for each server separately.
 * Returns the same object for the same server every time.
 */
export const serverState = <T extends object>(key: string, init: () => T): T => {
    const srv = serverContext.current();
    if (!srv) return init();
    srv.stateBag ??= new Map();
    let st = srv.stateBag.get(key);
    if (!st) {
        st = init();
        srv.stateBag.set(key, st);
    }
    return st as T;
};
