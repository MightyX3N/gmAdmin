import { serverContext } from '@lib/serverContext';
const modulename = 'ServerUpdater';
import fs from 'node:fs';
import path from 'node:path';
import fse from 'fs-extra';
import { steamAppUpdate } from '@lib/steamcmd';
import consoleFactory from '@lib/console';
const console = consoleFactory(modulename);

/**
 * The Steam apps installed in a server folder (the server itself and mounted games).
 * Recipes record them with the steamcmd_app_update and mount_game tasks,
 * so "Update server files" knows what to update.
 */
export type SteamAppRecord = {
    appid: number;
    path: string; //relative to the server folder
    beta?: string;
};

const recordFile = (serverPath: string) => path.join(serverPath, '.gmadmin', 'steamapps.json');

export const readSteamApps = (serverPath: string): SteamAppRecord[] => {
    try {
        const raw = JSON.parse(fs.readFileSync(recordFile(serverPath), 'utf8'));
        if (!Array.isArray(raw?.apps)) return [];
        return raw.apps.filter((a: any) => Number.isInteger(a?.appid) && typeof a?.path === 'string');
    } catch {
        return [];
    }
};

export const recordSteamApp = async (serverPath: string, app: SteamAppRecord) => {
    const apps = readSteamApps(serverPath).filter((a) => !(a.appid === app.appid && a.path === app.path));
    apps.push(app);
    await fse.outputJson(recordFile(serverPath), { version: 1, apps }, { spaces: 2 });
};

/**
 * Resolves a recorded path inside the server folder (never outside it)
 */
const resolveInside = (serverPath: string, relPath: string) => {
    const base = path.resolve(serverPath);
    const full = path.resolve(base, relPath);
    if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`invalid app path: ${relPath}`);
    return full;
};


type UpdateResult = {
    ok: boolean;
    at: number;
    author: string;
    error?: string;
};

/**
 * Stops the server, updates its Steam apps with SteamCMD and starts it again if it was running
 */
class ServerUpdater {
    public running = false;
    public log: string[] = [];
    public last: UpdateResult | null = null;

    private addLog(line: string) {
        const ts = new Date().toLocaleTimeString('en-GB');
        this.log.push(`[${ts}] ${line}`);
        if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    }

    /**
     * The apps an update would touch: the recorded ones, or the game's server app as a fallback
     */
    public getApps(serverPath: string) {
        const recorded = readSteamApps(serverPath);
        if (recorded.length) return recorded;
        const appid = txCore.gameAdapters.current.serverAppId;
        return appid ? [{ appid, path: './' }] : [];
    }

    public async start(author: string) {
        if (this.running) throw new Error('An update is already running.');
        const serverPath = txConfig.server.dataPath;
        if (!serverPath) throw new Error('The server is not set up yet.');
        const apps = this.getApps(serverPath);
        if (!apps.length) throw new Error('This game has no Steam app to update.');

        this.running = true;
        this.log = [];
        this.run(serverPath, apps, author).catch((error) => {
            console.error(`Update failed: ${(error as Error).message}`);
        });
    }

    private async run(serverPath: string, apps: SteamAppRecord[], author: string) {
        let error: string | undefined;
        let wasRunning = false;
        try {
            wasRunning = !!txCore.fxRunner.child?.isAlive;
            if (wasRunning) {
                this.addLog('Stopping the server...');
                const killError = await txCore.fxRunner.killServer('updating the server files', author, false);
                if (typeof killError === 'string') throw new Error(killError);
            }

            for (const app of apps) {
                const installDir = resolveInside(serverPath, app.path);
                this.addLog(`Updating app ${app.appid} in ${app.path}...`);
                let lastKey = '';
                const res = await steamAppUpdate(app.appid, installDir, {
                    beta: app.beta,
                    //no validate: it would put back the stock versions of edited files like mount.cfg
                    validate: false,
                    timeoutMs: 2 * 60 * 60 * 1000,
                    onLine: (line) => {
                        const progress = /Update state \(0x\w+\) ([a-z ]+), progress: ([\d.]+)/.exec(line);
                        if (progress) {
                            const phase = progress[1].trim();
                            const pct = Math.floor(parseFloat(progress[2]));
                            const key = `${phase}:${Math.floor(pct / 10)}`;
                            if (phase !== 'unknown' && key !== lastKey) {
                                lastKey = key;
                                this.addLog(`  ${phase}: ${pct}%`);
                            }
                        } else if (/^(Success|ERROR|Error)/.test(line.trim())) {
                            this.addLog(`  ${line.trim()}`);
                        }
                    },
                });
                if (!res.success) throw new Error(`app ${app.appid}: ${res.error ?? 'SteamCMD failed'}`);
            }
            this.addLog('All apps are up to date.');
        } catch (err) {
            error = (err as Error).message;
            this.addLog(`Update failed: ${error}`);
        } finally {
            this.running = false;
        }

        this.last = { ok: !error, at: Date.now(), author, error };
        txCore.logger.admin.write(author, error
            ? `Server files update failed: ${error}`
            : `Updated the server files (${apps.map((a) => a.appid).join(', ')})`);

        if (wasRunning) {
            this.addLog('Starting the server...');
            const spawnError = await txCore.fxRunner.spawnServer(true);
            if (typeof spawnError === 'string') this.addLog(`Could not start the server: ${spawnError}`);
        }
    }
}

//Each game server has its own updater (its own files, log and running state)
const updaters = new Map<string, ServerUpdater>();
export const serverUpdater = new Proxy({} as ServerUpdater, {
    get(_target, prop) {
        const id = serverContext.current()?.id ?? 'main';
        let updater = updaters.get(id);
        if (!updater) {
            updater = new ServerUpdater();
            updaters.set(id, updater);
        }
        const value = (updater as any)[prop];
        return typeof value === 'function' ? value.bind(updater) : value;
    },
});
