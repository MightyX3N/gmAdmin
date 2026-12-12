import { WINGS_SHARED, WINGS_TEMP, wingsMounts } from './sharedFolders';
import crypto from 'node:crypto';
import { SignJWT } from 'jose';
import { all, one } from './db';
import { parseGameVariables, type GameRow, type GameVariable } from './games';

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
    config_remote?: string | null;
    auto_ports?: number;
    group_id?: number | null;
    /** RAM, storage and CPU follow what the machine has, minus what it keeps free for itself */
    auto_size?: number;
    /** the host turned off keeping anything free on this machine */
    headroom_off?: number;
    /** plans can hand out this node whole (when it is empty) */
    whole_allowed?: number;
    /** the account that has this node whole: only its servers go here */
    whole_user_id?: number | null;
    whole_since?: number | null;
    /** JSON: what was measured on the machine (see nodeHealth.ts) */
    measured?: string | null;
    /** gmAdmin's agent on the machine (apps, NAS, playit): its address and token */
    agent_url?: string | null;
    agent_token?: string | null;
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
    /** The gmAdmin server this hosted server is */
    gm_server_id: string | null;
    /** Start command gmAdmin gives Wings instead of the egg's (eg. Garry's Mod with gmAdmin's settings) */
    startup_override: string | null;
    /** JSON: the recipe it was made with (name, tasks, workshop) */
    recipe: string | null;
    /** the plan it is paid with (what the account pays for): its resources come from that plan */
    subscription_id?: number | null;
    /** moving: the node it goes to (moving.ts) */
    move_to?: number | null;
    /** the extra pool it is in (extraPools.ts); null: its owner's main pool */
    pool_id?: number | null;
    /** moved from the main pool into a test pool: the size it keeps there */
    main_memory?: number | null;
    main_disk?: number | null;
    main_cpu?: number | null;
    /** one of the host's own servers (Host area → Host servers): in no pool */
    host_owned?: number;
    created_at: number;
};

/** Where Wings keeps the servers' files on a node */
export const WINGS_VOLUMES = '/var/lib/pelican/volumes';
export const isGmodGame = (game: GameRow) => /-game\s+garrysmod\b/.test(game.startup);

/** Wings' port on new nodes: off the common ones (80, 443, 8080…) so apps can have them; next to gmAdmin's (40120) and its agent's (40121) */
export const DEFAULT_WINGS_PORT = 40122;
export const nodeBaseUrl = (node: NodeRow) => `${node.scheme}://${node.fqdn}:${node.daemon_port}`;

export class WingsError extends Error {
    constructor(message: string, public status = 0) {
        super(message);
    }
}

/**
 * Calls the Wings API of a node
 */
/*
 * Wings on this machine starts with gmAdmin (and again when gmAdmin moves its port). Until it has answered once since
 * then, a node that doesn't answer is still starting, not down. Given up after a few minutes: then it is down.
 */
const LOCAL_START_GRACE = 3 * 60_000;
let localStartedAt = Date.now();
let localAnswered = false;
export const localWingsRestarting = () => { localStartedAt = Date.now(); localAnswered = false; };
export const nodeStarting = (node: Pick<NodeRow, 'local'>) => !!node.local && !localAnswered && Date.now() - localStartedAt < LOCAL_START_GRACE;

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
    if (node.local) localAnswered = true;
    if (!resp.ok) {
        const msg = data?.error ?? data?.errors?.[0]?.detail ?? text.slice(0, 200) ?? `HTTP ${resp.status}`;
        throw new WingsError(`The node "${node.name}" answered: ${msg}`, resp.status);
    }
    return data as T;
};

/**
 * A short-lived token that lets gmAdmin open a console websocket for one server.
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
        //its ports on its node (a server that is moving also has ports kept on its new node)
        allocations: all<{ ip: string, port: number }>('SELECT ip, port FROM allocations WHERE server_id = ? AND node_id = ? ORDER BY id', s.id, s.node_id),
    }));
};

export const eggDoneLines = (game: GameRow): string[] => {
    try {
        const done = JSON.parse(game.config_startup || '{}')?.done;
        return Array.isArray(done) ? done.map(String) : (typeof done === 'string' && done ? [done] : []);
    } catch {
        return [];
    }
};

export const serverEnvironment = (server: ServerFull) => {
    const vars: GameVariable[] = parseGameVariables(server.game.variables);
    const values: Record<string, string> = JSON.parse(server.environment || '{}');
    const env: Record<string, string | number> = {};
    for (const v of vars) env[v.env] = values[v.env] ?? v.default;
    //gmAdmin may give its own start command (eg. Garry's Mod with gmAdmin's settings), otherwise the egg's
    env.STARTUP = server.startup_override || server.startup;
    env.P_SERVER_LOCATION = 'gmadmin';
    env.P_SERVER_UUID = server.uuid;
    env.P_SERVER_ALLOCATION_LIMIT = 0;
    return env;
};

const mainAllocation = (server: ServerFull) => server.allocations[0] ?? { ip: '0.0.0.0', port: 0 };

export const buildSettings = (server: ServerFull) => {
    const main = mainAllocation(server);
    const mappings: Record<string, number[]> = {};
    for (const a of server.allocations) (mappings[a.ip] ??= []).push(a.port);
    return {
        uuid: server.uuid,
        meta: { name: server.name, description: '' },
        suspended: server.status === 'suspended',
        environment: serverEnvironment(server),
        invocation: server.startup_override || server.startup,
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
        //the folders its recipe gave it: the host's shared folders and its temporary ones
        mounts: wingsMounts(server),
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
        //Pelican's eggs write the main allocation this way
        'server.allocations.default.ip': main.ip,
        'server.allocations.default.port': main.port,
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
    const stop = String(server.game.config_stop || '^C');
    return {
        startup: {
            done: Array.isArray(done) ? done : (typeof done === 'string' && done ? [done] : []),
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
    //shared folders and servers' temporary folders (sharedFolders.ts); they can go inside the server's own folder
    `allowed_mounts:`,
    `  - ${WINGS_SHARED}`,
    `  - ${WINGS_TEMP}`,
    `BlockBaseDirMount: false`,
    `system:`,
    `  data: ${WINGS_VOLUMES}`,
    `  sftp:`,
    `    bind_port: ${node.sftp_port}`,
    `remote: '${hubUrl.replace(/\/+$/, '')}'`,
    ``,
].join('\n');
