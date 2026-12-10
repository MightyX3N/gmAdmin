import { serverContext, serverState } from '@lib/serverContext';
import { applyMandatoryGmod } from '@routes/gmadmin/content';
import fs from 'node:fs';
import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { GameDig } from 'gamedig';
import type { GameAdapter, SpawnContext, ConfigCheckResult, SpawnVariables, HealthCheckResult, GameSettingDef } from '../types';
import { readServerCfgVars } from './serverCfg';
import { installCompanionAddon, isRemotePath, writeEventFile, writeEventFileRemote, writeRuntimeFile } from './companion';
import { sfs } from '@modules/Hosting/serverFs';
import { hostSteamApiKey } from '@modules/Hosting/db';


//per server: the address its A2S query last answered on
const queryState = () => serverState('gmodQuery', () => ({ lastGoodHost: undefined as string | undefined }));
const getLocalIPv4s = () => {
    const out: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const addr of list ?? []) {
            if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
        }
    }
    return out;
};


/**
 * Wraps one argument for a POSIX shell
 */
export const shellQuote = (arg: string) => {
    if (/^[A-Za-z0-9_\-./:=@+,]+$/.test(arg)) return arg;
    return `'${arg.replace(/'/g, `'\\''`)}'`;
};

/**
 * Wraps one argument for the Source console (double quotes, no way to escape them)
 */
export const sourceQuote = (arg: string) => {
    const clean = arg.replace(/["\r\n;]/g, '');
    return `"${clean}"`;
};

export const settingsSchema: GameSettingDef[] = [
    { key: 'port', label: 'Game port', type: 'number', default: 27015, min: 1, max: 65535, requiresRestart: true, description: 'UDP/TCP port the server listens on.', fromNode: true },
    { key: 'ip', label: 'Bind IP', type: 'string', default: '0.0.0.0', requiresRestart: true, description: 'Leave 0.0.0.0 to listen on every interface (needed in Docker).', fromNode: true },
    { key: 'map', label: 'Start map', type: 'string', default: 'gm_construct', requiresRestart: true, fromNode: true },
    { key: 'gamemode', label: 'Gamemode', type: 'string', default: 'sandbox', requiresRestart: true, description: 'Folder name in garrysmod/gamemodes, eg. sandbox or openrp.', fromNode: true },
    { key: 'maxPlayers', label: 'Max players', type: 'number', default: 16, min: 1, max: 128, requiresRestart: true, fromNode: true },
    { key: 'tickrate', label: 'Tickrate', type: 'number', default: 66, min: 10, max: 128, requiresRestart: true, fromNode: true },
    { key: 'workshopCollection', label: 'Workshop collection ID', type: 'string', default: '', requiresRestart: true, placeholder: 'eg. 123456789', description: 'Used with +host_workshop_collection: the server downloads it and players get it automatically. Needs the Steam Web API key below.', fromNode: true },
    { key: 'steamApiKey', label: 'Steam Web API key', type: 'secret', default: '', requiresRestart: true, description: 'Passed as -authkey. Needed for Workshop collections. Get one at steamcommunity.com/dev/apikey.' },
    { key: 'gslt', label: 'Game Server Login Token', type: 'secret', default: '', requiresRestart: true, description: 'Optional sv_setsteamaccount token (steamcommunity.com/dev/managegameservers, App ID 4000).', fromNode: true },
    { key: 'bootTimeout', label: 'Boot timeout (seconds)', type: 'number', default: 600, min: 60, max: 3600, description: 'How long the server may take to start (first Workshop downloads can be slow) before gmAdmin restarts it.' },
    { key: 'disableLuaRefresh', label: 'Disable Lua auto-refresh', type: 'boolean', default: true, requiresRestart: true, description: 'Adds -disableluarefresh, recommended for live servers.', fromNode: true },
];

/**
 * Merges stored settings with the defaults
 */
export const resolveSettings = (stored: Record<string, any> | undefined) => {
    const out: Record<string, any> = {};
    for (const def of settingsSchema) {
        const val = stored?.[def.key];
        out[def.key] = (val === undefined || val === null || (def.type === 'number' && typeof val !== 'number'))
            ? def.default
            : val;
    }
    return out;
};


/**
 * Garry's Mod (srcds) adapter
 */
/**
 * The srcds command line from gmAdmin's settings (relative to the server folder)
 */
const buildSrcdsArgs = (ctx: SpawnContext) => {
    const s = ctx.settings;
    const srcdsArgs = [
        './srcds_run',
        '-game', 'garrysmod',
        '-norestart',
        '-allowlocalhttp',
        '-port', String(s.port),
        '-tickrate', String(s.tickrate),
        '+ip', String(s.ip || '0.0.0.0'),
        '+maxplayers', String(s.maxPlayers),
        '+gamemode', String(s.gamemode || 'sandbox'),
        '+sv_hibernate_think', '1',
    ];
    if (s.disableLuaRefresh) srcdsArgs.push('-disableluarefresh');
    const apiKey = s.steamApiKey || hostSteamApiKey();
    if (apiKey) srcdsArgs.push('-authkey', String(apiKey));
    if (s.workshopCollection) srcdsArgs.push('+host_workshop_collection', String(s.workshopCollection));
    if (s.gslt) srcdsArgs.push('+sv_setsteamaccount', String(s.gslt));

    //Only exec the cfg explicitly if it isn't the one srcds runs by itself
    const defaultCfg = path.resolve(ctx.dataPath, 'garrysmod/cfg/server.cfg');
    const cfgAbs = path.resolve(ctx.cfgPath);
    const cfgDir = path.resolve(ctx.dataPath, 'garrysmod/cfg');
    if (cfgAbs !== defaultCfg && cfgAbs.startsWith(cfgDir + path.sep) && (isRemotePath(cfgAbs) || fs.existsSync(cfgAbs))) {
        srcdsArgs.push('+exec', path.relative(cfgDir, cfgAbs).replace(/\\/g, '/'));
    }
    srcdsArgs.push(...ctx.startupArgs);
    //+map must be the last one, so the cfgs and convars are set before the map loads
    srcdsArgs.push('+map', String(s.map || 'gm_construct'));
    return srcdsArgs;
};

const gmodAdapter: GameAdapter = {
    id: 'gmod',
    name: "Garry's Mod",
    description: 'Source dedicated server (srcds), App ID 4020',
    serverAppId: 4020,
    capabilities: {
        playerlist: true,
        joinCheck: true,
        inGameMenu: true,
        addons: true,
        workshop: true,
        cfgEditor: true,
        heartbeat: true,
        bootEvents: false,
    },
    bootTimeoutSeconds: 600,
    primaryIdType: 'steam',
    defaultCfgPath: 'garrysmod/cfg/server.cfg',
    settings: settingsSchema,
    quitCommand: 'quit',

    async validateServerFolder(dataPath) {
        const runner = path.join(dataPath, 'srcds_run');
        const gameDir = path.join(dataPath, 'garrysmod');
        if (!await sfs.exists(runner)) {
            return `srcds_run was not found in ${dataPath}. Install the server first (the GMod recipes do it with SteamCMD).`;
        }
        if (!await sfs.exists(gameDir)) {
            return `The garrysmod folder was not found in ${dataPath}.`;
        }
        return null;
    },

    async checkConfig(ctx) {
        const settings = ctx.settings;
        const errors: string[] = [];
        const warnings: string[] = [];

        //on a node, Wings installs the game and says when that failed: its files aren't checked here
        if (serverContext.current()?.runner !== 'wings') {
            const folderError = await this.validateServerFolder(ctx.dataPath);
            if (folderError) errors.push(folderError);
        }

        //The cfg is optional for srcds, but if it was set it must be readable
        let cfgVars: Record<string, string> = {};
        if (await sfs.exists(ctx.cfgPath)) {
            try {
                cfgVars = readServerCfgVars(await sfs.readText(ctx.cfgPath));
            } catch (error) {
                errors.push(`Could not read ${ctx.cfgPath}: ${(error as Error).message}`);
            }
        } else {
            warnings.push(`The config file ${ctx.cfgPath} doesn't exist yet, the server will use its defaults.`);
        }
        if (cfgVars.rcon_password) {
            warnings.push('server.cfg sets rcon_password. gmAdmin doesn\'t need RCON, consider removing it.');
        }
        if (settings.workshopCollection && !settings.steamApiKey && !hostSteamApiKey()) {
            warnings.push('A Workshop collection is set but there is no Steam Web API key, the server will not download it.');
        }

        const port = Number(settings.port) || 27015;
        return {
            errors: errors.length ? errors.map((e) => `- ${e}`).join('\n') : undefined,
            warnings: warnings.length ? warnings.map((e) => `- ${e}`).join('\n') : undefined,
            connectEndpoint: `127.0.0.1:${port}`,
        } satisfies ConfigCheckResult;
    },

    async beforeSpawn(ctx) {
        await installCompanionAddon(ctx);
        await writeRuntimeFile(ctx);
        //the addons the host made mandatory for the game (on the Workshop list before it downloads)
        await applyMandatoryGmod().catch((error) => {
            txCore.logger.fxserver.logInformational(`[gmAdmin] Required addons: ${(error as Error).message}`);
        });
        if (txCore.workshop) {
            await txCore.workshop.prepareForSpawn(ctx);
        }
        if (txCore.pluginManager) {
            await txCore.pluginManager.syncGmodAddons(ctx.dataPath);
        }
    },

    getSpawnVariables(ctx) {
        const srcdsArgs = buildSrcdsArgs(ctx);

        //srcds only reads console input and flushes its output on a terminal,
        //so it runs inside a pseudo-terminal made by `script` (util-linux).
        const shellCmd = `stty -echo -onlcr 2>/dev/null; exec ${srcdsArgs.map(shellQuote).join(' ')}`;
        return {
            bin: 'script',
            args: ['-qfec', shellCmd, '/dev/null'],
            cwd: ctx.dataPath,
            env: {
                TERM: 'xterm-256color',
                COLUMNS: '512',
            },
            displayCommand: srcdsArgs
                .map((a, i) => (srcdsArgs[i - 1] === '-authkey' || srcdsArgs[i - 1] === '+sv_setsteamaccount') ? '[REDACTED]' : a)
                .join(' '),
        } satisfies SpawnVariables;
    },

    eggStartup: {
        //the Garry's Mod egg reads these (SRCDS_MAP, GAMEMODE...) in its startup command
        eggVariables(settings) {
            const s = resolveSettings(settings);
            return {
                SRCDS_MAP: String(s.map || 'gm_construct'),
                GAMEMODE: String(s.gamemode || 'sandbox'),
                MAX_PLAYERS: String(s.maxPlayers),
                TICKRATE: String(s.tickrate),
                WORKSHOP_ID: String(s.workshopCollection || ''),
                STEAM_ACC: String(s.gslt || ''),
                LUA_REFRESH: s.disableLuaRefresh ? '0' : '1',
            };
        },
        settingsFromEgg(env) {
            const out: Record<string, any> = {};
            const num = (v: string | undefined) => v !== undefined && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
            if (env.SRCDS_MAP !== undefined) out.map = env.SRCDS_MAP.trim();
            if (env.GAMEMODE !== undefined) out.gamemode = env.GAMEMODE.trim();
            if (num(env.MAX_PLAYERS) !== undefined) out.maxPlayers = num(env.MAX_PLAYERS);
            if (num(env.TICKRATE) !== undefined) out.tickrate = num(env.TICKRATE);
            if (env.WORKSHOP_ID !== undefined) out.workshopCollection = env.WORKSHOP_ID.trim();
            if (env.STEAM_ACC !== undefined) out.gslt = env.STEAM_ACC.trim();
            if (env.LUA_REFRESH !== undefined) out.disableLuaRefresh = env.LUA_REFRESH.trim() !== '1';
            return out;
        },
        //what the egg doesn't pass: gmAdmin's addon talks to gmAdmin over HTTP on a local address,
        //the server keeps thinking while empty (timers, gmAdmin's heartbeat), the Workshop needs the API key
        eggExtraArgs(ctx) {
            const out = ['-allowlocalhttp', '+sv_hibernate_think', '1'];
            const apiKey = ctx.settings.steamApiKey || hostSteamApiKey();
            if (apiKey) out.push('-authkey', String(apiKey));
            return out;
        },
    },

    transformOutput(chunk) {
        //srcds prints its public address once it connects to Steam, used for join links
        const publicIp = /Public IP is (\d{1,3}(?:\.\d{1,3}){3})/.exec(chunk);
        if (publicIp) txCore.cacheStore.set('fxsRuntime:publicIp', publicIp[1]);
        //Remove the carriage returns the terminal adds, and the bell char
        return chunk.replace(/\r(?!\n)/g, '').replace(/\r\n/g, '\n').replace(/\x07/g, '');
    },

    formatCommand(cmdName, cmdArgs) {
        const args = cmdArgs.map((arg) => {
            if (typeof arg === 'object') return sourceQuote(JSON.stringify(arg));
            return sourceQuote(String(arg));
        });
        return [cmdName, ...args].join(' ');
    },

    formatEvent(eventType, data) {
        //The body goes in a file (no length/quote limits), the console only gets its id
        if (!txConfig.server.dataPath) return null;
        const cleanType = eventType.replace(/[^\w]/g, '');
        const dataPath = path.normalize(txConfig.server.dataPath);
        //The type is only there so the Live Console can show what was sent, the addon reads it from the file
        if (isRemotePath(dataPath)) {
            return writeEventFileRemote(dataPath, cleanType, data).then((id) => `gmadmin_event ${id} ${cleanType}`);
        }
        const id = writeEventFile(dataPath, cleanType, data);
        return `gmadmin_event ${id} ${cleanType}`;
    },

    async healthCheck(endpoint, timeoutMs) {
        const [host, port] = endpoint.split(':');
        //srcds doesn't always answer queries on 127.0.0.1 (it replies from its "real" address),
        //so the machine's own addresses are tried too, and the one that works is remembered.
        const hosts = [...new Set([queryState().lastGoodHost ?? host, host, ...getLocalIPv4s()])];
        let lastError = 'no address to query';
        for (const candidate of hosts) {
            try {
                const state = await GameDig.query({
                    type: 'garrysmod',
                    host: candidate,
                    port: Number(port),
                    socketTimeout: Math.max(Math.floor(timeoutMs / hosts.length), 300),
                    attemptTimeout: timeoutMs,
                    maxRetries: 1,
                    givenPortOnly: true,
                });
                queryState().lastGoodHost = candidate;
                return {
                    success: true,
                    players: state.numplayers,
                    maxPlayers: state.maxplayers,
                    map: state.map,
                    name: state.name,
                } satisfies HealthCheckResult;
            } catch (error) {
                lastError = (error as Error).message;
            }
        }
        return {
            success: false,
            error: `HealthCheck A2S query failed: ${lastError}`,
        } satisfies HealthCheckResult;
    },

    async getServerInfo(endpoint) {
        const res = await this.healthCheck(endpoint, 5000);
        if (!res.success) return;
        return {
            projectName: res.name,
            maxPlayers: res.maxPlayers,
            map: res.map,
        };
    },

    dashboardInfo(settings, live) {
        const s = resolveSettings(settings);
        return [
            { label: 'Map', value: String(live?.map || s.map || '') },
            { label: 'Gamemode', value: String(s.gamemode || '') },
        ];
    },

    getJoinLinks(endpoint, publicIp) {
        const [_host, port] = endpoint.split(':');
        if (!publicIp) return { joinLink: null, joinDeepLink: null };
        const deep = `steam://connect/${publicIp}:${port}`;
        return { joinLink: deep, joinDeepLink: deep };
    },
};

export default gmodAdapter;
