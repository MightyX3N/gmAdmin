const modulename = 'WebServer:NodeServer';
import consoleFactory from '@lib/console';
import { serverContext } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { hostedOf } from '@modules/Hosting/hostedServers';
import { gameMinimums, getNode, getServer, reinstallServer, serverPublic, setServerPorts, updateServer, UserError } from '@modules/Hosting/servers';
import { all, one } from '@modules/Hosting/db';
import { clearMoveError, moveChoices, moveServer, serverMoveState } from '@modules/Hosting/moving';
import { itemPoolInfo } from '@modules/Hosting/extraPools';
import type { UserRow } from '@modules/Hosting/servers';
import { portFree } from '@lib/host/portFree';
import { syncGmPort } from '@modules/Hosting/hostedServers';
import { hostingEnabled, hostingUserFor, poolPublic } from '@modules/Hosting/accounts';
import { getGame } from '@modules/Hosting/games';
import { measuredUsage } from '@modules/Hosting/usage';
import { isLockedServer } from '@modules/Hosting/billing';
const console = consoleFactory(modulename);

/**
 * Changing what a server gets from its node: admins with all permissions, and (with hosting on) its owner, within their pool
 */
const managerOf = (ctx: AuthedCtx, hosted: { owner_id: number }) => {
    if (ctx.admin.isFullAdmin) return { user: hostingUserFor(ctx.admin.name, true), isAdmin: true };
    if (!hostingEnabled()) return null;
    //a locked tier: no settings for the owner
    if (isLockedServer(hosted)) return null;
    const me = hostingUserFor(ctx.admin.name, false);
    return hosted.owner_id === me.id ? { user: me, isAdmin: false } : null;
};
/** What the owner can give the server: the account's pool */
const poolFor = (user: Parameters<typeof poolPublic>[0], hosted: { pool_id?: number | null, owner_id: number }) => hosted.owner_id === user.id ? poolPublic(user, hosted.pool_id ?? null) : poolPublic(user);

/** The node server behind the server this request is for, if it runs on a node */
const currentHosted = () => {
    const srv = serverContext.current();
    if (!srv || srv.runner !== 'wings') return undefined;
    return hostedOf(srv.id);
};

/**
 * GET /gmadmin/node-server: what the current server gets on its node (null when gmAdmin runs it itself)
 */
export const nodeServerGet = async (ctx: AuthedCtx) => {
    const hosted = currentHosted();
    if (!hosted) return ctx.send({ server: null });
    const game = getGame(hosted.game_id);
    const server = serverPublic(hosted.id);
    //variables gmAdmin fills from its own settings at start show what the server will really get
    const hooks = txCore.gameAdapters.current.eggStartup;
    if (server && hooks?.eggVariables) {
        const fromSettings = hooks.eggVariables(txCore.gameAdapters.currentSettings);
        server.variables = server.variables.map((v: any) => v.env in fromSettings ? { ...v, value: fromSettings[v.env] } : v);
    }
    return ctx.send({
        server,
        minimums: game ? gameMinimums(game) : null,
        measured: game ? measuredUsage(game.id) : null,
        images: game ? JSON.parse(game.docker_images) as Record<string, string> : {},
        pool: (() => {
            const m = managerOf(ctx, hosted);
            return m && !m.isAdmin ? poolFor(m.user, hosted) : null;
        })(),
        canManage: !!managerOf(ctx, hosted),
        isFullAdmin: ctx.admin.isFullAdmin,
        //its node class, where it can move to, and how far a move is
        move: (() => {
            const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', hosted.owner_id);
            if (!owner) return null;
            return { ...moveChoices(owner, hosted.node_id), state: serverMoveState(hosted) };
        })(),
        //the pool it is in (its owner's main pool or an extra one), for "Move to the test pool" and back
        poolInfo: itemPoolInfo('server', hosted),
        hostOwned: !!hosted.host_owned,
    });
};

/**
 * POST /gmadmin/node-server/move {classId}: moves it to a node of that class (the owner must have the class)
 */
export const nodeServerMove = async (ctx: AuthedCtx) => {
    const hosted = currentHosted();
    if (!hosted) return ctx.send({ error: 'This server does not run on a node.' });
    const manager = managerOf(ctx, hosted);
    if (!manager) return ctx.send({ error: 'Only admins with all permissions or the server\'s owner can move it.' });
    try {
        if ((ctx.request.body as any)?.dismiss) {
            clearMoveError('servers', hosted.id);
            return ctx.send({ success: true });
        }
        const state = await moveServer(getServer(hosted.id)!, Number((ctx.request.body as any)?.classId), { user: manager.user, ip: ctx.ip });
        ctx.admin.logAction(`Started moving server ${serverContext.current()?.id} to ${state.toName} (${state.className}).`);
        return ctx.send({ success: true, state });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        console.error(`Failed to move a server: ${(error as Error).message}`);
        return ctx.send({ error: `Could not move it: ${(error as Error).message}` });
    }
};

/**
 * POST /gmadmin/node-server: new name, resources, startup values or image
 */
export const nodeServerUpdate = async (ctx: AuthedCtx) => {
    const hosted = currentHosted();
    if (!hosted) return ctx.send({ error: 'This server does not run on a node.' });
    const manager = managerOf(ctx, hosted);
    if (!manager) return ctx.send({ error: 'Only admins with all permissions or the server\'s owner can change this.' });
    const b = (ctx.request.body ?? {}) as any;
    try {
        //other ports (a list like "27015, 27016"): checked free, and gmAdmin's own settings follow
        if (b.ports !== undefined) {
            const ports = String(b.ports).split(/[\s,]+/).filter(Boolean).map(Number);
            const current = all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id', hosted.id).map((a) => a.port);
            if (!ports.length) throw new UserError('Give the server at least one port.');
            if (ports.join(',') !== current.join(',')) {
                const node = getNode(hosted.node_id)!;
                for (const port of ports) {
                    if (current.includes(port)) continue;
                    if (node.local && !await portFree(port)) throw new UserError(`Port ${port} is used by something else on this machine.`);
                }
                setServerPorts(hosted, ports);
                syncGmPort(hosted.gm_server_id, ports[0]);
            }
        }
        await updateServer(getServer(hosted.id)!, {
            name: b.name,
            memory: b.memory,
            disk: b.disk,
            cpu: b.cpu,
            environment: b.environment,
            image: b.image,
        }, { user: manager.user, isAdmin: manager.isAdmin, ip: ctx.ip });
        //variables that are gmAdmin's settings too (map, gamemode...): the settings follow, since they fill them at start
        const fromEgg = b.environment && typeof b.environment === 'object' ? txCore.gameAdapters.current.eggStartup?.settingsFromEgg?.(b.environment) : undefined;
        if (fromEgg && Object.keys(fromEgg).length) {
            txCore.configStore.saveConfigs({ server: { gameSettings: { ...txConfig.server.gameSettings, ...fromEgg } } } as any, ctx.admin.name);
        }
        //the panel shows the same name
        const fresh = getServer(hosted.id)!;
        if (fresh.name !== txConfig.general.serverName) {
            txCore.configStore.saveConfigs({ general: { serverName: fresh.name } }, ctx.admin.name);
        }
        //what changed, in the History's words ("Max Players to 32")
        const vars: any[] = serverPublic(hosted.id)?.variables ?? [];
        const what = [
            ...(b.environment && typeof b.environment === 'object' ? Object.entries(b.environment).map(([k, v]) => `${vars.find((x) => x.env === k)?.name ?? k} to ${String(v).slice(0, 60)}`) : []),
            ...(b.name !== undefined ? [`the name to ${String(b.name).slice(0, 60)}`] : []),
            ...(b.memory !== undefined ? ['the RAM'] : []), ...(b.disk !== undefined ? ['the disk'] : []), ...(b.cpu !== undefined ? ['the CPU'] : []),
            ...(b.image !== undefined ? ['the Docker image'] : []), ...(b.ports !== undefined ? ['the ports'] : []),
        ];
        ctx.admin.logAction(what.length ? `Changed ${what.join(', ')}.` : `Changed the node settings of server ${serverContext.current()?.id}.`);
        return ctx.send({ success: true, server: serverPublic(hosted.id) });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        console.error(`Failed to change a node server: ${(error as Error).message}`);
        return ctx.send({ error: `Could not save: ${(error as Error).message}` });
    }
};

/**
 * POST /gmadmin/node-server/reinstall: stops the server and runs the game's install script again
 */
export const nodeServerReinstall = async (ctx: AuthedCtx) => {
    const hosted = currentHosted();
    if (!hosted) return ctx.send({ error: 'This server does not run on a node.' });
    const manager = managerOf(ctx, hosted);
    if (!manager) return ctx.send({ error: 'Only admins with all permissions or the server\'s owner can reinstall it.' });
    if (hosted.status === 'installing') return ctx.send({ error: 'It is already being installed.' });
    try {
        //Wings only reinstalls a stopped server
        const wasRunning = !txCore.fxRunner.isIdle;
        if (wasRunning) await txCore.fxRunner.killServer('reinstall', ctx.admin.name);
        await reinstallServer(getServer(hosted.id)!, { user: manager.user, ip: ctx.ip }, wasRunning);
        ctx.admin.logAction(`Reinstalled server ${serverContext.current()?.id}.`);
        return ctx.send({ success: true });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        return ctx.send({ error: `Could not reinstall: ${(error as Error).message}` });
    }
};
