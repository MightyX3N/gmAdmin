import path from 'node:path';
import { serverContext } from '@lib/serverContext';
import { addServer, removeServer } from '@core/txAdmin';
import { all, one, run } from './db';
import { createServer, deleteServer, getNode, getServer, pickFreePorts, reinstallServer, setServerPorts, UserError, type CreateInput, type UserRow } from './servers';
import { wingsRequest } from './wings';
import { getGame } from './games';
import { eggDoneLines, isGmodGame, type ServerRow } from './wings';
import { hostedFilesPath } from './runner';
import { toConsole, watchInstall } from './installWatch';
import consoleFactory from '@lib/console';
const console = consoleFactory('Hosting');

/**
 * A new server on a node: Wings makes its container and installs the game, and gmAdmin gets a server
 * that runs it (console, players, restarts, files...), set up from the game's egg.
 */
/**
 * Garry's Mod: gmAdmin starts srcds with its own settings, taken from the egg's settings the server was made with
 */
const gmodSettingsFromEnv = (env: Record<string, string>, port: number) => {
    const out: Record<string, unknown> = { port };
    if (env.GAMEMODE) out.gamemode = env.GAMEMODE;
    if (env.SRCDS_MAP) out.map = env.SRCDS_MAP;
    if (/^\d+$/.test(env.MAX_PLAYERS ?? '')) out.maxPlayers = Number(env.MAX_PLAYERS);
    if (/^\d+$/.test(env.TICKRATE ?? '')) out.tickrate = Number(env.TICKRATE);
    if (/^\d+$/.test(env.WORKSHOP_ID ?? '')) out.workshopCollection = env.WORKSHOP_ID;
    if (env.STEAM_ACC) out.gslt = env.STEAM_ACC;
    if (env.LUA_REFRESH === '1') out.disableLuaRefresh = false;
    return out;
};

export const createHostedServer = async (owner: UserRow, input: CreateInput, actor: { user?: UserRow, isAdmin: boolean, ip?: string }) => {
    const game = getGame(Number(input.gameId));
    if (!game) throw new UserError('That game is not available.');
    const hosted = await createServer(owner, { ...input, startOnCompletion: false }, actor);
    const node = getNode(hosted.node_id)!;
    void node;
    const ports = all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id', hosted.id).map((a) => a.port);
    const files = hostedFilesPath(hosted);
    const gmod = isGmodGame(game);
    const config = {
        general: { serverName: hosted.name },
        server: {
            dataPath: files,
            cfgPath: gmod ? path.join(files, 'garrysmod', 'cfg', 'server.cfg') : files,
            game: gmod ? 'gmod' : 'egg',
            gameSettings: gmod
                ? gmodSettingsFromEnv(JSON.parse(hosted.environment || '{}'), ports[0])
                : {
                    startupCommand: game.startup,
                    stopCommand: game.config_stop || '^C',
                    doneLines: JSON.stringify(eggDoneLines(game)),
                    port: ports[0],
                },
        },
    };
    const instance = await addServer('wings', config);
    run('UPDATE servers SET gm_server_id = ? WHERE id = ?', instance.id, hosted.id);
    //a recipe's Workshop items (Garry's Mod): on the server's Workshop list, they download when it starts
    if (gmod && input.recipe?.workshop.length) {
        await serverContext.run(instance, () => txCore.workshop.addItems(input.recipe!.workshop, true, input.recipe!.name))
            .catch((error: Error) => console.warn(`Recipe Workshop items: ${error.message}`));
    }
    watchInstall(hosted.id, { fresh: true, startAfter: !!input.startOnCompletion });
    return { hosted: { ...hosted, gm_server_id: instance.id }, instance };
};

/** The hosted server behind a gmAdmin server (if it's on a node) */
export const hostedOf = (gmServerId: string) => one<ServerRow>('SELECT * FROM servers WHERE gm_server_id = ?', gmServerId);

/**
 * Removes a server that runs on a node: its container and files on the node, then the gmAdmin server
 */
export const removeHostedServer = async (gmServerId: string, actor: { user?: UserRow, ip?: string }, force = false) => {
    const hosted = hostedOf(gmServerId);
    //stop it through gmAdmin first, then remove it from the node
    if (serverContext.get(gmServerId)) await removeServer(gmServerId);
    if (hosted) await deleteServer(hosted, actor, force);
};

/**
 * Start, stop or restart a hosted server through gmAdmin (which then tells its node), like the panel's buttons do
 */
export const powerHosted = async (gmServerId: string, action: string, author: string) => {
    const srv = serverContext.get(gmServerId);
    if (!srv) throw new UserError('This server is not in gmAdmin.');
    return serverContext.run(srv, async () => {
        if (action === 'start') {
            if (!txCore.fxRunner.isIdle) throw new UserError('The server is already running.');
            const err = await txCore.fxRunner.spawnServer(true);
            if (err) throw new UserError(String(err));
        } else if (action === 'stop' || action === 'kill') {
            if (txCore.fxRunner.isIdle) throw new UserError('The server is already stopped.');
            await txCore.fxRunner.killServer('stopped through the API', author);
        } else if (action === 'restart') {
            const err = await txCore.fxRunner.restartServer('restarted through the API', author);
            if (err) throw new UserError(String(err));
        } else {
            throw new UserError('Unknown power action.');
        }
    });
};

/**
 * Stops a hosted server and runs its game's install again (started again afterwards if it was running)
 */
export const reinstallHosted = async (gmServerId: string, actor: { user?: UserRow, ip?: string }, author: string) => {
    const srv = serverContext.get(gmServerId);
    const hosted = hostedOf(gmServerId);
    if (!srv || !hosted) throw new UserError('This server is not on a node.');
    if (hosted.status === 'installing') throw new UserError('It is already being installed.');
    await serverContext.run(srv, async () => {
        const wasRunning = !txCore.fxRunner.isIdle;
        if (wasRunning) await txCore.fxRunner.killServer('reinstall', author);
        await reinstallServer(hostedOf(gmServerId)!, actor, wasRunning);
    });
};

/**
 * Something on the node that isn't a gmAdmin server uses this server's port (gmAdmin only knows its own servers on
 * other machines). On a node with automatic ports the server gets the next free ports, and gmAdmin's own settings follow.
 */
export const movePortsAfterConflict = async (hostedId: number) => {
    const hosted = getServer(hostedId);
    if (!hosted) return;
    const node = getNode(hosted.node_id);
    const game = getGame(hosted.game_id);
    if (!node || !game) return;
    const old = all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id', hosted.id).map((a) => a.port);
    if (!node.auto_ports) {
        toConsole(hosted.id, `Port ${old.join(', ')} is used by something else on ${node.name}. Give the server another port on its Node settings page.`, 'info');
        return;
    }
    //the old ones stay out of the way (something else has them), then the server gets new ones
    const ports = await pickFreePorts(node, old.length || 1, game, old);
    setServerPorts(hosted, ports);
    syncGmPort(hosted.gm_server_id, ports[0]);
    await wingsRequest(node, 'POST', `/api/servers/${hosted.uuid}/sync`, {}).catch(() => { });
    toConsole(hosted.id, `Port ${old.join(', ')} is used by something else on ${node.name}, so the server now uses port ${ports.join(', ')}. It starts again on it.`, 'info');
};

/** gmAdmin's own settings of a server know its game port too */
export const syncGmPort = (gmServerId: string | null, port: number) => {
    const srv = gmServerId ? serverContext.get(gmServerId) : undefined;
    if (!srv) return;
    serverContext.run(srv, () => {
        const settings = { ...(txConfig.server.gameSettings ?? {}), port };
        txCore.configStore.saveConfigs({ server: { gameSettings: settings } } as any, null);
    });
};
