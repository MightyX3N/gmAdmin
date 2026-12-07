import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { all, run } from './db';
import { hubConfig } from './config';
import { getNode, getServer, serverPublic } from './servers';
import { makeWebsocketToken, nodeBaseUrl, wingsRequest, type ServerRow } from './wings';
import { hubUrlForNode } from './localNode';
import { logActivity } from './activity';
import { emitEvent } from './webhooks';

/**
 * Watches installs on the nodes, also when nobody has the server's page open:
 * - keeps the install output, so the console still shows it after leaving the page or reloading
 * - notices when Wings can't even start the install (it then only writes the error to its own log
 *   and never tells the hub), and marks the install as failed with an explanation
 */
export const hubConsole = new EventEmitter();
hubConsole.setMaxListeners(0);

const MAX_LINES = 2000;
/** After Wings says it finished pulling the image, the install script starts within seconds */
const AFTER_PULL_MS = 60_000;
/** Before the script starts, Wings is pulling images and prints progress all the time */
const SILENCE_MS = 3 * 60_000;

const logDir = () => path.join(hubConfig.dataDir, 'install-logs');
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

/** A line from the hub itself, shown in open consoles and kept with the install output */
const hubLine = (serverId: number, text: string, error = false) => {
    keep(serverId, `\x1b[${error ? 31 : 36}m[hub] ${text}\x1b[0m`);
    hubConsole.emit('line', serverId, { event: error ? 'hub error' : 'hub message', text });
};

export const clearInstallLog = (serverId: number) => {
    pending.delete(serverId);
    try { fs.rmSync(logFile(serverId), { force: true }); } catch { }
};

const failInstall = (server: ServerRow, reason: string) => {
    const now = getServer(server.id);
    if (!now || now.status !== 'installing') return;
    run(`UPDATE servers SET status = 'install_failed' WHERE id = ?`, server.id);
    hubLine(server.id, reason, true);
    hubConsole.emit('status', server.id);
    logActivity({ serverId: server.id, event: 'server:install_failed' });
    emitEvent('server.install_failed', serverPublic(server.id));
};

const CREATE_FAILED = 'The node could not create this server\'s container, so the install never started. '
    + 'Wings only writes the reason into its own log (on the node: docker compose logs wings). '
    + 'A common cause: Wings\' folders (/var/lib/pelican, /tmp/pelican, /etc/pelican) are not at the same place '
    + 'on the machine as inside Wings, for example when an app manager moved them to another folder. '
    + 'Wings asks Docker for the game server\'s folders by those paths, so they must be the real ones.';

const watching = new Set<number>();

/**
 * Follows one server's install on its node until it finishes
 */
export const watchInstall = (serverId: number, opts: { fresh?: boolean } = {}) => {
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
            const token = await makeWebsocketToken(node, server.uuid, 'gmadmin-hub', ['websocket.connect', 'admin.websocket.errors', 'admin.websocket.install']);
            ws = new WebSocket(`${nodeBaseUrl(node).replace(/^http/, 'ws')}/api/servers/${server.uuid}/ws`, {
                headers: { Origin: hubUrlForNode(node) },
            });
            ws.on('open', () => ws!.send(JSON.stringify({ event: 'auth', args: [token] })));
            ws.on('message', async (data) => {
                let msg: any;
                try { msg = JSON.parse(data.toString()); } catch { return; }
                const arg = String(msg.args?.[0] ?? '');
                switch (msg.event) {
                    case 'token expiring':
                    case 'token expired': {
                        const t = await makeWebsocketToken(node, server.uuid, 'gmadmin-hub', ['websocket.connect', 'admin.websocket.errors', 'admin.websocket.install']);
                        ws?.send(JSON.stringify({ event: 'auth', args: [t] }));
                        break;
                    }
                    case 'install output':
                    case 'console output':
                    case 'daemon message':
                        armSilence();
                        if (msg.event === 'daemon message') keep(serverId, `\x1b[33m[node]\x1b[0m ${arg}`);
                        else if (!isPullProgress(arg)) keep(serverId, arg);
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
                        keep(serverId, '\x1b[36m[hub] Installing...\x1b[0m');
                        break;
                    case 'install completed':
                    {
                        //Wings reports the result (to /api/remote/servers/:uuid/install) before it sends this
                        const s = getServer(serverId);
                        keep(serverId, s?.status === 'install_failed'
                            ? '\x1b[31m[hub] The install failed. The output above shows why.\x1b[0m'
                            : '\x1b[32m[hub] Install finished.\x1b[0m');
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

/** After a restart of the hub: keep following installs that were running */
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
    return { lines: [...lines, '\x1b[90m[hub] The server is stopped. Above is the end of its last run.\x1b[0m'], live: false };
};
