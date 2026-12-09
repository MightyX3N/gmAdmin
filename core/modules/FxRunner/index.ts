import { spawn } from 'node:child_process';
import { serverUpdater } from '@lib/serverUpdater';
import { setTimeout as sleep } from 'node:timers/promises';
import { customAlphabet } from 'nanoid/non-secure';
import dict49 from 'nanoid-dictionary/nolookalikes';
import consoleFactory from '@lib/console';
import { resolveCFGFilePath } from '@lib/fxserver/fxsConfigHelper';
import { msToShortishDuration } from '@lib/misc';
import { SYM_SYSTEM_AUTHOR } from '@lib/symbols';
import { UpdateConfigKeySet } from '@modules/ConfigStore/utils';
import { serverContext } from '@lib/serverContext';
import { adjustSpawnContext, startOnNode } from '@modules/Hosting/runner';
import { type ValidChildProcess, childProcessEventBlackHole, getGameFeatureVars, getSpawnContext, isValidChildProcess, mutableConvarConfigDependencies, setupCustomLocaleFile } from './utils';
import ProcessManager, { ChildProcessStateInfo } from './ProcessManager';
import ConsoleLineEnum from '@modules/Logger/FXServerLogger/ConsoleLineEnum';
import { txEnv, txHostConfig } from '@core/globalData';
import fs from 'node:fs';
import path from 'node:path';
const console = consoleFactory('FxRunner');
const genMutex = customAlphabet(dict49, 5);

const MIN_KILL_DELAY = 250;


/**
 * Module responsible for handling the FXServer process.
 * 
 * FIXME: the methods that return error string should either throw or return 
 * a more detailed and better formatted object
 */
export default class FxRunner {
    static readonly configKeysWatched = [...mutableConvarConfigDependencies];

    public readonly history: ChildProcessStateInfo[] = [];
    private proc: ProcessManager | null = null;
    private isAwaitingShutdownNoticeDelay = false;
    private isAwaitingRestartSpawnDelay = false;
    private restartSpawnBackoffDelay = 0;


    constructor() {
        this.killOrphanServer();
    }


    /**
     * If gmAdmin crashed or was killed, the game server (own process group) may still be running
     * and holding the ports. Stop it before anything else.
     */
    private killOrphanServer() {
        const pidFile = txEnv.profileSubPath('data', 'server.pid');
        try {
            if (!fs.existsSync(pidFile)) return;
            const pid = parseInt(fs.readFileSync(pidFile, 'utf8'));
            fs.rmSync(pidFile, { force: true });
            if (!Number.isInteger(pid) || pid <= 1) return;
            const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
            if (!cmdline.includes('script') && !cmdline.includes('srcds')) return;
            console.warn(`Stopping the game server left running by the last gmAdmin process (pid ${pid}).`);
            try { process.kill(-pid, 'SIGTERM'); } catch (error) { process.kill(pid, 'SIGTERM'); }
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline) {
                try { process.kill(pid, 0); } catch (error) { return; }
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
            }
            try { process.kill(-pid, 'SIGKILL'); } catch (error) { }
        } catch (error) {
            //process doesn't exist anymore, nothing to do
        }
    }


    //MARK: SIGNALS
    /**
     * Triggers a convar update
     */
    public handleConfigUpdate(updatedConfigs: UpdateConfigKeySet) {
        this.updateMutableConvars().catch(() => { });
    }


    /**
     * Gracefully shutdown when gmAdmin gets an exit event.  
     * There is no time for a more graceful shutdown with announcements and events.  
     * Will only use the quit command and wait for the process to exit.  
     */
    public handleShutdown() {
        //servers on nodes keep running while gmAdmin restarts or updates
        if (this.proc?.detach()) return null;
        if (!this.proc?.isAlive || !this.proc.stdin) return null;
        const graceful = txCore.gameAdapters.current.gracefulStop?.();
        if (graceful) {
            return this.proc.requestStop(graceful.type, graceful.value, graceful.timeoutMs);
        }
        this.proc.stdin.write(txCore.gameAdapters.current.quitCommand + '\n');
        return new Promise<void>((resolve) => {
            this.proc?.onExit(resolve); //will let fxserver finish by itself
        });
    }


    /**
     * Receives the signal that all the start banner was already printed and other modules loaded
     */
    public signalStartReady() {
        if (!txConfig.server.autoStart) {
            //a server on a node that still runs from before gmAdmin restarted: gmAdmin attaches to it again
            if (serverContext.current()?.runner === 'wings' && this.isConfigured) {
                const srv = serverContext.current()!;
                import('@modules/Hosting/runner').then(({ runsOnNode }) => serverContext.run(srv, async () => {
                    if (await runsOnNode().catch(() => false)) serverContext.run(srv, () => this.spawnServer(true));
                }));
            }
            return;
        }

        if (!this.isConfigured) {
            return console.warn('Please open gmAdmin on the browser to configure your server.');
        }

        if (!txCore.adminStore.hasAdmins()) {
            return console.warn('The server will not auto start because there are no admins configured.');
        }

        if (txConfig.server.quiet || txHostConfig.forceQuietMode) {
            console.defer(1000).warn('Quiet mode is enabled. Access the Live Console to see the logs.');
        }

        this.spawnServer(true);
    }


    /**
     * Handles boot signals related to bind errors and sets the backoff delay.  
     * On successfull bind, the backoff delay is reset to 0.  
     * On bind error, the backoff delay is increased by 5s, up to 45s.
     * @returns the new backoff delay in ms
     */
    public signalSpawnBackoffRequired(required: boolean) {
        if (required) {
            this.restartSpawnBackoffDelay = Math.min(
                this.restartSpawnBackoffDelay + 5_000,
                45_000
            );
        } else {
            if (this.restartSpawnBackoffDelay) {
                console.verbose.debug('Server booted successfully, resetting spawn backoff delay.');
            }
            this.restartSpawnBackoffDelay = 0;
        }
        return this.restartSpawnBackoffDelay;
    }


    //MARK: SPAWN
    /**
     * Spawns the FXServer and sets up all the event handlers.
     * NOTE: Don't use txConfig in here to avoid race conditions.
     */
    public async spawnServer(shouldAnnounce = false) {
        //If gmAdmin is shutting down
        if(txManager.isShuttingDown) {
            const msg = `Cannot start the server while gmAdmin is shutting down.`;
            console.error(msg);
            return msg;
        }

        //If the server files are being updated
        if (serverUpdater.running) {
            const msg = `Cannot start the server while its files are being updated.`;
            console.error(msg);
            return msg;
        }

        //If the server is already alive
        if (this.proc !== null) {
            const msg = `The server has already started.`;
            console.error(msg);
            return msg;
        }

        //someone starts it: whatever made gmAdmin stop starting it by itself is over
        txCore.fxMonitor.noteSpawn();

        //Setup spawn variables & locale file
        const adapter = txCore.gameAdapters.current;
        let spawnCtx;
        const newServerMutex = genMutex();
        try {
            txCore.webServer.resetToken();
            spawnCtx = adjustSpawnContext(getSpawnContext(newServerMutex));
        } catch (error) {
            const errMsg = `Error setting up spawn variables: ${(error as any).message}`;
            console.error(errMsg);
            return errMsg;
        }
        try {
            await setupCustomLocaleFile();
        } catch (error) {
            const errMsg = `Error copying custom locale: ${(error as any).message}`;
            console.error(errMsg);
            return errMsg;
        }

        //If there is any server configuration missing
        if (!this.isConfigured) {
            const msg = `Cannot start the server with missing configuration (serverDataPath || cfgPath).`;
            console.error(msg);
            return msg;
        }

        //Validating the server folder & configuration
        let netEndpointDetected: string;
        try {
            const result = await adapter.checkConfig(spawnCtx);
            if (result.errors || !result.connectEndpoint) {
                const msg = `**Unable to start the server due to error(s):**\n${result.errors}`;
                console.error(msg);
                return msg;
            }
            if (result.warnings) {
                const msg = `**Warning regarding your configuration:**\n${result.warnings}`;
                console.warn(msg);
            }
            netEndpointDetected = result.connectEndpoint;
        } catch (error) {
            const errMsg = `Config error: ${(error as any).message}`;
            console.error(errMsg);
            return errMsg;
        }

        //Game specific preparation (companion addon, workshop, runtime file...)
        try {
            await adapter.beforeSpawn?.(spawnCtx);
        } catch (error) {
            const errMsg = `Error preparing the server: ${(error as any).message}`;
            console.error(errMsg);
            return errMsg;
        }

        let spawnVars;
        try {
            spawnVars = adapter.getSpawnVariables(spawnCtx);
            console.verbose.debug(`Spawn command: ${spawnVars.displayCommand}`);
        } catch (error) {
            const errMsg = `Error building the start command: ${(error as any).message}`;
            console.error(errMsg);
            return errMsg;
        }

        //Reseting monitor stats
        txCore.fxMonitor.resetState();

        //Resetting frontend playerlist
        txCore.webServer.webSocket.buffer('playerlist', {
            mutex: newServerMutex,
            type: 'fullPlayerlist',
            playerlist: [],
        });

        //Announcing
        if (shouldAnnounce) {
            txCore.discordBot.sendAnnouncement({
                type: 'success',
                description: {
                    key: 'server_actions.spawning_discord',
                    data: { servername: txConfig.general.serverName },
                },
            });
        }

        //Starting server: on a node through Wings, otherwise as a child process here
        let childProc: ValidChildProcess;
        if (serverContext.current()?.runner === 'wings') {
            try {
                childProc = await startOnNode(adapter, spawnCtx) as unknown as ValidChildProcess;
            } catch (error) {
                const errMsg = `Could not start the server on its node: ${(error as Error).message}`;
                console.error(errMsg);
                return errMsg;
            }
        } else {
            const localProc = spawn(
                spawnVars.bin,
                spawnVars.args,
                {
                    cwd: spawnVars.cwd,
                    env: { ...process.env, ...spawnVars.env },
                    stdio: ['pipe', 'pipe', 'pipe'],
                    detached: true, //own process group, so the whole tree can be killed
                },
            );
            if (!isValidChildProcess(localProc)) {
                const errMsg = `Failed to run \n${spawnVars.bin}`;
                console.error(errMsg);
                return errMsg;
            }
            childProc = localProc;
            //Remember the pid, so a server left behind by a crashed gmAdmin can be stopped on the next boot
            try {
                fs.writeFileSync(txEnv.profileSubPath('data', 'server.pid'), String(childProc.pid));
            } catch (error) { }
        }
        this.proc = new ProcessManager(childProc, {
            mutex: newServerMutex,
            netEndpoint: netEndpointDetected,
            onStatusUpdate: () => {
                txCore.webServer.webSocket.pushRefresh('status');
            }
        });
        txCore.logger.fxserver.logFxserverSpawn(this.proc.pid.toString());

        //Setting up StdIO
        const transform = adapter.transformOutput?.bind(adapter) ?? ((x: string) => x);
        childProc.stdout.setEncoding('utf8');
        childProc.stderr.setEncoding('utf8');
        childProc.stdout.on('data', (data: string) => {
            const out = transform(data);
            txCore.logger.fxserver.writeFxsOutput(ConsoleLineEnum.StdOut, out);
            for (const fn of this.outputListeners) {
                try { fn(out); } catch { }
            }
        });
        childProc.stderr.on('data', (data: string) => {
            txCore.logger.fxserver.writeFxsOutput(ConsoleLineEnum.StdErr, transform(data));
        });

        //_Almost_ don't care
        childProc.stdin.on('error', childProcessEventBlackHole);
        childProc.stdin.on('data', childProcessEventBlackHole);
        childProc.stdout.on('error', childProcessEventBlackHole);
        childProc.stderr.on('error', childProcessEventBlackHole);

        //gmAdmin restarted and found the server still running on its node: the game has the old connection
        //settings (token), so it reads the new ones gmAdmin just wrote for it
        if ((childProc as any).attachedToRunning) {
            this.sendEvent('reloadRuntime', {});
        }

        //FIXME: return a more detailed object
        return null;
    }


    //MARK: CONTROL
    /**
     * Restarts the FXServer
     */
    public async restartServer(reason: string, author: string | typeof SYM_SYSTEM_AUTHOR) {
        //Prevent concurrent restart request
        const respawnDelay = this.restartSpawnDelay;
        if (this.isAwaitingRestartSpawnDelay) {
            const durationStr = msToShortishDuration(
                respawnDelay.ms,
                { units: ['m', 's', 'ms'] }
            );
            return `A restart is already in progress, with a delay of ${durationStr}.`;
        }

        try {
            //Restart server
            const killError = await this.killServer(reason, author, true);
            if (killError) return killError;

            //Give time for the OS to release the ports

            if (respawnDelay.isBackoff) {
                console.warn(`Restarting the fxserver with backoff delay of ${respawnDelay.ms}ms`);
            }
            this.isAwaitingRestartSpawnDelay = true;
            await sleep(respawnDelay.ms);
            this.isAwaitingRestartSpawnDelay = false;

            //Start server again :)
            return await this.spawnServer();
        } catch (error) {
            const errMsg = `Couldn't restart the server.`;
            console.error(errMsg);
            console.verbose.dir(error);
            return errMsg;
        } finally {
            //Make sure the flag is reset
            this.isAwaitingRestartSpawnDelay = false;
        }
    }


    /**
     * Kills the FXServer child process.  
     * NOTE: isRestarting might be true even if not called by this.restartServer().
     */
    public async killServer(reason: string, author: string | typeof SYM_SYSTEM_AUTHOR, isRestarting = false) {
        if (!this.proc) return null; //nothing to kill

        //Prepare vars
        const shutdownDelay = Math.max(txConfig.server.shutdownNoticeDelayMs, MIN_KILL_DELAY);
        const reasonString = reason ?? 'no reason provided';
        const messageType = isRestarting ? 'restarting' : 'stopping';
        const messageColor = isRestarting ? 'warning' : 'danger';
        const tOptions = {
            servername: txConfig.general.serverName,
            reason: reasonString,
        };

        //Prevent concurrent kill request
        if (this.isAwaitingShutdownNoticeDelay) {
            const durationStr = msToShortishDuration(
                shutdownDelay,
                { units: ['m', 's', 'ms'] }
            );
            return `A shutdown is already in progress, with a delay of ${durationStr}.`;
        }

        try {
            //If the process is alive, send warnings event and await the delay
            if (this.proc.isAlive) {
                this.sendEvent('serverShuttingDown', {
                    delay: txConfig.server.shutdownNoticeDelayMs,
                    author: typeof author === 'string' ? author : 'gmAdmin',
                    message: txCore.translator.t(`server_actions.${messageType}`, tOptions),
                });
                this.isAwaitingShutdownNoticeDelay = true;
                await sleep(shutdownDelay);
                this.isAwaitingShutdownNoticeDelay = false;
            }

            //Games that save on stop get asked first (console command or signal), then terminated
            const graceful = txCore.gameAdapters.current.gracefulStop?.();
            if (graceful && this.proc.isAlive) {
                await this.proc.requestStop(graceful.type, graceful.value, graceful.timeoutMs);
            }

            //Stopping server
            this.proc.destroy();
            const debugInfo = this.proc.stateInfo;
            this.history.push(debugInfo);
            this.proc = null;

            //Cleanup
            txCore.fxScheduler.handleServerClose();
            txCore.fxResources.handleServerClose();
            txCore.fxPlayerlist.handleServerClose(debugInfo.mutex);
            txCore.metrics.svRuntime.logServerClose(reasonString);
            txCore.discordBot.sendAnnouncement({
                type: messageColor,
                description: {
                    key: `server_actions.${messageType}_discord`,
                    data: tOptions,
                },
            }).catch(() => { });
            return null;
        } catch (error) {
            const msg = `Couldn't kill the server. Perhaps What Is Dead May Never Die.`;
            console.error(msg);
            console.verbose.dir(error);
            this.proc = null;
            return msg;
        } finally {
            //Make sure the flag is reset
            this.isAwaitingShutdownNoticeDelay = false;
        }
    }


    //MARK: COMMANDS
    /**
     * Resets the convars in the server.
     * Useful for when we change gmAdmin settings and want it to reflect on the server.
     * This will also fire the `txAdmin:event:configChanged`
     */
    public async updateMutableConvars() {
        console.log('Sending the new settings to the game server.');
        try {
            await setupCustomLocaleFile();
            const vars = getGameFeatureVars();
            this.sendEvent('configChanged', vars);
            return vars;
        } catch (error) {
            console.verbose.error('Error sending settings to the game server');
            console.verbose.dir(error);
            return null;
        }
    }


    /**
     * Fires a gmAdmin event inside the server (stdin > console command > lua handler).  
     * @returns true if the command was sent successfully, false otherwise.
     */
    private eventChain: Promise<void> = Promise.resolve();
    public sendEvent(eventType: string, data = {}) {
        if (typeof eventType !== 'string' || !eventType) throw new Error('invalid eventType');
        try {
            const line = txCore.gameAdapters.current.formatEvent(eventType, data);
            if (line instanceof Promise) {
                //the event body is written on a node first (in order, so events arrive as they were fired)
                if (!this.proc?.isAlive) return false;
                this.eventChain = this.eventChain
                    .then(() => line)
                    .then((l) => { if (l) this.sendRawCommand(l, SYM_SYSTEM_AUTHOR); })
                    .catch((error) => {
                        console.verbose.error(`Error firing server event ${eventType}: ${(error as Error).message}`);
                    });
                return true;
            }
            if (!line) return false;
            return this.sendRawCommand(line, SYM_SYSTEM_AUTHOR);
        } catch (error) {
            console.verbose.error(`Error writing firing server event ${eventType}`);
            console.verbose.dir(error);
            return false;
        }
    }


    /** Code that reads the game's output while it waits for an answer to a command (see runAndCapture) */
    public readonly outputListeners = new Set<(chunk: string) => void>();

    /**
     * Sends a console command and waits for a line of its answer matching the pattern (eg. Minecraft's `list`).
     * null: the server isn't running or nothing matched in time.
     */
    public async runAndCapture(command: string, pattern: RegExp, timeoutMs = 3000) {
        if (!this.proc?.isAlive) return null;
        return new Promise<RegExpExecArray | null>((resolve) => {
            let buffer = '';
            const done = (m: RegExpExecArray | null) => {
                clearTimeout(timer);
                this.outputListeners.delete(listener);
                resolve(m);
            };
            const listener = (chunk: string) => {
                buffer = (buffer + chunk).slice(-20_000);
                for (const line of buffer.split(/\r?\n/)) {
                    const m = pattern.exec(line);
                    if (m) return done(m);
                }
            };
            const timer = setTimeout(() => done(null), timeoutMs);
            this.outputListeners.add(listener);
            this.sendRawCommand(command, SYM_SYSTEM_AUTHOR);
        });
    }


    /**
     * Sends a console command and returns what the game printed in the next moment (its answer), without the
     * timestamps games put in front: shown to whoever changed a list through a command
     */
    public async runAndCollect(command: string, ms = 1200) {
        if (!this.proc?.isAlive) return null;
        let out = '';
        const listener = (chunk: string) => { out += chunk; };
        this.outputListeners.add(listener);
        this.sendRawCommand(command, 'gmAdmin');
        await new Promise((r) => setTimeout(r, ms));
        this.outputListeners.delete(listener);
        return out.split(/\r?\n/)
            .map((l) => l.replace(/^\[[^\]]*\]\s*(\[[^\]]*\]:?\s*)?/, '').trim())
            .filter((l) => l && l !== command && !/^\s*at\s/.test(l));
    }


    /**
     * Formats and sends commands to fxserver's stdin.
     */
    public sendCommand(
        cmdName: string,
        cmdArgs: (string | number | object)[],
        author: string | typeof SYM_SYSTEM_AUTHOR
    ) {
        if (!this.proc?.isAlive) return false;
        if (typeof cmdName !== 'string' || !cmdName.length) throw new Error('cmdName is empty');
        if (!Array.isArray(cmdArgs)) throw new Error('cmdArgs is not an array');
        //NOTE: technically fxserver accepts anything but space and ; in the command name
        if (!/^\w+$/.test(cmdName)) {
            throw new Error('invalid cmdName string');
        }

        // Send the command to the server
        const rawInput = txCore.gameAdapters.current.formatCommand(cmdName, cmdArgs);
        return this.sendRawCommand(rawInput, author);
    }


    /**
     * Writes to fxchild's stdin.
     * NOTE: do not send commands with \n at the end, this function will add it.
     */
    public sendRawCommand(command: string, author: string | typeof SYM_SYSTEM_AUTHOR) {
        if (!this.proc?.isAlive) return false;
        if (typeof command !== 'string') throw new Error('Expected command as String!');
        if (author !== SYM_SYSTEM_AUTHOR && (typeof author !== 'string' || !author.length)) {
            throw new Error('Expected non-empty author as String or Symbol!');
        }
        try {
            const success = this.proc.stdin?.write(command + '\n');
            if (author === SYM_SYSTEM_AUTHOR) {
                txCore.logger.fxserver.logSystemCommand(command);
            } else {
                txCore.logger.fxserver.logAdminCommand(author, command);
            }
            return success;
        } catch (error) {
            console.error('Error writing to fxChild\'s stdin.');
            console.verbose.dir(error);
            return false;
        }
    }


    //MARK: GETTERS
    /**
     * The ChildProcessStateInfo of the current FXServer, or null
     */
    public get child() {
        return this.proc?.stateInfo;
    }


    /**
     * If the server is _supposed to_ not be running.  
     * It takes into consideration the RestartSpawnDelay.  
     * - TRUE: server never started, or failed during a start/restart.
     * - FALSE: server started, but might have been killed or crashed.
     */
    public get isIdle() {
        return !this.proc && !this.isAwaitingRestartSpawnDelay;
    }


    /**
     * True if both the serverDataPath and cfgPath are configured
     */
    public get isConfigured() {
        return typeof txConfig.server.dataPath === 'string'
            && txConfig.server.dataPath.length > 0
            && typeof txConfig.server.cfgPath === 'string'
            && txConfig.server.cfgPath.length > 0;
    }


    /**
     * The resolved paths of the server
     * FIXME: check where those paths are needed and only calculate what is relevant
     */
    public get serverPaths() {
        if (!this.isConfigured) return;
        return {
            dataPath: path.normalize(txConfig.server.dataPath!), //to maintain consistency
            cfgPath: resolveCFGFilePath(txConfig.server.cfgPath, txConfig.server.dataPath!),
        }
        // return {
        //     data: {
        //         absolute: 'xxx',
        //     },
        //     //TODO: cut paste logic from resolveCFGFilePath
        //     resources: {
        //         //???
        //     },
        //     cfg: {
        //         fileName: 'xxx',
        //         relativePath: 'xxx',
        //         absolutePath: 'xxx',
        //     }
        // };
    }


    /**
     * The duration in ms that FxRunner should wait between killing the server and starting it again.  
     * This delay is present to avoid weird issues with the OS not releasing the endpoint in time.  
     * NOTE: reminder that the config might be 0ms
     */
    public get restartSpawnDelay() {
        let ms = txConfig.server.restartSpawnDelayMs;
        let isBackoff = false;
        if (this.restartSpawnBackoffDelay >= ms) {
            ms = this.restartSpawnBackoffDelay;
            isBackoff = true;
        }

        return {
            ms,
            isBackoff,
            // isDefault: ms === ConfigStore.SchemaDefaults.server.restartSpawnDelayMs
        }
    }
};
