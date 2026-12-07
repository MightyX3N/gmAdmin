import { txHostConfig } from '@core/globalData';
import type { GameAdapter } from './types';
import gmodAdapter from './gmod';
import eggAdapter from './egg';
import consoleFactory from '@lib/console';
const console = consoleFactory('GameAdapters');

export type { GameAdapter } from './types';

/**
 * Keeps the list of game adapters. Garry's Mod is built in, plugins can add more.
 */
export default class GameAdapters {
    private readonly adapters = new Map<string, GameAdapter>();

    constructor() {
        this.register(gmodAdapter);
        this.register(eggAdapter);
    }

    public register(adapter: GameAdapter) {
        if (!adapter || typeof adapter.id !== 'string' || !/^[a-z0-9_-]{2,32}$/.test(adapter.id)) {
            throw new Error('Invalid game adapter id.');
        }
        if (this.adapters.has(adapter.id) && !adapter.pluginId) {
            throw new Error(`Game adapter ${adapter.id} is already registered.`);
        }
        this.adapters.set(adapter.id, adapter);
        console.verbose.log(`Registered game adapter: ${adapter.id}`);
    }

    public unregisterPlugin(pluginId: string) {
        for (const [id, adapter] of this.adapters) {
            if (adapter.pluginId === pluginId) this.adapters.delete(id);
        }
    }

    public get(id: string) {
        return this.adapters.get(id);
    }

    public list() {
        return [...this.adapters.values()];
    }

    /**
     * The adapter of the configured game, falling back to Garry's Mod
     */
    public get current(): GameAdapter {
        const id = txConfig.server.game ?? 'gmod';
        return this.adapters.get(id) ?? gmodAdapter;
    }

    /**
     * Settings of the current game merged with their defaults
     */
    /**
     * The public address players connect to, and the game's join links, once the server reported its public IP
     */
    public getJoinInfo() {
        const publicIp = txCore.cacheStore.get('fxsRuntime:publicIp');
        const port = this.currentSettings.port;
        if (typeof publicIp !== 'string' || !port) {
            return { address: null, joinLink: null, joinDeepLink: null };
        }
        const address = `${publicIp}:${port}`;
        const links = this.current.getJoinLinks?.(address, publicIp) ?? { joinLink: null, joinDeepLink: null };
        return { address, ...links };
    }

    public get currentSettings(): Record<string, any> {
        const adapter = this.current;
        const stored = (txConfig.server.gameSettings ?? {}) as Record<string, any>;
        const out: Record<string, any> = {};
        for (const def of adapter.settings) {
            const val = stored[def.key];
            out[def.key] = (val === undefined || val === null || (def.type === 'number' && typeof val !== 'number'))
                ? def.default
                : val;
        }

        //Host limits (TXHOST_FXS_PORT, TXHOST_INTERFACE, TXHOST_MAX_SLOTS) win over the panel settings.
        //Adapters that use the standard `port`, `ip` and `maxPlayers` keys get them for free.
        const keys = new Set(adapter.settings.map((d) => d.key));
        if (keys.has('port') && txHostConfig.fxsPort) out.port = txHostConfig.fxsPort;
        if (keys.has('ip') && txHostConfig.netInterface) out.ip = txHostConfig.netInterface;
        if (keys.has('maxPlayers') && txHostConfig.forceMaxClients) {
            out.maxPlayers = Math.min(Number(out.maxPlayers) || txHostConfig.forceMaxClients, txHostConfig.forceMaxClients);
        }
        return out;
    }
}
