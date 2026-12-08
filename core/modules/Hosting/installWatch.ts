import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { all, run } from './db';
import { hostingConfig } from './config';
import { getNode, getServer, serverPublic } from './servers';
import { makeWebsocketToken, nodeBaseUrl, wingsRequest, type ServerRow } from './wings';
import { gmAdminUrlForNode } from './localNode';
import { logActivity } from './activity';
import { emitEvent } from './webhooks';
import { serverContext } from '@lib/serverContext';
import ConsoleLineEnum from '@modules/Logger/FXServerLogger/ConsoleLineEnum';

/**
 * Watches installs on the nodes, also when nobody has the server's page open:
 * - keeps the install output, so the console still shows it after leaving the page or reloading
 * - notices when Wings can't even start the install (it then only writes the error to its own log
 *   and never tells gmAdmin), and marks the install as failed with an explanation
 */
export const panelConsole = new EventEmitter();
panelConsole.setMaxListeners(0);

/** The gmAdmin server a hosted server is */
const gmInstanceOf = (serverId: number) => {
    const row = getServer(serverId);
    return row?.gm_server_id ? serverContext.get(row.gm_server_id) : undefined;
};
/** Shows a line in the server's own Live Console (and its log) in gmAdmin */
export const toConsole = (serverId: number, line: string, kind: 'out' | 'info' = 'out') => {
    const inst = gmInstanceOf(serverId);
    if (!inst || inst.state !== 'running') return;
    try {
        serverContext.run(inst, () => {
            if (kind === 'info') txCore.logger.fxserver.logInformational(line);
            else txCore.logger.fxserver.writeFxsOutput(ConsoleLineEnum.StdOut, line.endsWith('\n') ? line : line + '\n');
        });
    } catch { }
};
/** Tells the panel of that server that its state changed */
const refreshStatus = (serverId: number) => {
    const inst = gmInstanceOf(serverId);
    if (inst?.state === 'running') serverContext.run(inst, () => txCore.webServer.webSocket.pushRefresh('status'));
};
/** SteamCMD says it failed, even when the egg's script carries on and ends normally */
const STEAMCMD_FAILED = /ERROR! Failed to install app '(\d+)' \(([^)]*)\)/;
/** SteamCMD's line when it did install the app (after a failed try that gmAdmin's retry ran again) */
const STEAMCMD_OK = /Success! App '(\d+)' (fully installed|already up to date)/;

const MAX_LINES = 2000;
/** After Wings says it finished pulling the image, the install script starts within seconds */
const AFTER_PULL_MS = 60_000;
/** Before the script starts, Wings is pulling images and prints progress all the time */
const SILENCE_MS = 3 * 60_000;

const logDir = () => path.join(hostingConfig.dataDir, 'install-logs');
const logFile = (serverId: number) => path.join(logDir(), `${serverId}.log`);

/** The kept install output of a server (oldest first) */
export const readInstallLog = (serverId: number): string[] => {
    try {
        return fs.readFileSync(logFile(serverId), 'utf8').split('\n').filter((l) => l.length);
    } catch {
        return [];
    }
};

const pending = new Map<number, string[]>();
const flush = (serverId: number) => {
    const add = pending.get(serverId);
    pending.delete(serverId);
    if (!add?.length) return;
    try {
        fs.mkdirSync(logDir(), { recursive: true });
        const lines = [...readInstallLog(serverId), ...add].slice(-MAX_LINES);
        fs.writeFileSync(logFile(serverId), lines.join('\n') + '\n');
    } catch (error) {
        console.error(`[install] could not keep the install log of server ${serverId}: ${(error as Error).message}`);
    }
};
const keep = (serverId: number, line: string) => {
    if (!pending.has(serverId)) {
        pending.set(serverId, []);
        setTimeout(() => flush(serverId), 500);
    }
    pending.get(serverId)!.push(line.replace(/\r?\n$/, ''));
};
//docker pull progress: shown live, but not worth keeping
const isPullProgress = (line: string) => /^[0-9a-f]{12} (Downloading|Extracting|Waiting|Verifying Checksum|Pulling fs layer)/.test(line);

/** A line from gmAdmin itself, shown in open consoles and kept with the install output */
const hubLine = (serverId: number, text: string, error = false) => {
    keep(serverId, `\x1b[${error ? 31 : 36}m[gmAdmin] ${text}\x1b[0m`);
    toConsole(serverId, `${error ? 'Install failed: ' : ''}${text}`, 'info');
    panelConsole.emit('line', serverId, { event: error ? 'gmadmin error' : 'gmadmin message', text });
};

export const clearInstallLog = (serverId: number) => {
    pending.delete(serverId);
    try { fs.rmSync(logFile(serverId), { force: true }); } catch { }
};

const failInstall = (server: ServerRow, reason: string, overrideSuccess = false) => {
    const now = getServer(server.id);
    //overrideSuccess: Wings reported success, but the output shows it didn't work
    if (!now || !(now.status === 'installing' || (overrideSuccess && now.status === null))) return;
    run(`UPDATE servers SET status = 'install_failed' WHERE id = ?`, server.id);
    hubLine(server.id, reason, true);
    panelConsole.emit('status', server.id);
    refreshStatus(server.id);
    logActivity({ serverId: server.id, event: 'server:install_failed' });
    emitEvent('server.install_failed', serverPublic(server.id));
};

const CREATE_FAILED = 'The node could not create this server\'s container, so the install never started. '
    + 'Wings only writes the reason into its own log (on the node: /var/log/pelican/wings.log). '
    + 'A common cause: Wings\' folders (/var/lib/pelican, /tmp/pelican, /etc/pelican) are not at the same place '
    + 'on the machine as inside Wings, for example when an app manager moved them to another folder. '
    + 'Wings asks Docker for the game server\'s folders by those paths, so they must be the real ones.';

const watching = new Set<number>();

/**
 * Follows one server's install on its node until it finishes
 */
/** Starts the gmAdmin server once its install finished */
const startAfterInstall = (serverId: number) => {
    const inst = gmInstanceOf(serverId);
    if (!inst || inst.state !== 'running') return;
    serverContext.run(inst, () => {
        txCore.fxRunner.spawnServer(true).catch(() => { });
    });
};

export const watchInstall = (serverId: number, opts: { fresh?: boolean, startAfter?: boolean } = {}) => {
    if (watching.has(serverId)) return;
    const server = getServer(serverId);
    if (!server || server.status !== 'installing') return;
    const node = getNode(server.node_id);
    if (!node) return;
    watching.add(serverId);
    if (opts.fresh) clearInstallLog(serverId);

    let ws: WebSocket | null = null;
    let started = false;
    let done = false;
    /** The first line that says the install didn't work, even if the script ends normally */
    let installError: string | null = null;
    /** Lines of the install script itself seen live (a very fast install can finish before the connection is up) */
    let scriptLines = 0;
    let pullTimer: ReturnType<typeof setTimeout> | undefined;
    let silenceTimer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
        done = true;
        clearTimeout(pullTimer);
        clearTimeout(silenceTimer);
        clearTimeout(retry);
        watching.delete(serverId);
        try { ws?.close(); } catch { }
        flush(serverId);
    };
    const armSilence = () => {
        clearTimeout(silenceTimer);
        if (started) return;
        silenceTimer = setTimeout(() => {
            failInstall(server, `Nothing happened on the node for ${SILENCE_MS / 60_000} minutes before the install started. ${CREATE_FAILED}`);
            stop();
        }, SILENCE_MS);
    };

    const connect = async () => {
        if (done) return;
        const current = getServer(serverId);
        if (!current || current.status !== 'installing') return stop();
        try {
            const token = await makeWebsocketToken(node, server.uuid, 'gmadmin', ['websocket.connect', 'admin.websocket.errors', 'admin.websocket.install']);
            ws = new WebSocket(`${nodeBaseUrl(node).replace(/^http/, 'ws')}/api/servers/${server.uuid}/ws`, {
                headers: { Origin: gmAdminUrlForNode(node) },
            });
            ws.on('open', () => ws!.send(JSON.stringify({ event: 'auth', args: [token] })));
            ws.on('message', async (data) => {
                let msg: any;
                try { msg = JSON.parse(data.toString()); } catch { return; }
                const arg = String(msg.args?.[0] ?? '');
                switch (msg.event) {
                    case 'token expiring':
                    case 'token expired': {
                        const t = await makeWebsocketToken(node, server.uuid, 'gmadmin', ['websocket.connect', 'admin.websocket.errors', 'admin.websocket.install']);
                        ws?.send(JSON.stringify({ event: 'auth', args: [t] }));
                        break;
                    }
                    case 'install output':
                    case 'console output':
                    case 'daemon message':
                        armSilence();
                        if (msg.event === 'daemon message') {
                            keep(serverId, `\x1b[33m[node]\x1b[0m ${arg}`);
                            toConsole(serverId, `[node] ${arg}`);
                        } else if (!isPullProgress(arg)) {
                            keep(serverId, arg);
                            toConsole(serverId, arg);
                            if (started) scriptLines++;
                        }
                        const steamFail = STEAMCMD_FAILED.exec(arg);
                        if (steamFail && !installError) installError = arg.trim();
                        //a later try worked
                        if (STEAMCMD_OK.test(arg)) installError = null;
                        //Wings says this (as "[<app> Daemon]: Finished pulling Docker container image") right before it makes the container
                        if (/finished pulling/i.test(arg) && !started) {
                            clearTimeout(pullTimer);
                            pullTimer = setTimeout(() => {
                                failInstall(server, CREATE_FAILED);
                                stop();
                            }, AFTER_PULL_MS);
                        }
                        break;
                    case 'daemon error':
                        keep(serverId, `\x1b[31m[node] ${arg}\x1b[0m`);
                        break;
                    case 'install started':
                        started = true;
                        clearTimeout(pullTimer);
                        clearTimeout(silenceTimer);
                        keep(serverId, '\x1b[36m[gmAdmin] Installing...\x1b[0m');
                        break;
                    case 'install completed':
                    {
                        //Wings also reports the result to /api/remote/servers/:uuid/install; that can arrive a moment
                        //after this event, so wait for it before deciding
                        let s = getServer(serverId);
                        for (let i = 0; i < 40 && s?.status === 'installing'; i++) {
                            await new Promise((r) => setTimeout(r, 250));
                            s = getServer(serverId);
                        }
                        //missed the script's output: show the install log Wings kept
                        if (!scriptLines) {
                            try {
                                const r = await wingsRequest<{ data: string }>(node, 'GET', `/api/servers/${server.uuid}/install-logs`, undefined, 5000);
                                for (const line of String(r?.data ?? '').split(/\r?\n/)) {
                                    if (!line.trim()) continue;
                                    keep(serverId, line);
                                    toConsole(serverId, line);
                                    if (!installError && STEAMCMD_FAILED.test(line)) installError = line.trim();
                                    if (STEAMCMD_OK.test(line)) installError = null;
                                }
                            } catch { }
                        }
                        if (s?.status !== 'install_failed' && installError) {
                            //the script carried on after SteamCMD failed, so Wings thinks it worked
                            failInstall(server, `SteamCMD failed, so the game files are missing: ${installError}`, true);
                        } else if (s?.status === 'install_failed') {
                            hubLine(serverId, 'The install failed. The output above shows why.', true);
                        } else {
                            hubLine(serverId, 'Install finished.');
                            refreshStatus(serverId);
                            if (opts.startAfter) startAfterInstall(serverId);
                        }
                        stop();
                        break;
                    }
                }
            });
            ws.on('close', () => {
                if (!done) retry = setTimeout(() => void connect(), 5000);
            });
            ws.on('error', () => { });
        } catch {
            retry = setTimeout(() => void connect(), 5000);
        }
    };
    armSilence();
    void connect();
};

/** After a restart of gmAdmin: keep following installs that were running */
export const resumeInstallWatches = () => {
    for (const s of all<{ id: number }>(`SELECT id FROM servers WHERE status = 'installing'`)) watchInstall(s.id);
};

/**
 * What the console shows when it opens: the kept install output, or the server's last output
 */
export const consoleHistory = async (server: ServerRow): Promise<{ lines: string[], live: boolean }> => {
    if (server.status === 'installing') return { lines: readInstallLog(server.id), live: false };
    const node = getNode(server.node_id);
    if (server.status === 'install_failed') {
        let lines = readInstallLog(server.id);
        if (!lines.length && node) {
            try {
                const r = await wingsRequest<{ data: string }>(node, 'GET', `/api/servers/${server.uuid}/install-logs`, undefined, 5000);
                lines = String(r?.data ?? '').split('\n');
            } catch { }
        }
        return { lines, live: false };
    }
    if (['starting', 'running', 'stopping'].includes(server.state)) return { lines: [], live: true };
    //stopped: Wings only replays a running server's output, so ask for the last lines it logged
    let lines: string[] = [];
    if (node) {
        try {
            const r = await wingsRequest<{ data: string[] }>(node, 'GET', `/api/servers/${server.uuid}/logs?size=100`, undefined, 5000);
            lines = Array.isArray(r?.data) ? r.data : [];
        } catch { }
    }
    if (!lines.filter((l) => l.trim()).length) {
        //never started since the install: show the install
        const install = readInstallLog(server.id);
        if (install.length) return { lines: install, live: false };
        return { lines: [], live: false };
    }
    return { lines: [...lines, '\x1b[90m[gmAdmin] The server is stopped. Above is the end of its last run.\x1b[0m'], live: false };
};
