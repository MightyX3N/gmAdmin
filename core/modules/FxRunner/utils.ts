import fsp from 'node:fs/promises';
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { txEnv, txHostConfig } from "@core/globalData";
import { resolveCFGFilePath } from "@lib/fxserver/fxsConfigHelper";
import type { SpawnContext } from "@modules/GameAdapters/types";
import path from "path";


/**
 * Blackhole event logger
 */
let lastBlackHoleSpewTime = 0;
const blackHoleSpillMaxInterval = 5000;
export const childProcessEventBlackHole = (...args: any[]) => {
    const currentTime = Date.now();
    if (currentTime - lastBlackHoleSpewTime > blackHoleSpillMaxInterval) {
        //Let's call this "hawking radiation"
        console.verbose.error('ChildProcess unexpected event:');
        console.verbose.dir(args);
        lastBlackHoleSpewTime = currentTime;
    }
};


/**
 * Settings the in-game companion needs (sent on boot in the runtime file and on every config change).
 * In gmAdmin these were ConVars, GMod has no way to pass them at launch, so they go as one object.
 */
export const getGameFeatureVars = () => {
    const checkPlayerJoin = txConfig.banlist.enabled || (
        txConfig.whitelist.mode !== 'disabled'
        && txConfig.whitelist.mode !== 'external'
    );
    return {
        locale: txConfig.general.language ?? 'en',
        serverName: txConfig.general.serverName ?? 'gmAdmin',
        checkPlayerJoin,
        menuEnabled: txConfig.gameFeatures.menuEnabled,
        menuAlignRight: txConfig.gameFeatures.menuAlignRight,
        hideAdminInPunishments: txConfig.gameFeatures.hideAdminInPunishments,
        hideAdminInMessages: txConfig.gameFeatures.hideAdminInMessages,
        hideDefaultAnnouncement: txConfig.gameFeatures.hideDefaultAnnouncement,
        hideDefaultDirectMessage: txConfig.gameFeatures.hideDefaultDirectMessage,
        hideDefaultWarning: txConfig.gameFeatures.hideDefaultWarning,
        hideDefaultScheduledRestartWarning: txConfig.gameFeatures.hideDefaultScheduledRestartWarning,
        whitelistMode: txConfig.whitelist.mode,
    };
};

export const mutableConvarConfigDependencies = [
    'general.*',
    'gameFeatures.*',
    'banlist.enabled',
    'whitelist.mode',
    'whitelist.rejectionMessage',
];


/**
 * Where the game server reaches gmAdmin's HTTP intercom routes
 */
export const getGmAdminEndpoint = () => {
    return txHostConfig.netInterface && txHostConfig.netInterface !== '0.0.0.0'
        ? `${txHostConfig.netInterface}:${txHostConfig.txaPort}`
        : `127.0.0.1:${txHostConfig.txaPort}`;
};


/**
 * Builds the context the game adapter uses to start the server
 */
export const getSpawnContext = (mutex = txCore.fxRunner.child?.mutex ?? 'UNKNW'): SpawnContext => {
    if (!txConfig.server.dataPath) throw new Error('Missing server data path');
    const dataPath = path.normalize(txConfig.server.dataPath);
    return {
        dataPath,
        cfgPath: resolveCFGFilePath(txConfig.server.cfgPath, dataPath),
        settings: txCore.gameAdapters.currentSettings,
        startupArgs: txConfig.server.startupArgs,
        gmAdminEndpoint: getGmAdminEndpoint(),
        luaComToken: txCore.webServer.luaComToken,
        installPath: txEnv.txaPath,
        gmAdminVersion: txEnv.txaVersion,
        mutex,
        gameFeatures: getGameFeatureVars(),
    };
};


/**
 * Type guard for a valid child process
 */
export const isValidChildProcess = (p: any): p is ValidChildProcess => {
    if (!p) return false;
    if (typeof p.pid !== 'number') return false;
    if (!Array.isArray(p.stdio)) return false;
    if (p.stdio.length < 3) return false;
    if (!(p.stdio[1] instanceof Readable)) return false;
    return true;
};
export type ValidChildProcess = ChildProcessWithoutNullStreams & {
    pid: number;
    readonly stdio: [
        Writable,
        Readable,
        Readable,
    ];
};


/**
 * Sanitizes an argument for console input.
 */
export const sanitizeConsoleArgString = (arg: string) => {
    if (typeof arg !== 'string') throw new Error('unexpected type');
    return arg.replaceAll(/(?<!\\)"/g, '\"')
        .replaceAll(/;/g, '\u037e')
        .replaceAll(/\n/g, ' ');
}


/**
 * Stringifies the command arguments for console output.  
 * Arguments are wrapped in double quotes.
 * Double quotes are replaced by unicode equivalent.
 * Objects are JSON.stringified.  
 *   
 * NOTE: We expect the other side to know they have to parse non-string arguments.  
 *   
 * NOTE: Escaping double quotes is working, but escaping semicolon is bugged
 * and doesn't happen when there is an odd number of escaped double quotes in the argument.
 */
export const stringifyConsoleArgs = (args: (string | number | object)[]) => {
    const cleanArgs: string[] = [];
    for (const arg of args) {
        if (typeof arg === 'string') {
            cleanArgs.push(sanitizeConsoleArgString(JSON.stringify(arg)));
        } else if (typeof arg === 'number') {
            cleanArgs.push(sanitizeConsoleArgString(JSON.stringify(arg.toString())));
        } else if (typeof arg === 'object' && arg !== null) {
            const json = JSON.stringify(arg);
            const escaped = json.replaceAll(/"/g, '\\"');
            cleanArgs.push(`"${sanitizeConsoleArgString(escaped)}"`);
        } else {
            throw new Error('arg expected to be string or object');
        }
    }

    return cleanArgs.join(' ');
}


/**
 * Copies the custom locale file from txData to the 'monitor' path, due to sandboxing.
 * FIXME: move to core/lib/fxserver/runtimeFiles.ts
 */
export const setupCustomLocaleFile = async () => {
    if (txConfig.general.language !== 'custom') return;
    const srcPath = txCore.translator.customLocalePath;
    const destRuntimePath = path.resolve(txEnv.txaPath, '.runtime');
    const destFilePath = path.resolve(destRuntimePath, 'locale.json');
    try {
        await fsp.mkdir(destRuntimePath, { recursive: true });
        await fsp.copyFile(srcPath, destFilePath);
    } catch (error) {
        console.tag('FXRunner').error(`Failed to copy custom locale file: ${(error as any).message}`);
    }
}
