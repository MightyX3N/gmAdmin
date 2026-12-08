import path from 'node:path';
import { serverContext } from '@lib/serverContext';
import { addServer, removeServer } from '@core/txAdmin';
import { all, one, run } from './db';
import { createServer, deleteServer, getNode, reinstallServer, UserError, type CreateInput, type UserRow } from './servers';
import { getGame } from './games';
import { eggDoneLines, isGmodGame, type ServerRow } from './wings';
import { hostedFilesPath } from './runner';
import { watchInstall } from './installWatch';

/**
 * A new server on a node: Wings makes its container and installs the game, and gmAdmin gets a server
 * that runs it (console, players, restarts, files...), set up from the game's egg.
 */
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
                ? { port: ports[0] }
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
