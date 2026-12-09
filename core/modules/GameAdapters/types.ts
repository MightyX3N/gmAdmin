/**
 * A game adapter teaches gmAdmin how to run and talk to one kind of game server.
 * Garry's Mod is built in. Plugins can register more adapters through the plugin API
 * (see docs/plugins.md); those can implement as much or as little as the game allows.
 */

export type GameSettingType = 'string' | 'number' | 'boolean' | 'secret';

export type GameSettingDef = {
    key: string;
    label: string;
    type: GameSettingType;
    default: string | number | boolean;
    description?: string;
    placeholder?: string;
    min?: number;
    max?: number;
    /** Changing it only takes effect after a restart */
    requiresRestart?: boolean;
    /** On a node the egg or the node decides it (shown as the egg's variable, or the node's port), so the Settings page hides it there */
    fromNode?: boolean;
};

export type GameCapabilities = {
    /** The game server reports players to gmAdmin (join/leave, ids) */
    playerlist: boolean;
    /** Bans/whitelist are enforced when players join */
    joinCheck: boolean;
    /** Has an in-game admin menu */
    inGameMenu: boolean;
    /** Has an Addons page (files on disk) */
    addons: boolean;
    /** Supports Steam Workshop content */
    workshop: boolean;
    /** Has a text config file to edit in the CFG editor */
    cfgEditor: boolean;
    /** Something inside the server (eg. the companion addon) sends heartbeats to gmAdmin.
     *  Without it, the monitor only uses the health check query. */
    heartbeat: boolean;
    /** The server reports resource start events while booting (FiveM style). */
    bootEvents: boolean;
};

export type SpawnContext = {
    /** Folder with the server files */
    dataPath: string;
    /** Absolute path of the main config file */
    cfgPath: string;
    /** Adapter settings (txConfig.server.gameSettings merged with defaults) */
    settings: Record<string, any>;
    /** Extra args from Settings > Server */
    startupArgs: string[];
    /** Where the game server can reach gmAdmin over HTTP, ip:port */
    gmAdminEndpoint: string;
    /** Token the game server uses for the intercom routes */
    luaComToken: string;
    /** Folder of the gmAdmin install (dist) */
    installPath: string;
    gmAdminVersion: string;
    /** Id of this server run, the companion sends it back in API calls */
    mutex: string;
    /** Settings the in-game companion needs (locale, hide admin names...) */
    gameFeatures: Record<string, any>;
};

/**
 * Optional for adapters: the start command for a server on a node (Wings runs it in the game's container,
 * which gives it a terminal). ctx has the container's paths. Null keeps the egg's own start command.
 */
export type ContainerCommandFn = (ctx: SpawnContext) => string | null;

/**
 * For servers on nodes: the game runs with its egg's own startup command, like every game.
 * eggVariables are gmAdmin's settings as the egg's variables (they go in the server's environment),
 * eggExtraArgs are added at the end of the egg's command (things gmAdmin itself needs).
 */
export type EggStartupHooks = {
    eggVariables?(settings: Record<string, any>): Record<string, string>;
    /** The other way: the egg's variables as gmAdmin's settings (when someone changes them on the Settings page) */
    settingsFromEgg?(env: Record<string, string>): Record<string, any>;
    eggExtraArgs?(ctx: SpawnContext): string[];
};

export type SpawnVariables = {
    bin: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
    /** Shown in the logs/diagnostics */
    displayCommand: string;
};

export type ConfigCheckResult = {
    errors?: string;
    warnings?: string;
    /** ip:port the game server will listen on, used for the health check */
    connectEndpoint: string;
};

export type HealthCheckResult = {
    success: true;
    players?: number;
    maxPlayers?: number;
    map?: string;
    name?: string;
} | {
    success: false;
    error: string;
};

export type ServerInfoResult = {
    projectName?: string;
    projectDesc?: string;
    maxPlayers?: number;
    map?: string;
};

export interface GameAdapter {
    readonly id: string;
    readonly name: string;
    /** Short text for the UI, like "Source dedicated server" */
    readonly description?: string;
    /** Set by the plugin loader, undefined for built-in adapters */
    pluginId?: string;
    readonly capabilities: GameCapabilities;
    /** SteamCMD app id of the dedicated server. Used by "Update server files" when a server wasn't made by a recipe */
    readonly serverAppId?: number;
    /** Identifier type used as the player's main key in the database (eg. 'steam') */
    readonly primaryIdType: string;
    /** Config file path relative to the server folder */
    readonly defaultCfgPath: string;
    readonly settings: GameSettingDef[];
    /** How long the server may take to finish booting before it is restarted (seconds).
     *  Used when the game has no boot events. Can be overridden by a 'bootTimeout' setting. */
    readonly bootTimeoutSeconds?: number;

    /** Checks the server folder looks right for this game. Returns an error string or null. */
    validateServerFolder(dataPath: string): Promise<string | null>;
    /** Reads/validates the config and works out where the server will listen */
    checkConfig(ctx: SpawnContext): Promise<ConfigCheckResult>;
    /** Anything to do right before the process starts (install companion addon, write files...) */
    beforeSpawn?(ctx: SpawnContext): Promise<void>;
    getSpawnVariables(ctx: SpawnContext): SpawnVariables;
    /** For servers on nodes, see EggStartupHooks */
    eggStartup?: EggStartupHooks;

    /** Cleans raw process output before it goes to the console/log */
    transformOutput?(chunk: string): string;
    /** Builds the line written to stdin to run a console command */
    formatCommand(cmdName: string, cmdArgs: (string | number | object)[]): string;
    /** Builds the line that fires a gmAdmin event inside the server, or null if not supported */
    formatEvent(eventType: string, data: object): string | null | Promise<string | null>;
    /** Console command that stops the server cleanly */
    readonly quitCommand: string;
    /** If set, how to ask the game to stop (and save) before gmAdmin terminates it:
     *  a console command or a signal, and how long to wait for it to exit. */
    gracefulStop?(): { type: 'command' | 'signal', value: string, timeoutMs: number } | null;

    /** Quick "is it answering?" query used by the monitor every second */
    healthCheck(endpoint: string, timeoutMs: number): Promise<HealthCheckResult>;
    /** Slower query for name/description once the server is up */
    getServerInfo?(endpoint: string): Promise<ServerInfoResult | undefined>;
    /** Rows for the Dashboard's "This server" card (live is getServerInfo's answer while the server runs). Without it, the egg's variables show */
    dashboardInfo?(settings: Record<string, any>, live?: ServerInfoResult): { label: string, value: string }[];
    /** Links players can click to join */
    getJoinLinks?(endpoint: string, publicIp?: string): { joinLink: string | null, joinDeepLink: string | null };
}
