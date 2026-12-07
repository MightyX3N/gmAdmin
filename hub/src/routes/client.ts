import crypto from 'node:crypto';
import Router from '@koa/router';
import { SignJWT } from 'jose';
import type Koa from 'koa';
import { all, one, run } from '../db';
import { checkPassword, createApiKey, requireAuth, type AuthState } from '../auth';
import { listGames, type GameVariable } from '../games';
import {
    UserError, createServer, deleteServer, gameMinimums, getNode, getServer, powerServer, reinstallServer,
    serverPublic, updateServer, type UserRow,
} from '../servers';
import { userPublic, updateUser } from '../users';
import { wingsRequest, WingsError, type ServerRow } from '../wings';

export const handle = (fn: (ctx: Koa.Context) => Promise<unknown> | unknown) => async (ctx: Koa.Context) => {
    try {
        const out = await fn(ctx);
        if (out !== undefined) ctx.body = out;
        else if (ctx.body === undefined) ctx.status = 204;
    } catch (error) {
        if (error instanceof UserError || error instanceof WingsError) {
            ctx.status = 400;
            ctx.body = { error: error.message };
        } else {
            console.error(error);
            ctx.status = 500;
            ctx.body = { error: 'Something went wrong on the hub.' };
        }
    }
};

const actorOf = (ctx: Koa.Context) => {
    const auth = ctx.state.auth as AuthState;
    return { user: auth.user, isAdmin: !!auth.user.is_admin, ip: ctx.ip };
};

/**
 * The server, if the caller owns it (or is a host admin)
 */
export const accessServer = (ctx: Koa.Context): ServerRow => {
    const auth = ctx.state.auth as AuthState;
    const server = getServer(Number(ctx.params.id));
    if (!server || (server.owner_id !== auth.user.id && !auth.user.is_admin)) {
        throw new UserError('Server not found.');
    }
    return server;
};

export const gamePublic = (g: ReturnType<typeof listGames>[number], forAdmin = false) => {
    const vars: GameVariable[] = JSON.parse(g.variables);
    return {
        id: g.id,
        uuid: g.uuid,
        name: g.name,
        category: g.category,
        description: g.description,
        author: g.author,
        enabled: !!g.enabled,
        minimums: gameMinimums(g),
        minSet: { memory: g.min_memory, disk: g.min_disk, cpu: g.min_cpu },
        portsNeeded: g.ports_needed,
        gmadminPanel: !!g.gmadmin_panel,
        images: JSON.parse(g.docker_images) as Record<string, string>,
        variables: forAdmin ? vars : vars.filter((v) => v.userViewable),
        source: g.source,
        ...(forAdmin ? {
            startup: g.startup,
            stop: g.config_stop,
            installContainer: g.install_container,
            installEntrypoint: g.install_entrypoint,
            installScript: g.install_script,
            serverCount: one<any>('SELECT COUNT(*) AS n FROM servers WHERE game_id = ?', g.id).n,
        } : {}),
    };
};

export const clientRouter = () => {
    const r = new Router({ prefix: '/api/client' });
    r.use(requireAuth());

    r.get('/me', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        return { user: userPublic(auth.user), csrf: auth.csrf };
    }));

    r.get('/games', handle(() => listGames(true).map((g) => gamePublic(g))));

    r.get('/servers', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        const everyone = ctx.query.all === '1' && auth.user.is_admin;
        const rows = everyone
            ? all<ServerRow>('SELECT id FROM servers ORDER BY name COLLATE NOCASE')
            : all<ServerRow>('SELECT id FROM servers WHERE owner_id = ? ORDER BY name COLLATE NOCASE', auth.user.id);
        return rows.map((s) => serverPublic(s.id));
    }));

    r.post('/servers', handle(async (ctx) => {
        const actor = actorOf(ctx);
        const body = (ctx.request.body ?? {}) as any;
        const server = await createServer(actor.user, {
            name: body.name,
            gameId: body.gameId,
            memory: body.memory,
            disk: body.disk,
            cpu: body.cpu ?? 0,
            image: body.image,
            environment: body.environment,
            startOnCompletion: body.startOnCompletion,
        }, actor);
        return serverPublic(server.id);
    }));

    r.get('/servers/:id', handle((ctx) => serverPublic(accessServer(ctx).id)));

    //Live usage from Wings
    r.get('/servers/:id/stats', handle(async (ctx) => {
        const server = accessServer(ctx);
        const node = getNode(server.node_id)!;
        try {
            const data = await wingsRequest<any>(node, 'GET', `/api/servers/${server.uuid}`, undefined, 5000);
            const u = data?.utilization ?? {};
            //keep our state in step with what Wings says
            if (data?.state && data.state !== server.state && ['offline', 'starting', 'running', 'stopping'].includes(data.state)) {
                run('UPDATE servers SET state = ? WHERE id = ?', data.state, server.id);
            }
            return {
                online: true,
                state: data?.state ?? server.state,
                memoryBytes: u.memory_bytes ?? 0,
                memoryLimitBytes: u.memory_limit_bytes ?? 0,
                cpu: u.cpu_absolute ?? 0,
                diskBytes: u.disk_bytes ?? 0,
                uptime: u.uptime ?? 0,
                rx: u.network?.rx_bytes ?? 0,
                tx: u.network?.tx_bytes ?? 0,
            };
        } catch (error) {
            return { online: false, state: server.state, error: (error as Error).message };
        }
    }));

    r.patch('/servers/:id', handle(async (ctx) => {
        const server = accessServer(ctx);
        const body = (ctx.request.body ?? {}) as any;
        await updateServer(server, {
            name: body.name,
            memory: body.memory,
            disk: body.disk,
            cpu: body.cpu,
            environment: body.environment,
            image: body.image,
        }, actorOf(ctx));
        return serverPublic(server.id);
    }));

    //A one-time link that signs the person in to the server's own gmAdmin panel
    r.post('/servers/:id/panel-link', handle(async (ctx) => {
        const server = accessServer(ctx);
        if (!server.panel_port || !server.panel_secret) throw new UserError('This server has no gmAdmin panel.');
        if (server.status === 'installing') throw new UserError('The server is still being installed.');
        if (!['running', 'starting'].includes(server.state)) throw new UserError('Start the server first: its gmAdmin panel runs with it.');
        const node = getNode(server.node_id)!;
        const auth = ctx.state.auth as AuthState;
        const token = await new SignJWT({ name: auth.user.username, role: server.owner_id === auth.user.id ? 'owner' : 'admin' })
            .setProtectedHeader({ alg: 'HS256' })
            .setAudience('gmadmin-panel')
            .setIssuedAt()
            .setExpirationTime('60s')
            .setJti(crypto.randomUUID())
            .sign(new TextEncoder().encode(server.panel_secret));
        //on the hub's own machine, the address the browser reached the hub on reaches the panel too (players' public IP often doesn't from inside a home)
        const host = node.local ? ctx.hostname
            : node.public_ip && node.public_ip !== '0.0.0.0' ? node.public_ip : node.fqdn;
        return { url: `http://${host}:${server.panel_port}/auth/hub?token=${encodeURIComponent(token)}` };
    }));

    r.post('/servers/:id/power', handle(async (ctx) => {
        const server = accessServer(ctx);
        const action = (ctx.request.body as any)?.action;
        if (!['start', 'stop', 'restart', 'kill'].includes(action)) throw new UserError('Unknown power action.');
        await powerServer(server, action, actorOf(ctx));
        return { success: true };
    }));

    r.post('/servers/:id/reinstall', handle(async (ctx) => {
        await reinstallServer(accessServer(ctx), actorOf(ctx));
        return { success: true };
    }));

    r.delete('/servers/:id', handle(async (ctx) => {
        await deleteServer(accessServer(ctx), actorOf(ctx));
        return { success: true };
    }));

    r.get('/servers/:id/activity', handle((ctx) => {
        const server = accessServer(ctx);
        return all<any>(`SELECT a.event, a.details, a.created_at AS createdAt, u.username FROM activity a
            LEFT JOIN users u ON u.id = a.user_id WHERE a.server_id = ? ORDER BY a.id DESC LIMIT 50`, server.id);
    }));

    //Account
    r.post('/account', handle(async (ctx) => {
        const auth = ctx.state.auth as AuthState;
        const body = (ctx.request.body ?? {}) as any;
        if (body.password !== undefined || body.email !== undefined) {
            if (!(await checkPassword(String(body.currentPassword ?? ''), auth.user.password_hash))) {
                throw new UserError('Your current password is wrong.');
            }
        }
        const updated = await updateUser(auth.user, { email: body.email, password: body.password });
        return { user: userPublic(updated) };
    }));

    r.get('/account/api-keys', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        return all<any>(`SELECT id, identifier, description, last_used_at AS lastUsedAt, created_at AS createdAt
            FROM api_keys WHERE user_id = ? AND type = 'client' ORDER BY id DESC`, auth.user.id);
    }));
    r.post('/account/api-keys', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        if (auth.via !== 'session') throw new UserError('Create API keys from the hub page.');
        const description = String((ctx.request.body as any)?.description ?? '');
        return { key: createApiKey(auth.user.id, 'client', description) };
    }));
    r.delete('/account/api-keys/:id', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        run(`DELETE FROM api_keys WHERE id = ? AND user_id = ? AND type = 'client'`, Number(ctx.params.id), auth.user.id);
        return { success: true };
    }));

    void ({} as UserRow);
    return r;
};
