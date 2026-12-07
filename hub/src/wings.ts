import crypto from 'node:crypto';
import { SignJWT } from 'jose';
import { all, one } from './db';
import type { GameRow, GameVariable } from './games';

/**
 * Everything that talks to Wings (the agent on each node), and the server data Wings asks for.
 */
export type NodeRow = {
    id: number;
    uuid: string;
    name: string;
    fqdn: string;
    scheme: string;
    daemon_port: number;
    sftp_port: number;
    public_ip: string;
    token_id: string;
    token: string;
    memory: number;
    disk: number;
    cpu: number;
    accepts_new: number;
    local?: number;
};
export type ServerRow = {
    id: number;
    uuid: string;
    name: string;
    owner_id: number;
    node_id: number;
    game_id: number;
    memory: number;
    disk: number;
    cpu: number;
    image: string;
    startup: string;
    environment: string;
    status: string | null;
    state: string;
    panel_port: number | null;
    panel_secret: string | null;
    external_id: string | null;
    created_at: number;
};

/** A hub username as a gmAdmin admin name (3-20 letters, numbers, dots, dashes, underscores) */
export const panelUsername = (name: string) => {
    let out = name.replace(/[^\w.-]/g, '').replace(/^[.-]+|[.-]+$/g, '').slice(0, 20).replace(/[.-]+$/, '');
    if (out.length < 3) out = (out + 'hub').slice(0, 20);
    return out;
};

/** Where nodes keep the gmAdmin runtime that is mounted into game servers */
export const RUNTIME_SOURCE = '/var/lib/pelican/gmadmin';
export const usesPanel = (server: { panel_port: number | null, panel_secret: string | null }) => !!server.panel_port && !!server.panel_secret;
export const isGmodGame = (game: GameRow) => /-game\s+garrysmod\b/.test(game.startup);

export const nodeBaseUrl = (node: NodeRow) => `${node.scheme}://${node.fqdn}:${node.daemon_port}`;

export class WingsError extends Error {
    constructor(message: string, public status = 0) {
        super(message);
    }
}

/**
 * Calls the Wings API of a node
 */
export const wingsRequest = async <T = any>(node: NodeRow, method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> => {
    let resp: Response;
    try {
        resp = await fetch(nodeBaseUrl(node) + path, {
            method,
            headers: {
                'Authorization': `Bearer ${node.token}`,
                'Accept': 'application/json',
                'Content-Type': 'application/json',
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        throw new WingsError(`Can't reach the node "${node.name}" (${(error as Error).message}).`);
    }
    const text = await resp.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { }
    if (!resp.ok) {
        const msg = data?.error ?? data?.errors?.[0]?.detail ?? text.slice(0, 200) ?? `HTTP ${resp.status}`;
        throw new WingsError(`The node "${node.name}" answered: ${msg}`, resp.status);
    }
    return data as T;
};

/**
 * A short-lived token that lets the hub open a console websocket for one server.
 */
export const makeWebsocketToken = async (node: NodeRow, serverUuid: string, userUuid: string, permissions: string[]) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ scope: 'websocket', user_uuid: userUuid, server_uuid: serverUuid, permissions })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuedAt(now)
        .setExpirationTime(now + 10 * 60)
        .setJti(crypto.randomUUID())
        .sign(new TextEncoder().encode(node.token));
};


/**
 * MARK: Server data for Wings
 */
type ServerFull = ServerRow & { game: GameRow, allocations: { ip: string, port: number }[] };

export const loadServerFull = (where: string, ...params: any[]): ServerFull[] => {
    const servers = all<ServerRow>(`SELECT * FROM servers WHERE ${where}`, ...params);
    return servers.map((s) => ({
        ...s,
        game: one<GameRow>('SELECT * FROM games WHERE id = ?', s.game_id)!,
        allocations: all<{ ip: string, port: number }>('SELECT ip, port FROM allocations WHERE server_id = ? ORDER BY id', s.id),
    }));
};

const eggDoneLines = (game: GameRow): string[] => {
    try {
        const done = JSON.parse(game.config_startup || '{}')?.done;
        return Array.isArray(done) ? done.map(String) : (typeof done === 'string' && done ? [done] : []);
    } catch {
        return [];
    }
};

export const serverEnvironment = (server: ServerFull) => {
    const vars: GameVariable[] = JSON.parse(server.game.variables);
    const values: Record<string, string> = JSON.parse(server.environment || '{}');
    const env: Record<string, string | number> = {};
    for (const v of vars) env[v.env] = values[v.env] ?? v.default;
    env.STARTUP = usesPanel(server) ? 'exec /gmadmin/start.sh' : server.startup;
    if (usesPanel(server)) {
        env.GMADMIN_PANEL_PORT = server.panel_port!;
        env.GMADMIN_HUB_SECRET = server.panel_secret!;
        env.GMADMIN_GAME = isGmodGame(server.game) ? 'gmod' : 'egg';
        env.GMADMIN_GAME_STARTUP = server.startup;
        env.GMADMIN_GAME_STOP = server.game.config_stop || '^C';
        env.GMADMIN_GAME_DONE = JSON.stringify(eggDoneLines(server.game));
        env.GMADMIN_SERVER_NAME = server.name;
        env.GMADMIN_OWNER = panelUsername(one<{ username: string }>('SELECT username FROM users WHERE id = ?', server.owner_id)?.username ?? 'owner');
    }
    env.P_SERVER_LOCATION = 'gmadmin';
    env.P_SERVER_UUID = server.uuid;
    env.P_SERVER_ALLOCATION_LIMIT = 0;
    return env;
};

const mainAllocation = (server: ServerFull) => server.allocations.find((a) => a.port !== server.panel_port) ?? { ip: '0.0.0.0', port: 0 };

export const buildSettings = (server: ServerFull) => {
    const main = mainAllocation(server);
    const mappings: Record<string, number[]> = {};
    for (const a of server.allocations) (mappings[a.ip] ??= []).push(a.port);
    return {
        uuid: server.uuid,
        meta: { name: server.name, description: '' },
        suspended: server.status === 'suspended',
        environment: serverEnvironment(server),
        invocation: usesPanel(server) ? 'exec /gmadmin/start.sh' : server.startup,
        skip_egg_scripts: false,
        build: {
            memory_limit: server.memory,
            swap: 0,
            io_weight: 500,
            cpu_limit: server.cpu,
            threads: null,
            disk_space: server.disk,
            oom_disabled: true,
        },
        container: { image: server.image, oom_disabled: true, requires_rebuild: false },
        allocations: {
            force_outgoing_ip: false,
            default: { ip: main.ip, port: main.port },
            mappings,
        },
        mounts: usesPanel(server) ? [{ source: RUNTIME_SOURCE, target: '/gmadmin', read_only: true }] : [],
        egg: {
            id: server.game.uuid,
            file_denylist: JSON.parse(server.game.file_denylist || '[]'),
            features: {},
        },
        crash_detection_enabled: true,
        labels: { 'gmadmin.server': server.uuid },
    };
};

/**
 * The egg's config files, with {{server.*}} and {{env.*}} filled in (Wings fills {{config.*}})
 */
const replacePlaceholders = (value: unknown, server: ServerFull, env: Record<string, string | number>): unknown => {
    if (typeof value !== 'string') return value;
    const main = mainAllocation(server);
    const legacy: Record<string, string | number> = {
        'server.build.default.ip': main.ip,
        'server.build.default.port': main.port,
        'server.build.memory': server.memory,
        'server.build.disk': server.disk,
        'server.build.cpu': server.cpu,
        'server.build.image': server.image,
    };
    for (const [k, v] of Object.entries(env)) {
        legacy[`server.build.env.${k}`] = v;
        legacy[`env.${k}`] = v;
    }
    const renames: Record<string, string> = {
        'config.docker.interface': 'config.docker.network.interface',
        'server.build.env.SERVER_MEMORY': 'server.build.memory',
        'env.SERVER_MEMORY': 'server.build.memory',
        'server.build.env.SERVER_IP': 'server.build.default.ip',
        'env.SERVER_IP': 'server.build.default.ip',
        'server.build.env.SERVER_PORT': 'server.build.default.port',
        'env.SERVER_PORT': 'server.build.default.port',
    };
    return value.replace(/{{([\w.-]*)}}/g, (whole, key: string) => {
        const k = renames[key] ?? key;
        if (k.startsWith('config.')) return `{{${k}}}`;
        if (k in legacy) return String(legacy[k]);
        return whole;
    });
};

const iterateFind = (find: any, server: ServerFull, env: Record<string, string | number>): any[] => {
    //Each key of "find" is a match; an object value means "if the current value is X, replace with Y"
    const out: any[] = [];
    for (const [key, value] of Object.entries(find ?? {})) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            for (const [ifValue, replaceWith] of Object.entries(value)) {
                out.push({ match: key, if_value: ifValue, replace_with: replacePlaceholders(replaceWith, server, env) });
            }
        } else {
            out.push({ match: key, replace_with: replacePlaceholders(value, server, env) });
        }
    }
    return out;
};

export const buildProcessConfiguration = (server: ServerFull) => {
    const env = serverEnvironment(server);
    let startup: any = {};
    try { startup = JSON.parse(server.game.config_startup || '{}') ?? {}; } catch { }
    const done = startup.done;
    let files: Record<string, any> = {};
    try { files = JSON.parse(server.game.config_files || '{}') ?? {}; } catch { }
    const configs = Object.entries(files)
        .filter(([, data]) => data && typeof data === 'object' && data.find)
        .map(([file, data]: [string, any]) => {
            const { find, ...rest } = data;
            return { ...rest, file, replace: iterateFind(find, server, env) };
        });
    const stop = usesPanel(server) ? '^SIGTERM' : String(server.game.config_stop || '^C');
    return {
        startup: {
            //with gmAdmin in front, it says when the game is online (it knows from its own checks)
            done: usesPanel(server)
                ? ['[gmAdmin] The game server is online.']
                : (Array.isArray(done) ? done : (typeof done === 'string' && done ? [done] : [])),
            user_interaction: [],
            strip_ansi: !!startup.strip_ansi,
        },
        stop: stop.startsWith('^')
            ? { type: 'signal', value: stop.slice(1).toUpperCase() === 'C' ? 'SIGINT' : stop.slice(1).toUpperCase().replace(/^(?!SIG)/, 'SIG') }
            : { type: 'command', value: stop },
        configs,
    };
};

/**
 * Wings' config.yml for a node (what the host pastes on the machine)
 */
export const buildNodeConfig = (node: NodeRow, hubUrl: string, apiHost = '0.0.0.0') => [
    `debug: false`,
    `app_name: gmAdmin`,
    `uuid: ${node.uuid}`,
    `token_id: ${node.token_id}`,
    `token: ${node.token}`,
    `api:`,
    `  host: ${apiHost}`,
    `  port: ${node.daemon_port}`,
    `  ssl:`,
    `    enabled: ${node.scheme === 'https'}`,
    `    cert: /etc/letsencrypt/live/${node.fqdn}/fullchain.pem`,
    `    key: /etc/letsencrypt/live/${node.fqdn}/privkey.pem`,
    `  upload_limit: 1024`,
    `system:`,
    `  data: /var/lib/pelican/volumes`,
    `  sftp:`,
    `    bind_port: ${node.sftp_port}`,
    `allowed_mounts:`,
    `  - ${RUNTIME_SOURCE}`,
    `remote: '${hubUrl.replace(/\/+$/, '')}'`,
    ``,
].join('\n');
