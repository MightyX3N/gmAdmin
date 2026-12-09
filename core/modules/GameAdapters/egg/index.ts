import { sfs } from '@modules/Hosting/serverFs';
import fs from 'node:fs';
import type { GameAdapter } from '../types';
import { serverContext, serverState } from '@lib/serverContext';
import { one } from '@modules/Hosting/db';
import { applyMandatory } from '@routes/gmadmin/content';

/**
 * Any game from a Pterodactyl/Pelican egg, for servers created on a node.
 * gmAdmin runs the egg's startup command, sends its stop command, and treats the server as
 * started when a "done" line shows up in the console. There is no player list or in-game menu,
 * but the console, restarts, schedules, files, Discord status and plugins all work.
 */
//per server: has it printed a done line yet, and what's still being collected
const eggState = () => serverState('egg', () => ({
    booted: false,
    doneMatchers: [] as ((line: string) => boolean)[],
    lineBuffer: '',
    //the egg's features (Pelican's: eula, java_version, gsl_token...)
    features: [] as string[],
    eulaHeld: false,
}));

/** The features the current server's egg lists */
const currentFeatures = (): string[] => {
    const id = serverContext.current()?.id;
    if (!id) return [];
    try {
        const row = one<{ features: string }>('SELECT g.features FROM servers s JOIN games g ON g.id = s.game_id WHERE s.gm_server_id = ?', id);
        const list = JSON.parse(row?.features || '[]');
        return Array.isArray(list) ? list.map(String) : [];
    } catch {
        return [];
    }
};

//what Minecraft prints when its EULA isn't accepted (the same lines Pelican's panel watches for its "eula" feature)
const EULA_LINES = ['you need to agree to the eula in order to run the server', 'go to eula.txt for more info'];
export const EULA_MESSAGE = 'The game needs its EULA accepted before it can run. gmAdmin isn\'t starting it again until it is: accept it on the Console page.';

const parseDone = (raw: unknown): ((line: string) => boolean)[] => {
    let list: string[] = [];
    if (typeof raw === 'string' && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            list = Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
        } catch {
            list = [raw];
        }
    }
    return list.filter(Boolean).map((m) => {
        if (m.startsWith('regex:')) {
            try {
                const re = new RegExp(m.slice(6));
                return (line: string) => re.test(line);
            } catch {
                return () => false;
            }
        }
        return (line: string) => line.includes(m);
    });
};

const currentStop = () => String(txCore.gameAdapters.currentSettings.stopCommand ?? '^C');

const eggAdapter: GameAdapter = {
    id: 'egg',
    name: 'Game',
    description: 'Any game server from a Pterodactyl/Pelican egg (on a node)',
    capabilities: {
        playerlist: false,
        joinCheck: false,
        inGameMenu: false,
        addons: false,
        workshop: false,
        cfgEditor: false,
        heartbeat: false,
        bootEvents: false,
    },
    primaryIdType: 'license',
    defaultCfgPath: '.gmadmin-unused.cfg',
    bootTimeoutSeconds: 900,
    settings: [
        {
            key: 'startupCommand',
            label: 'Startup command',
            type: 'string',
            default: '',
            description: 'The command that starts the game. {{VARIABLE}} is replaced with the environment variable of that name.',
            requiresRestart: true,
            fromNode: true,
        },
        {
            key: 'stopCommand',
            label: 'Stop command',
            type: 'string',
            default: '^C',
            description: 'Typed in the console to stop the game. ^C (or ^SIGTERM) sends a signal instead.',
            fromNode: true,
        },
        {
            key: 'doneLines',
            label: 'Started when the console shows',
            type: 'string',
            default: '',
            description: 'Text (or a JSON list of texts, "regex:..." for a pattern) that means the game finished starting. Empty: started right away.',
            fromNode: true,
        },
        {
            key: 'port',
            label: 'Port',
            type: 'number',
            default: 25565,
            min: 1,
            max: 65535,
            fromNode: true,
        },
    ],

    async validateServerFolder(dataPath) {
        if (!await sfs.exists(dataPath)) return 'The server folder does not exist.';
        return null;
    },

    async checkConfig(ctx) {
        const startup = String(ctx.settings.startupCommand ?? '').trim();
        return {
            errors: startup ? undefined : 'The game has no startup command (Settings > Game).',
            connectEndpoint: `127.0.0.1:${Number(ctx.settings.port) || 25565}`,
        };
    },

    //the plugins/mods the host requires for this game, put in place before it starts
    async beforeSpawn() {
        await applyMandatory().catch((error) => {
            txCore.logger.fxserver.logInformational(`[gmAdmin] Required plugins: ${(error as Error).message}`);
        });
    },

    getSpawnVariables(ctx) {
        const st = eggState();
        st.booted = false;
        st.lineBuffer = '';
        st.eulaHeld = false;
        st.features = currentFeatures();
        st.doneMatchers = parseDone(ctx.settings.doneLines);
        if (!st.doneMatchers.length) st.booted = true;
        //{{VAR}} becomes ${VAR}, like the egg images' own entrypoints do
        const command = String(ctx.settings.startupCommand ?? '')
            .replace(/{{([A-Za-z_][A-Za-z0-9_]*)}}/g, '${$1}');
        const extraArgs = ctx.startupArgs.length ? ' ' + ctx.startupArgs.join(' ') : '';
        return {
            bin: '/bin/sh',
            args: ['-c', command + extraArgs],
            cwd: ctx.dataPath,
            env: {
                SERVER_PORT: String(ctx.settings.port ?? ''),
            },
            displayCommand: command + extraArgs,
        };
    },

    transformOutput(chunk) {
        const st = eggState();
        if (st.features.includes('eula') && !st.eulaHeld) {
            const lower = (st.lineBuffer + chunk).toLowerCase();
            if (EULA_LINES.some((l) => lower.includes(l))) {
                st.eulaHeld = true;
                txCore.fxMonitor.holdRestarts('eula', EULA_MESSAGE);
            }
        }
        if (!st.booted) {
            st.lineBuffer = (st.lineBuffer + chunk).slice(-8192);
            const lines = st.lineBuffer.split(/\r?\n/);
            st.lineBuffer = lines.pop() ?? '';
            for (const line of lines) {
                if (st.doneMatchers.some((m) => m(line))) {
                    st.booted = true;
                    break;
                }
            }
        }
        return chunk;
    },

    formatCommand(cmdName, cmdArgs) {
        const args = cmdArgs.map((a) => typeof a === 'object' ? JSON.stringify(a) : String(a));
        return [cmdName, ...args].join(' ');
    },

    formatEvent() {
        return null;
    },

    get quitCommand() {
        const stop = currentStop();
        return stop.startsWith('^') ? '' : stop;
    },

    gracefulStop() {
        const stop = currentStop().trim();
        if (!stop) return null;
        if (stop.startsWith('^')) {
            const sig = stop.slice(1).toUpperCase();
            const signal = sig === 'C' || sig === '' ? 'SIGINT' : (sig.startsWith('SIG') ? sig : `SIG${sig}`);
            return { type: 'signal', value: signal, timeoutMs: 60_000 };
        }
        return { type: 'command', value: stop, timeoutMs: 60_000 };
    },

    async healthCheck() {
        return eggState().booted
            ? { success: true as const }
            : { success: false as const, error: 'The game is still starting.' };
    },
};

export default eggAdapter;

/** gmAdmin attached to a server that already runs (on a node): it printed its done line before */
export const markEggBooted = () => {
    eggState().booted = true;
};
