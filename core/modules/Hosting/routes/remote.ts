import { withSteamcmdRetry } from '../installScript';
import { buildInstallScript } from '../recipes';
import crypto from 'node:crypto';
import Router from '@koa/router';
import type Koa from 'koa';
import { all, one, run } from '../db';
import { buildProcessConfiguration, buildSettings, loadServerFull, type NodeRow } from '../wings';
import { getGame } from '../games';
import { getServerByUuid, serverPublic } from '../servers';
import { emitEvent } from '../webhooks';
import { logActivity } from '../activity';
import { pendingLocalNode } from '../localNode';
import { movePorts, transferDone } from '../moving';

/**
 * The API Wings calls (/api/remote/*), with the node's token.
 */
const nodeAuth = async (ctx: Koa.Context, next: Koa.Next) => {
    const m = ctx.get('authorization').match(/^Bearer ([^.]+)\.(.+)$/);
    //The Wings built into gmAdmin connects before the admin adds the machine as a node: it gets no servers until then
    const pending = pendingLocalNode();
    const node = m ? (one<NodeRow>('SELECT * FROM nodes WHERE token_id = ?', m[1]) ?? (pending?.token_id === m[1] ? pending : undefined)) : undefined;
    const ok = node && m && m[2].length === node.token.length
        && crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(node.token));
    if (!ok) {
        ctx.status = 403;
        ctx.body = { errors: [{ code: 'Forbidden', status: '403', detail: 'Invalid node token.' }] };
        return;
    }
    ctx.state.node = node;
    await next();
};

const forThisNode = (ctx: Koa.Context, uuid: string, orMovingHere = false) => {
    const server = getServerByUuid(uuid);
    const nodeId = (ctx.state.node as NodeRow).id;
    if (!server || (server.node_id !== nodeId && !(orMovingHere && server.move_to === nodeId))) {
        ctx.status = 404;
        ctx.body = { errors: [{ code: 'NotFound', status: '404', detail: 'Server not found on this node.' }] };
        return null;
    }
    return server;
};

export const remoteRouter = () => {
    const r = new Router({ prefix: '/api/remote' });
    r.use(nodeAuth);

    r.get('/servers', (ctx) => {
        const node = ctx.state.node as NodeRow;
        const perPage = Math.min(Math.max(Number(ctx.query.per_page) || 50, 1), 500);
        const page = Math.max(Number(ctx.query.page) || 0, 0);
        const total = one<any>('SELECT COUNT(*) AS n FROM servers WHERE node_id = ?', node.id).n as number;
        const lastPage = Math.max(1, Math.ceil(total / perPage));
        //Wings asks for page 0 first, which is the same as page 1
        const current = Math.min(Math.max(page, 1), lastPage);
        const servers = loadServerFull('node_id = ? ORDER BY id LIMIT ? OFFSET ?', node.id, perPage, (current - 1) * perPage);
        ctx.body = {
            data: servers.map((s) => ({
                uuid: s.uuid,
                settings: buildSettings(s),
                process_configuration: buildProcessConfiguration(s),
            })),
            meta: {
                pagination: {
                    total, count: servers.length, per_page: perPage, current_page: current, total_pages: lastPage,
                    last_page: lastPage, from: (current - 1) * perPage + 1, to: (current - 1) * perPage + servers.length,
                },
            },
        };
    });

    //Wings restarted: anything that was installing is stuck, so mark it failed
    r.post('/servers/reset', (ctx) => {
        const node = ctx.state.node as NodeRow;
        run(`UPDATE servers SET status = 'install_failed' WHERE node_id = ? AND status = 'installing'`, node.id);
        ctx.status = 204;
    });

    r.post('/activity', (ctx) => {
        ctx.status = 204;
    });

    r.get('/servers/:uuid', (ctx) => {
        const server = forThisNode(ctx, ctx.params.uuid, true);
        if (!server) return;
        let [full] = loadServerFull('id = ?', server.id);
        //the node it is moving to asks: it gets the ports kept for it there
        if (server.move_to === (ctx.state.node as NodeRow).id) full = { ...full, node_id: server.move_to, allocations: movePorts(server, server.move_to) };
        ctx.body = { settings: buildSettings(full), process_configuration: buildProcessConfiguration(full) };
    });

    r.get('/servers/:uuid/install', (ctx) => {
        const server = forThisNode(ctx, ctx.params.uuid);
        if (!server) return;
        const game = getGame(server.game_id)!;
        const node = ctx.state.node as NodeRow;
        ctx.body = {
            container_image: game.install_container,
            entrypoint: game.install_entrypoint,
            //SteamCMD often fails its first install on a fresh setup: retried. Then the recipe's tasks, if any.
            script: buildInstallScript(
                withSteamcmdRetry(game.install_script),
                game.install_entrypoint,
                server.recipe ? JSON.parse(server.recipe) : null,
                { serverName: server.name },
                //on gmAdmin's own machine gmAdmin reads and writes the files itself: they must be its own
                { chownTo: node.local && typeof process.getuid === 'function' ? `${process.getuid()}:${process.getgid!()}` : undefined },
            ),
        };
    });

    r.post('/servers/:uuid/install', (ctx) => {
        const server = forThisNode(ctx, ctx.params.uuid);
        if (!server) return;
        const body = (ctx.request.body ?? {}) as { successful?: boolean, reinstall?: boolean };
        //keep a suspension
        const status = server.status === 'suspended' ? 'suspended' : (body.successful ? null : 'install_failed');
        run('UPDATE servers SET status = ? WHERE id = ?', status, server.id);
        logActivity({ serverId: server.id, event: body.successful ? 'server:installed' : 'server:install_failed' });
        emitEvent(body.successful ? 'server.installed' : 'server.install_failed', serverPublic(server.id));
        ctx.status = 204;
    });

    r.post('/servers/:uuid/container/status', (ctx) => {
        const server = forThisNode(ctx, ctx.params.uuid, true);
        if (!server) return;
        //the node it is moving to: not its state yet
        if (server.node_id !== (ctx.state.node as NodeRow).id) {
            ctx.status = 204;
            return;
        }
        const data = (ctx.request.body as any)?.data ?? {};
        const state = String(data.new_state ?? '');
        if (['offline', 'starting', 'running', 'stopping'].includes(state)) {
            run('UPDATE servers SET state = ? WHERE id = ?', state, server.id);
            if (state === 'running' && server.state !== 'running') emitEvent('server.started', serverPublic(server.id));
            if (state === 'offline' && server.state !== 'offline') emitEvent('server.stopped', serverPublic(server.id));
        }
        ctx.status = 204;
    });

    //Not used by gmAdmin, but answered so Wings doesn't log errors
    r.post('/servers/:uuid/archive', (ctx) => { ctx.status = 204; });
    //how moving a server to another node went: the new node says when it worked, either node when it didn't
    r.post('/servers/:uuid/transfer/:state', async (ctx) => {
        const server = forThisNode(ctx, ctx.params.uuid, true);
        if (!server) return;
        ctx.status = 204;
        transferDone(server, ctx.state.node as NodeRow, ctx.params.state === 'success').catch(() => { });
    });
    r.post('/sftp/auth', (ctx) => {
        ctx.status = 403;
        ctx.body = { errors: [{ code: 'Forbidden', status: '403', detail: 'SFTP is not enabled.' }] };
    });
    r.get('/backups/:backup', (ctx) => { ctx.status = 404; ctx.body = {}; });
    r.post('/backups/:backup', (ctx) => { ctx.status = 204; });
    r.post('/backups/:backup/restore', (ctx) => { ctx.status = 204; });
    void all;
    return r;
};
