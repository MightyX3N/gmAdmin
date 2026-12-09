import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { serverContext } from '@lib/serverContext';
import slash from 'slash';

import consoleFactory, { setConsoleEnvData } from '@lib/console';
import { addLocalIpAddress } from '@lib/host/isIpAddressLocal';
import { parseTxDevEnv, TxDevEnvType } from '@shared/txDevEnv';
import { Overwrite } from 'utility-types';
import fatalError from '@lib/fatalError';
import fs from 'node:fs';
import { getHostVars, hostEnvVarSchemas } from './boot/getHostVars';
import { z, ZodSchema } from 'zod';
import { fromZodError } from 'zod-validation-error';
import consts from '@shared/consts';
import chalk from 'chalk';
const console = consoleFactory();


/**
 * MARK: ENV ALIASES
 * gmAdmin accepts GMADMIN_* env vars as aliases of the TXHOST_* ones (e.g. GMADMIN_DATA_PATH).
 */
for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GMADMIN_') || value === undefined) continue;
    const txKey = 'TXHOST_' + key.substring('GMADMIN_'.length);
    if (process.env[txKey] === undefined) process.env[txKey] = value;
}


/**
 * MARK: GETTING VARIABLES
 */
//Get OSType
const osTypeVar = os.type();
let isWindows;
if (osTypeVar === 'Windows_NT') {
    isWindows = true;
} else if (osTypeVar === 'Linux') {
    isWindows = false;
} else {
    fatalError.GlobalData(0, `OS type not supported: ${osTypeVar}`);
}

//Simple env vars
const ignoreDeprecatedConfigs = process.env?.TXHOST_IGNORE_DEPRECATED_CONFIGS === 'true';


/**
 * MARK: HELPERS
 */
const cleanPath = (x: string) => slash(path.normalize(x));
const handleMultiVar = <T extends ZodSchema>(
    name: string,
    schema: T,
    procenv: z.infer<T> | undefined,
    zapcfg: string | number | undefined,
    convar: any,
): z.infer<T> | undefined => {
    const alt = zapcfg ?? convar;
    if (alt === undefined) {
        return procenv;
    }
    const whichAlt = zapcfg !== undefined ? 'txAdminZapConfig.json' : 'ConVar';
    if (procenv !== undefined) {
        console.warn(`WARNING: Both the environment variable 'TXHOST_${name}' and the ${whichAlt} equivalent are set. The environment variable will be prioritized.`);
        return procenv;
    }
    const parsed = schema.safeParse(alt);
    if (!parsed.success) {
        fatalError.GlobalData(20, [
            `Invalid value for the TXHOST_${name}-equivalent config in ${whichAlt}.`,
            ['Value', alt],
            'For more information: https://github.com/MightyX3N/gmAdmin/blob/main/docs/env-config.md',
        ], fromZodError(parsed.error, { prefix: null }));
    }
    return parsed.data;
}


/**
 * MARK: DEV ENV
 */
type TxDevEnvEnabledType = Overwrite<TxDevEnvType, {
    ENABLED: true;
    SRC_PATH: string, //required in core/webserver, core/getReactIndex.ts
    VITE_URL: string, //required in core/getReactIndex.ts
}>;
type TxDevEnvDisabledType = Overwrite<TxDevEnvType, {
    ENABLED: false;
    SRC_PATH: undefined;
    VITE_URL: undefined;
    TXAPI_URL: undefined;
}>;
let _txDevEnv: TxDevEnvEnabledType | TxDevEnvDisabledType;
const devVars = parseTxDevEnv();
if (devVars.ENABLED) {
    console.debug('Starting gmAdmin in DEV mode.');
    if (!devVars.SRC_PATH || !devVars.VITE_URL) {
        fatalError.GlobalData(8, 'Missing TXDEV_VITE_URL and/or TXDEV_SRC_PATH env variables.');
    }
    _txDevEnv = devVars as TxDevEnvEnabledType;
} else {
    _txDevEnv = {
        ...devVars,
        SRC_PATH: undefined,
        VITE_URL: undefined,
        TXAPI_URL: undefined,
    } as TxDevEnvDisabledType;
}


/**
 * MARK: CHECK HOST VARS
 * gmAdmin runs as a plain Node.js process (no FXServer natives).
 * Everything that gmAdmin used to read from ConVars comes from env vars or the install folder.
 */
//Install folder: dist/core/index.js -> dist/
const resolveInstallPath = () => {
    if (process.env.GMADMIN_INSTALL_PATH) return process.env.GMADMIN_INSTALL_PATH;
    const entry = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : process.cwd();
    return path.basename(entry) === 'core' ? path.resolve(entry, '..') : entry;
};
const txaPath = cleanPath(resolveInstallPath());

//Version: written into dist/package.json by the build
let txaVersion = '0.0.0';
try {
    const pkg = JSON.parse(fs.readFileSync(path.join(txaPath, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.length) txaVersion = pkg.version;
} catch (error) { }
if (_txDevEnv.ENABLED && txaVersion === '0.0.0') txaVersion = '0.0.0-dev';

//Game server install folder (the folder with srcds_run). Only a default, the real one lives in txConfig.server.dataPath
const fxsPath = cleanPath(process.env.TXHOST_SERVER_PATH ?? path.join(txaPath, '..', 'server'));
const fxsVersion = 0;
const fxsVerParsed = { valid: true, build: 0, branch: 'master', platform: isWindows ? 'windows' : 'linux' };


//Setting the variables in console without it having to importing from here (circular dependency)
setConsoleEnvData(
    txaVersion,
    txaPath,
    _txDevEnv.ENABLED,
    _txDevEnv.VERBOSE
);


/**
 * MARK: TXDATA & PROFILE 
 */
const hostVars = getHostVars();
//Setting data path
let hasCustomDataPath = false;
let dataPath = cleanPath(path.join(txaPath, '..', 'txData'));
const dataPathVar = handleMultiVar(
    'DATA_PATH',
    hostEnvVarSchemas.DATA_PATH,
    hostVars.DATA_PATH,
    undefined,
    undefined,
);
if (dataPathVar) {
    hasCustomDataPath = true;
    dataPath = cleanPath(dataPathVar);
}

//Check paths for non-ASCII characters
//NOTE: Non-ASCII in one of those paths (don't know which) will make NodeJS crash due to a bug in v8 (or something)
//      when running localization methods like Date.toLocaleString().
//      There was also an issue with the slash() lib and with the +exec on FXServer
const nonASCIIRegex = /[^\x00-\x80]+/g;
const colorNonAscii = (x: string) => chalk.black.bgGreenBright(
    x.replaceAll(nonASCIIRegex, (m) => chalk.bgRedBright(m))
);
if (nonASCIIRegex.test(fxsPath) || nonASCIIRegex.test(dataPath)) {
    fatalError.GlobalData(7, [
        'Due to environmental restrictions, your paths CANNOT contain non-ASCII characters.',
        'Example of non-ASCII characters: çâýå, ρέθ, ñäé, ēļæ, глж, เซิร์, 警告.',
        'Please move gmAdmin and its data folder to paths without those characters.',
        'Server path: ' + colorNonAscii(fxsPath),
        'Data path: ' + colorNonAscii(dataPath),
    ]);
}

//Profile - not available as env var
let profileVar: string | undefined = process.env.TXHOST_PROFILE;
if (profileVar) {
    profileVar = profileVar.replace(/[^a-z0-9._-]/gi, '');
    if (profileVar.endsWith('.base')) {
        fatalError.GlobalData(13, [
            ['Invalid server profile name', profileVar],
            'Profile names cannot end with ".base".',
            'It looks like you are trying to point to a server folder instead of a profile.',
        ]);
    }
    if (!profileVar.length) {
        fatalError.GlobalData(14, [
            'Invalid server profile name.',
            'If you are using Google Translator on the instructions page,',
            'make sure there are no additional spaces in your command.',
        ]);
    }
}
const profileName = profileVar ?? 'default';
const profilePath = cleanPath(path.join(dataPath, profileName));


/**
 * MARK: NETWORKING
 */
const zapVars: any = undefined;

//No default, no convar/zap cfg
const txaUrl = hostVars.TXA_URL;

//txAdmin port
const txaPort = handleMultiVar(
    'TXA_PORT',
    hostEnvVarSchemas.TXA_PORT,
    hostVars.TXA_PORT,
    zapVars?.txAdminPort,
    undefined,
) ?? 40120;

//fxserver port
const fxsPort = handleMultiVar(
    'FXS_PORT',
    hostEnvVarSchemas.FXS_PORT,
    hostVars.FXS_PORT,
    zapVars?.forceFXServerPort,
    undefined,
);

//Forced interface
const netInterface = handleMultiVar(
    'INTERFACE',
    hostEnvVarSchemas.INTERFACE,
    hostVars.INTERFACE,
    zapVars?.forceInterface,
    undefined,
);
if (netInterface) {
    addLocalIpAddress(netInterface);
}


/**
 * MARK: GENERAL
 */
const forceGameName = hostVars.GAME_NAME;
const hostApiToken = hostVars.API_TOKEN;

const forceMaxClients = handleMultiVar(
    'MAX_SLOTS',
    hostEnvVarSchemas.MAX_SLOTS,
    hostVars.MAX_SLOTS,
    zapVars?.deployerDefaults?.maxClients,
    undefined,
);

const forceQuietMode = handleMultiVar(
    'QUIET_MODE',
    hostEnvVarSchemas.QUIET_MODE,
    hostVars.QUIET_MODE,
    zapVars?.deployerDefaults?.maxClients,
    undefined,
) ?? false;


/**
 * MARK: PROVIDER
 */
const providerName = handleMultiVar(
    'PROVIDER_NAME',
    hostEnvVarSchemas.PROVIDER_NAME,
    hostVars.PROVIDER_NAME,
    zapVars?.providerName,
    undefined,
);
const providerLogo = handleMultiVar(
    'PROVIDER_LOGO',
    hostEnvVarSchemas.PROVIDER_LOGO,
    hostVars.PROVIDER_LOGO,
    zapVars?.loginPageLogo,
    undefined,
);


/**
 * MARK: DEFAULTS
 */
const defaultDbHost = handleMultiVar(
    'DEFAULT_DBHOST',
    hostEnvVarSchemas.DEFAULT_DBHOST,
    hostVars.DEFAULT_DBHOST,
    zapVars?.deployerDefaults?.mysqlHost,
    undefined,
);
const defaultDbPort = handleMultiVar(
    'DEFAULT_DBPORT',
    hostEnvVarSchemas.DEFAULT_DBPORT,
    hostVars.DEFAULT_DBPORT,
    zapVars?.deployerDefaults?.mysqlPort,
    undefined,
);
const defaultDbUser = handleMultiVar(
    'DEFAULT_DBUSER',
    hostEnvVarSchemas.DEFAULT_DBUSER,
    hostVars.DEFAULT_DBUSER,
    zapVars?.deployerDefaults?.mysqlUser,
    undefined,
);
const defaultDbPass = handleMultiVar(
    'DEFAULT_DBPASS',
    hostEnvVarSchemas.DEFAULT_DBPASS,
    hostVars.DEFAULT_DBPASS,
    zapVars?.deployerDefaults?.mysqlPassword,
    undefined,
);
const defaultDbName = handleMultiVar(
    'DEFAULT_DBNAME',
    hostEnvVarSchemas.DEFAULT_DBNAME,
    hostVars.DEFAULT_DBNAME,
    zapVars?.deployerDefaults?.mysqlDatabase,
    undefined,
);

//Default Master Account
type DefaultMasterAccount = {
    username: string;
    fivemId?: string;
    password?: string;
} | {
    username: string;
    password: string;
} | undefined;
let defaultMasterAccount: DefaultMasterAccount;
const bcryptRegex = /^\$2[aby]\$[0-9]{2}\$[A-Za-z0-9./]{53}$/;
if (hostVars.DEFAULT_ACCOUNT) {
    let [username, fivemId, password] = hostVars.DEFAULT_ACCOUNT.split(':') as (string | undefined)[];
    if (username === '') username = undefined;
    if (fivemId === '') fivemId = undefined;
    if (password === '') password = undefined;

    const errArr: [string, any][] = [
        ['Username', username],
        ['SteamID64', fivemId],
        ['Password', password],
    ];
    if (!username || !consts.regexValidFivemUsername.test(username)) {
        fatalError.GlobalData(21, [
            'Invalid default account username.',
            'Usernames are 3-20 letters, numbers, dots, dashes or underscores.',
            ...errArr,
        ]);
    }
    if (fivemId && !consts.validIdentifierParts.steam.test(fivemId)) {
        fatalError.GlobalData(22, [
            'Invalid default account SteamID64.',
            'It should be the 17 digit SteamID64 (7656119...).',
            ...errArr,
        ]);
    }
    if (password && !bcryptRegex.test(password)) {
        fatalError.GlobalData(23, [
            'Invalid default account password.',
            'Expected bcrypt hash.',
            ...errArr,
        ]);
    }
    if (!fivemId && !password) {
        fatalError.GlobalData(24, [
            'Invalid default account.',
            'Expected at least the SteamID64 or password to be present.',
            ...errArr,
        ]);
    }
    defaultMasterAccount = {
        username,
        fivemId,
        password,
    };
} else if (zapVars?.defaultMasterAccount) {
    const username = zapVars.defaultMasterAccount?.name;
    const password = zapVars.defaultMasterAccount?.password_hash;
    if (!consts.regexValidFivemUsername.test(username)) {
        fatalError.GlobalData(25, [
            'Invalid default account username.',
            'It should be a valid FiveM username.',
            ['Username', username],
        ]);
    }
    if (!bcryptRegex.test(password)) {
        fatalError.GlobalData(26, [
            'Invalid default account password.',
            'Expected bcrypt hash.',
            ['Hash', password],
        ]);
    }
    defaultMasterAccount = {
        username: username,
        password: password,
    };
}

//Default Steam Web API key and Game Server Login Token (pre-filled in the deployer)
const defaultSteamKey = hostVars.DEFAULT_STEAMKEY;
const defaultGslt = hostVars.DEFAULT_GSLT;


/**
 * MARK: FINAL SETUP
 */
if (ignoreDeprecatedConfigs) {
    console.verbose.debug('TXHOST_IGNORE_DEPRECATED_CONFIGS is set to true. Ignoring deprecated configs.');
}

const isPterodactyl = !isWindows && process.env?.TXADMIN_ENABLE === '1';
const isZapHosting = providerName === 'ZAP-Hosting';
const setConsoleTitle = !(isPterodactyl || isZapHosting || providerName); //assume not a terminal


//FXServer Display Version
let fxsVersionTag = 'gmod';
if (fxsVerParsed.branch && fxsVerParsed.branch !== 'master') {
    fxsVersionTag += '-ft';
}

let providerTag = '';
const partnerPrefixes = {
    'gportal': 'GPor',
    'nitrado': 'Nitr',
    'nodecraft': 'NoCr',
    'shockbyte': 'ShBy',
    'xrealm': 'XRea',
    'zaphosting': 'ZapH',
} as { [key: string]: string };
if (providerName) {
    const cleanName = providerName.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (cleanName in partnerPrefixes) {
        providerTag = partnerPrefixes[cleanName];
    }
}

if (providerTag) {
    fxsVersionTag += `/${providerTag}`;
} else if (fs.existsSync('/.dockerenv')) {
    fxsVersionTag += '/Docker';
} else if (isPterodactyl) {
    fxsVersionTag += '/Ptero';
} else if (isWindows && fxsVerParsed.platform === 'windows') {
    fxsVersionTag += '/Win';
} else if (!isWindows && fxsVerParsed.platform === 'linux') {
    fxsVersionTag += '/Lin';
} else {
    fxsVersionTag += '/Unk';
}


/**
 * MARK: Exports
 */
export const txDevEnv = Object.freeze(_txDevEnv);

export const txEnv = Object.freeze({
    //Calculated
    isWindows,
    setConsoleTitle,

    //TODO: remove, used only in diagnostics (HB Data + page)
    isPterodactyl,
    isZapHosting, //NOTE: This one is also used in authLogic to disable src check

    //Natives
    fxsVersionTag,
    fxsVersion,
    txaVersion,
    txaPath,
    fxsPath,

    //ConVar
    profileName,
    /** The profile folder itself (where the main server and shared files like admins.json live) */
    baseProfilePath: profilePath,
    /** The folder of the server the current code runs for (see serverContext) */
    get profilePath() {
        return serverContext.current()?.profilePath ?? profilePath;
    },
    profileSubPath: (...parts: string[]) => path.join(serverContext.current()?.profilePath ?? profilePath, ...parts),
});

export const txHostConfig = Object.freeze({
    //General
    dataPath,
    dataSubPath: (...parts: string[]) => path.join(dataPath, ...parts),
    hasCustomDataPath,
    forceGameName,
    forceMaxClients,
    forceQuietMode,
    hostApiToken,

    //Networking
    txaUrl,
    txaPort,
    fxsPort,
    netInterface,

    //Provider
    providerName,
    providerLogo,
    sourceName: providerName ?? 'Host Config',

    //Defaults
    defaults: {
        account: defaultMasterAccount,
        steamKey: defaultSteamKey,
        gslt: defaultGslt,
        dbHost: defaultDbHost,
        dbPort: defaultDbPort,
        dbUser: defaultDbUser,
        dbPass: defaultDbPass,
        dbName: defaultDbName,
    },
});


//DEBUG
// console.dir(txEnv, { compact: true });
// console.dir(txDevEnv, { compact: true });
// console.dir(txHostConfig, { compact: true });
