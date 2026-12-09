import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { WebSocket } from 'ws';
import consoleFactory from '@lib/console';
import { makeWebsocketToken, nodeBaseUrl, wingsRequest, type NodeRow, type ServerRow } from './wings';
import { gmAdminUrlForNode } from './localNode';
const console = consoleFactory('WingsProcess');

const PERMISSIONS = [
    'websocket.connect', 'control.console', 'control.start', 'control.stop', 'control.restart',
    'admin.websocket.errors', 'admin.websocket.install',
];
//above any real pid (Linux pid_max is at most 4194304), and ProcessManager never signals these
let nextPid = 9_000_000;

/**
 * A game server that runs on a node, made to look like a local child process for gmAdmin's runner:
 * - stdout: the server's console (from Wings' live connection)
 * - stdin: each line becomes a console command
 * - kill(): stops it through Wings ('SIGKILL' kills it)
 * - 'exit' and 'close' when Wings reports it offline
 * When gmAdmin itself stops, detach() leaves the server running; gmAdmin attaches again when it comes back.
 */
export class WingsProcess extends EventEmitter {
    public readonly remote = true;
    public readonly pid = nextPid++;
    public readonly stdout = new PassThrough();
    public readonly stderr = new PassThrough();
    public readonly stdin: Writable;
    public readonly stdio: [Writable, PassThrough, PassThrough];

    private ws: WebSocket | null = null;
    private state = 'offline';
    private wasRunning = false;
    private ended = false;
    private detached = false;
    private inputBuffer = '';
    private pending: string[] = [];
    private authed = false;
    private reconnectTimer: NodeJS.Timeout | undefined;

    /** Called when the node couldn't start it because something else uses one of its ports */
    public onPortConflict?: (message: string) => void;
    private portConflictSeen = false;
    private checkPortConflict(text: string) {
        if (this.portConflictSeen || !/port is already allocated|address already in use|bind for .* failed/i.test(text)) return;
        this.portConflictSeen = true;
        this.onPortConflict?.(text);
    }

    /** true when gmAdmin attached to a server that was already running on the node */
    public get attachedToRunning() {
        return !this.startIt;
    }

    private constructor(private readonly node: NodeRow, private readonly server: ServerRow, private readonly startIt: boolean) {
        super();
        this.stdin = new Writable({
            write: (chunk, _enc, cb) => {
                this.inputBuffer += chunk.toString();
                const lines = this.inputBuffer.split(/\r?\n/);
                this.inputBuffer = lines.pop() ?? '';
                for (const line of lines) if (line.trim()) this.send('send command', [line]);
                cb();
            },
        });
        this.stdio = [this.stdin, this.stdout, this.stderr];
        this.stdout.setEncoding('utf8');
        this.stderr.setEncoding('utf8');
    }

    /**
     * Gets Wings to (re)read the server's settings, then starts it, or attaches if it already runs
     */
    public static async start(node: NodeRow, server: ServerRow) {
        await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/sync`, {});
        const current = await wingsRequest<{ state: string }>(node, 'GET', `/api/servers/${server.uuid}`);
        const alreadyRunning = ['starting', 'running'].includes(current?.state);
        const proc = new WingsProcess(node, server, !alreadyRunning);
        if (alreadyRunning) {
            proc.state = current.state;
            proc.wasRunning = true;
        }
        await proc.connect();
        return proc;
    }

    private send(event: string, args: unknown[] = []) {
        const msg = JSON.stringify({ event, args });
        if (this.ws?.readyState === WebSocket.OPEN && this.authed) this.ws.send(msg);
        else this.pending.push(msg);
    }

    private async connect() {
        const token = await makeWebsocketToken(this.node, this.server.uuid, 'gmadmin', PERMISSIONS);
        const ws = new WebSocket(`${nodeBaseUrl(this.node).replace(/^http/, 'ws')}/api/servers/${this.server.uuid}/ws`, {
            headers: { Origin: gmAdminUrlForNode(this.node) },
        });
        this.ws = ws;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('The node did not answer in time.')), 15_000);
            ws.once('open', () => ws.send(JSON.stringify({ event: 'auth', args: [token] })));
            ws.on('message', async (data) => {
                let msg: any;
                try { msg = JSON.parse(data.toString()); } catch { return; }
                const arg = msg.args?.[0];
                switch (msg.event) {
                    case 'auth success': {
                        clearTimeout(timer);
                        this.authed = true;
                        for (const m of this.pending.splice(0)) ws.send(m);
                        if (this.startIt && !this.wasRunning && !this.ended) {
                            ws.send(JSON.stringify({ event: 'set state', args: ['start'] }));
                        }
                        resolve();
                        break;
                    }
                    case 'token expiring':
                    case 'token expired': {
                        const t = await makeWebsocketToken(this.node, this.server.uuid, 'gmadmin', PERMISSIONS);
                        ws.send(JSON.stringify({ event: 'auth', args: [t] }));
                        break;
                    }
                    case 'console output':
                        this.stdout.write(String(arg ?? '') + '\n');
                        break;
                    case 'daemon message':
                        this.stdout.write(`[node] ${String(arg ?? '')}\n`);
                        this.checkPortConflict(String(arg ?? ''));
                        break;
                    case 'daemon error': {
                        const text = String(arg ?? '');
                        //right after a stop, Wings may still be finishing it: the start is sent again once it did
                        if (this.startIt && !this.wasRunning && !this.ended && /another power action is currently being processed/i.test(text)
                            && this.startRetries < 20) {
                            this.startRetries++;
                            setTimeout(() => {
                                if (!this.wasRunning && !this.ended) this.send('set state', ['start']);
                            }, 1000);
                            break;
                        }
                        this.stderr.write(`[node] ${text}\n`);
                        this.checkPortConflict(text);
                        break;
                    }
                    case 'status':
                        this.onStatus(String(arg));
                        break;
                }
            });
            ws.on('error', (error) => {
                if (!this.authed) {
                    clearTimeout(timer);
                    reject(error);
                }
            });
            ws.on('close', () => {
                this.authed = false;
                if (this.ended || this.detached) return;
                //lost the connection to the node: the server keeps running there, so connect again
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = setTimeout(() => {
                    this.connect().catch((error) => console.warn(`Reconnecting to ${this.server.name}: ${error.message}`));
                }, 3000);
            });
        });
    }

    private startRetries = 0;

    private onStatus(state: string) {
        this.state = state;
        if (state === 'starting' || state === 'running') this.wasRunning = true;
        if (state === 'offline' && this.wasRunning && !this.ended) this.finish();
    }

    private finish(code: number | null = 0, signal: string | null = null) {
        if (this.ended) return;
        this.ended = true;
        clearTimeout(this.reconnectTimer);
        this.emit('exit', code, signal);
        setImmediate(() => {
            this.stdout.end();
            this.stderr.end();
            try { this.ws?.close(); } catch { }
            this.emit('close', code, signal);
        });
    }

    /** Stops the server through Wings: SIGKILL kills it, anything else is a normal stop */
    public kill(signal: NodeJS.Signals | number = 'SIGTERM') {
        if (this.ended) return false;
        this.send('set state', [signal === 'SIGKILL' ? 'kill' : 'stop']);
        //if it was never started (or Wings already had it stopped), there's no 'offline' to wait for
        if (!this.wasRunning) setTimeout(() => this.finish(null, String(signal)), 2000);
        return true;
    }

    /** gmAdmin is stopping: leave the server running on the node */
    public detach() {
        this.detached = true;
        clearTimeout(this.reconnectTimer);
        try { this.ws?.close(); } catch { }
    }

    public get isRunningOnNode() {
        return ['starting', 'running', 'stopping'].includes(this.state);
    }
}
