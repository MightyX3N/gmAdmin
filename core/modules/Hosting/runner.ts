import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { serverContext } from '@lib/serverContext';
import type { GameAdapter, SpawnContext } from '@modules/GameAdapters/types';
import { one, run } from './db';
import { hubConfig } from './config';
import { checkCanStart, getNode } from './servers';
import { WINGS_VOLUMES, type NodeRow, type ServerRow } from './wings';
import { WingsProcess } from './wingsProcess';
import { localConfigDir } from './localNode';
import { markEggBooted } from '@modules/GameAdapters/egg';

/** The hosted server (node, Wings uuid, limits) of the gmAdmin server the current code runs for */
export const currentHostedServer = () => {
    const id = serverContext.current()?.id;
    return id ? one<ServerRow>('SELECT * FROM servers WHERE gm_server_id = ?', id) : undefined;
};

/** Where a hosted server's files are, as gmAdmin sees them (on the hub's own machine: the same folder Wings uses) */
export const hostedFilesPath = (server: ServerRow) => path.join(WINGS_VOLUMES, server.uuid);
/** The same folder inside the game's container */
export const CONTAINER_ROOT = '/home/container';

/**
 * The address the game uses to reach gmAdmin from inside its container:
 * on the hub's own machine, Docker's network gateway (what Wings reports in its config), else gmAdmin's public address
 */
const gmAdminEndpointFor = (node: NodeRow) => {
    if (node.local) {
        let gateway: string | undefined;
        try {
            const dir = localConfigDir();
            const cfg: any = dir ? yaml.load(fs.readFileSync(path.join(dir, 'config.yml'), 'utf8')) : null;
            gateway = cfg?.docker?.network?.interface;
        } catch { }
        if (gateway) return `${gateway}:${hubConfig.port}`;
    }
    const url = new URL(hubConfig.publicUrl());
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
    return ctx;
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
    checkCanStart(hosted);

    //the game's start command inside the container (null: the egg's own)
    let override: string | null = null;
    if (adapter.getContainerCommand) {
        const hostRoot = path.resolve(ctx.dataPath);
        const inContainer = (p: string) => {
            const rel = path.relative(hostRoot, path.resolve(p));
            return rel.startsWith('..') ? p : path.posix.join(CONTAINER_ROOT, rel.split(path.sep).join('/'));
        };
        override = adapter.getContainerCommand({ ...ctx, dataPath: CONTAINER_ROOT, cfgPath: inContainer(ctx.cfgPath) });
    }
    run(`UPDATE servers SET startup_override = ?, state = 'starting' WHERE id = ?`, override, hosted.id);
    try {
        const proc = await WingsProcess.start(node, { ...hosted, startup_override: override });
        //it was already running (gmAdmin restarted): it is past its start, whatever the game prints to say so
        if (proc.attachedToRunning) markEggBooted();
        return proc;
    } catch (error) {
        run(`UPDATE servers SET state = 'offline' WHERE id = ?`, hosted.id);
        throw error;
    }
};
