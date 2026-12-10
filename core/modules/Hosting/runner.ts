import { movePortsAfterConflict, syncGmPort } from './hostedServers';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { serverContext } from '@lib/serverContext';
import type { GameAdapter, SpawnContext } from '@modules/GameAdapters/types';
import { one, run } from './db';
import { hostingConfig } from './config';
import { checkCanStart, getNode } from './servers';
import { makeOwnFolders, prepareServerFolders } from './sharedFolders';
import { WINGS_VOLUMES, wingsRequest, type NodeRow, type ServerRow } from './wings';
import { WingsProcess } from './wingsProcess';
import { localConfigDir } from './localNode';
import { markEggBooted } from '@modules/GameAdapters/egg';
import { shellQuote } from '@modules/GameAdapters/gmod';

/** The hosted server (node, Wings uuid, limits) of the gmAdmin server the current code runs for */
export const currentHostedServer = () => {
    const id = serverContext.current()?.id;
    return id ? one<ServerRow>('SELECT * FROM servers WHERE gm_server_id = ?', id) : undefined;
};

/** Where a hosted server's files are, as gmAdmin sees them (on gmAdmin's own machine: the same folder Wings uses) */
export const hostedFilesPath = (server: ServerRow) => path.join(WINGS_VOLUMES, server.uuid);
/** The same folder inside the game's container */
export const CONTAINER_ROOT = '/home/container';

/**
 * The address the game uses to reach gmAdmin from inside its container:
 * on gmAdmin's own machine, Docker's network gateway (what Wings reports in its config), else gmAdmin's public address
 */
const gmAdminEndpointFor = (node: NodeRow) => {
    if (node.local) {
        let gateway: string | undefined;
        try {
            const dir = localConfigDir();
            const cfg: any = dir ? yaml.load(fs.readFileSync(path.join(dir, 'config.yml'), 'utf8')) : null;
            gateway = cfg?.docker?.network?.interface;
        } catch { }
        if (gateway) return `${gateway}:${hostingConfig.port}`;
    }
    const url = new URL(hostingConfig.publicUrl());
    return `${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;
};

/**
 * Called by the runner right after it made the spawn context: a server on a node is reached differently
 */
export const adjustSpawnContext = (ctx: SpawnContext) => {
    if (serverContext.current()?.runner !== 'wings') return ctx;
    const hosted = currentHostedServer();
    const node = hosted ? getNode(hosted.node_id) : undefined;
    if (node) ctx.gmAdminEndpoint = gmAdminEndpointFor(node);
    //the game listens on the port its node gave it: gmAdmin queries that one, whatever its settings say
    const port = hosted ? one<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id LIMIT 1', hosted.id)?.port : undefined;
    if (port && ctx.settings.port !== port) {
        ctx.settings.port = port;
        syncGmPort(hosted!.gm_server_id, port);
    }
    return ctx;
};

const waitForWings = async (node: NodeRow, maxMs: number) => {
    const until = Date.now() + maxMs;
    while (true) {
        try {
            await wingsRequest(node, 'GET', '/api/system', undefined, 3000);
            return;
        } catch (error) {
            if (Date.now() > until) return;
            await new Promise((r) => setTimeout(r, 2000));
        }
    }
};

/**
 * Starts (or attaches to) the current server on its node, with gmAdmin's start command for the game
 */
export const startOnNode = async (adapter: GameAdapter, ctx: SpawnContext) => {
    const hosted = currentHostedServer();
    if (!hosted) throw new Error('This server is not on any node anymore.');
    if (hosted.status === 'installing') throw new Error('The server is still installing. It can start once the install finished.');
    if (hosted.status === 'install_failed') throw new Error('The install failed. Reinstall the server first (its console shows why it failed).');
    if (hosted.status === 'suspended') throw new Error('The server is suspended.');
    const node = getNode(hosted.node_id);
    if (!node) throw new Error('The node of this server was removed.');
    //the Wings built into gmAdmin starts together with it: give it a moment when gmAdmin itself just started
    if (node.local) await waitForWings(node, 60_000);
    //still running from before gmAdmin restarted (an update, a reboot of gmAdmin's container): gmAdmin attaches to it.
    //It already has its room on the node, so only a server that really starts has to fit
    const onNode = await wingsRequest<{ state?: string }>(node, 'GET', `/api/servers/${hosted.uuid}`, undefined, 10_000).catch(() => null);
    if (!['starting', 'running'].includes(onNode?.state ?? '')) {
        checkCanStart(hosted);
        //the folders its recipe gave it: temporary ones start empty, its own are made in its folder
        await prepareServerFolders(node, hosted, true);
        await makeOwnFolders(node, hosted);
    }

    //every game starts with its egg's own startup command; a game gmAdmin knows more about (Garry's Mod)
    //puts its settings in the egg's variables and adds what gmAdmin needs at the end
    let override: string | null = null;
    const hooks = adapter.eggStartup;
    if (hooks?.eggVariables) {
        const env = JSON.parse(hosted.environment || '{}');
        const merged = { ...env, ...hooks.eggVariables(ctx.settings) };
        if (JSON.stringify(merged) !== JSON.stringify(env)) {
            run('UPDATE servers SET environment = ? WHERE id = ?', JSON.stringify(merged), hosted.id);
            hosted.environment = JSON.stringify(merged);
        }
    }
    const extra = hooks?.eggExtraArgs?.(ctx) ?? [];
    if (extra.length) override = `${hosted.startup} ${extra.map(shellQuote).join(' ')}`;
    run(`UPDATE servers SET startup_override = ?, state = 'starting' WHERE id = ?`, override, hosted.id);
    try {
        const proc = await WingsProcess.start(node, { ...hosted, startup_override: override });
        //something that isn't a gmAdmin server uses its port: on a node with automatic ports it moves to free ones
        //(gmAdmin starts it again by itself after the failed start, now on those)
        const gmServer = serverContext.current();
        proc.onPortConflict = () => {
            if (!gmServer) return;
            serverContext.run(gmServer, () => {
                movePortsAfterConflict(hosted.id).catch((error) => {
                    console.warn(`Could not move ${hosted.name} to other ports: ${(error as Error).message}`);
                });
            });
        };
        //it was already running (gmAdmin restarted): it is past its start, whatever the game prints to say so
        if (proc.attachedToRunning) markEggBooted();
        return proc;
    } catch (error) {
        run(`UPDATE servers SET state = 'offline' WHERE id = ?`, hosted.id);
        throw error;
    }
};

/** Whether the current server runs on its node right now (waits for the built-in Wings when gmAdmin just started) */
export const runsOnNode = async () => {
    const hosted = currentHostedServer();
    const node = hosted ? getNode(hosted.node_id) : undefined;
    if (!hosted || !node) return false;
    if (node.local) await waitForWings(node, 60_000).catch(() => { });
    const data = await wingsRequest<{ state?: string }>(node, 'GET', `/api/servers/${hosted.uuid}`, undefined, 10_000).catch(() => null);
    return ['starting', 'running'].includes(data?.state ?? '');
};

/** What the current server uses on its node right now, as Wings measures it */
export const hostedUsage = async () => {
    const hosted = currentHostedServer();
    const node = hosted ? getNode(hosted.node_id) : undefined;
    if (!hosted || !node) return;
    const data = await wingsRequest<any>(node, 'GET', `/api/servers/${hosted.uuid}`, undefined, 5000);
    const u = data?.utilization ?? {};
    return {
        cpu: Number(u.cpu_absolute ?? 0),
        memoryBytes: Number(u.memory_bytes ?? 0),
        memoryLimitBytes: Number(u.memory_limit_bytes ?? 0) || hosted.memory * 1024 * 1024,
        uptimeMs: Number(u.uptime ?? 0),
        state: String(data?.state ?? hosted.state),
    };
};

/** Memory (MB) the current server uses on its node, as Wings measures it (it isn't a process on this machine) */
export const hostedMemoryMb = async () => {
    const hosted = currentHostedServer();
    const node = hosted ? getNode(hosted.node_id) : undefined;
    if (!hosted || !node) return;
    const data = await wingsRequest<any>(node, 'GET', `/api/servers/${hosted.uuid}`, undefined, 5000);
    const bytes = Number(data?.utilization?.memory_bytes);
    return Number.isFinite(bytes) ? parseFloat((bytes / 1024 / 1024).toFixed(2)) : undefined;
};
