import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { one } from './db';
import { SESSION_COOKIE, sha256 } from './auth';
import { UserError, checkCanStart, getNode, getServer, type UserRow } from './servers';
import { makeWebsocketToken, type NodeRow, type ServerRow } from './wings';
import { logActivity } from './activity';
import { hubUrlForNode } from './localNode';
import { consoleHistory, hubConsole } from './installWatch';

/**
 * The server console in the browser: browser <-> hub <-> Wings.
 * The hub logs in to Wings for the user, so only the hub needs to be reachable,
 * and it checks the account's pool before letting a "start" through.
 */
const PERMISSIONS = [
    'websocket.connect', 'control.console', 'control.start', 'control.stop', 'control.restart',
    'admin.websocket.errors', 'admin.websocket.install',
];

const userFromCookie = (req: http.IncomingMessage) => {
    const cookies = Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => {
        const i = c.indexOf('=');
        return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
    }));
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const sess = one<any>('SELECT * FROM sessions WHERE token_hash = ?', sha256(token));
    if (!sess || sess.expires_at < Date.now()) return null;
    return one<UserRow>('SELECT * FROM users WHERE id = ?', sess.user_id) ?? null;
};

const wingsWsUrl = (node: NodeRow, uuid: string) => `${node.scheme === 'https' ? 'wss' : 'ws'}://${node.fqdn}:${node.daemon_port}/api/servers/${uuid}/ws`;

export const attachConsoleProxy = (server: http.Server, publicUrl: () => string) => {
    const wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
        const m = (req.url ?? '').match(/^\/api\/client\/servers\/(\d+)\/ws(\?.*)?$/);
        if (!m) return socket.destroy();
        //Only pages of the hub itself may open the console (no cross-site websockets)
        const origin = req.headers.origin;
        const host = req.headers.host;
        if (!origin || !host || new URL(origin).host !== host) return socket.destroy();
        const user = userFromCookie(req);
        const srv = getServer(Number(m[1]));
        if (!user || !srv || (srv.owner_id !== user.id && !user.is_admin)) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            return socket.destroy();
        }
        wss.handleUpgrade(req, socket, head, (client) => bridge(client, srv, user, publicUrl, req.socket.remoteAddress));
    });
};

const bridge = (client: WebSocket, srv: ServerRow, user: UserRow, publicUrl: () => string, ip?: string) => {
    const node = getNode(srv.node_id)!;
    const sendClient = (event: string, args: unknown[] = []) => {
        if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ event, args }));
    };
    let upstream: WebSocket;
    try {
        upstream = new WebSocket(wingsWsUrl(node, srv.uuid), { headers: { Origin: hubUrlForNode(node) } });
    } catch (error) {
        sendClient('hub error', [`Can't reach the node: ${(error as Error).message}`]);
        return client.close();
    }
    const authUpstream = async () => {
        const token = await makeWebsocketToken(node, srv.uuid, user.uuid, PERMISSIONS);
        upstream.send(JSON.stringify({ event: 'auth', args: [token] }));
    };
    upstream.on('open', () => void authUpstream());
    upstream.on('message', (data) => {
        let msg: any;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        //renew the token by ourselves; the browser never sees Wings tokens
        if (msg.event === 'token expiring' || msg.event === 'token expired') return void authUpstream();
        if (client.readyState === WebSocket.OPEN) client.send(data.toString());
    });
    upstream.on('error', (error) => sendClient('hub error', [`Lost the connection to the node: ${error.message}`]));
    upstream.on('close', () => client.close());

    //lines from the hub itself (like a failed install it noticed)
    const onHubLine = (serverId: number, line: { event: string, text: string }) => {
        if (serverId === srv.id) sendClient(line.event, [line.text]);
    };
    const onHubStatus = (serverId: number) => {
        if (serverId === srv.id) sendClient('hub status', [getServer(srv.id)?.status ?? '']);
    };
    hubConsole.on('line', onHubLine);
    hubConsole.on('status', onHubStatus);
    client.on('close', () => {
        hubConsole.off('line', onHubLine);
        hubConsole.off('status', onHubStatus);
    });

    client.on('message', (data) => {
        let msg: any;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        if (!msg || typeof msg.event !== 'string') return;
        const current = getServer(srv.id);
        if (!current) return client.close();
        if (msg.event === 'set state') {
            const action = String(msg.args?.[0] ?? '');
            if (!['start', 'stop', 'restart', 'kill'].includes(action)) return;
            if (current.status === 'suspended') return sendClient('hub error', ['This server is suspended.']);
            if (current.status === 'installing') return sendClient('hub error', ['The server is still being installed.']);
            if (action === 'start' || (action === 'restart' && current.state === 'offline')) {
                try {
                    checkCanStart(current);
                } catch (error) {
                    if (error instanceof UserError) return sendClient('hub error', [error.message]);
                    throw error;
                }
            }
            logActivity({ userId: user.id, serverId: srv.id, event: `server:power.${action}`, ip });
        } else if (msg.event === 'send command') {
            if (current.status === 'suspended') return;
        } else if (msg.event === 'send logs') {
            //the console's history: kept install output, a stopped server's last output, or Wings' replay when running
            void consoleHistory(current).then(({ lines, live }) => {
                sendClient('history', [lines]);
                if (live && upstream.readyState === WebSocket.OPEN) upstream.send(JSON.stringify({ event: 'send logs', args: [] }));
            });
            return;
        } else if (msg.event !== 'send stats') {
            return; //auth and anything else stays between the hub and Wings
        }
        if (upstream.readyState === WebSocket.OPEN) upstream.send(JSON.stringify({ event: msg.event, args: msg.args ?? [] }));
    });
    client.on('close', () => upstream.close());
};
