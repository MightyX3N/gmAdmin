import crypto from 'node:crypto';
import Router from '@koa/router';
import type Koa from 'koa';
import { all, one, run } from '../db';
import { requireAuth, type AuthState } from '../auth';
import { createHostedServer, powerHosted, reinstallHosted, removeHostedServer } from '../hostedServers';
import { hostingEnabled, ownerPermissions } from '../accounts';
import { measuredUsage } from '../usage';
import { listGames, parseGameVariables, type GameVariable } from '../games';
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
            ctx.body = { error: 'Something went wrong in gmAdmin.' };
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
    const vars: GameVariable[] = parseGameVariables(g.variables);
    return {
        id: g.id,
        uuid: g.uuid,
        name: g.name,
        category: g.category,
        description: g.description,
        author: g.author,
        enabled: !!g.enabled,
        minimums: gameMinimums(g),
        //what servers of this game really used here (most games state no minimum)
        measured: measuredUsage(g.id),
        minSet: { memory: g.min_memory, disk: g.min_disk, cpu: g.min_cpu },
        portsNeeded: g.ports_needed,
        //a game that only works on exact ports (Library → the game → Ports): which
        fixedPorts: (() => { try { const f = JSON.parse((g as any).fixed_ports || 'null'); return f?.kind === 'exact' && Array.isArray(f.ports) ? f.ports.map(Number) : []; } catch { return []; } })() as number[],
        fixedWhy: (() => { try { return String(JSON.parse((g as any).fixed_ports || 'null')?.why ?? ''); } catch { return ''; } })(),
        //Library → the game → Ports: any, exact ports, or several in a row
        portRule: (() => { try { const f = JSON.parse((g as any).fixed_ports || 'null'); return f ? { kind: String(f.kind), ports: (f.ports ?? []).map(Number), proto: String(f.proto ?? 'both') } : { kind: 'any', ports: [], proto: 'both' }; } catch { return { kind: 'any', ports: [], proto: 'both' }; } })(),
        icon: (g as any).icon ? `/gmadmin/icon/game/${g.id}?v=${(() => { try { return JSON.parse((g as any).icon).at ?? 0; } catch { return 0; } })()}` : null,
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
    //only with hosting on, and only with an API key (people use gmAdmin's own login in the panel)
    r.use(async (ctx, next) => {
        if (!hostingEnabled()) {
            ctx.status = 404;
            ctx.body = { error: 'The API is off. The host can turn on hosting in gmAdmin.' };
            return;
        }
        if (!ctx.get('authorization').startsWith('Bearer gmh_')) {
            ctx.status = 401;
            ctx.body = { error: 'Use an API key (made on your Account page) as a Bearer token.' };
            return;
        }
        await next();
    });
    r.use(requireAuth());

    r.get('/me', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        return { user: userPublic(auth.user) };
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
        const { hosted, instance } = await createHostedServer(actor.user, {
            name: body.name,
            gameId: body.gameId,
            memory: body.memory,
            disk: body.disk,
            cpu: body.cpu ?? 0,
            image: body.image,
            environment: body.environment,
            startOnCompletion: body.startOnCompletion,
        }, actor);
        //its owner gets everything on it in the panel too
        const admin = txCore.adminStore.getAdminByName(actor.user.username);
        if (admin?.servers) await txCore.adminStore.setAdminServerPerms(admin.name, instance.id, ownerPermissions());
        return serverPublic(hosted.id);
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

    r.post('/servers/:id/power', handle(async (ctx) => {
        const server = accessServer(ctx);
        const action = String((ctx.request.body as any)?.action ?? '');
        if (!server.gm_server_id) throw new UserError('This server is not in gmAdmin.');
        await powerHosted(server.gm_server_id, action, `API (${actorOf(ctx).user.username})`);
        return { success: true };
    }));

    r.post('/servers/:id/reinstall', handle(async (ctx) => {
        const server = accessServer(ctx);
        if (!server.gm_server_id) throw new UserError('This server is not in gmAdmin.');
        await reinstallHosted(server.gm_server_id, actorOf(ctx), `API (${actorOf(ctx).user.username})`);
        return { success: true };
    }));

    r.delete('/servers/:id', handle(async (ctx) => {
        const server = accessServer(ctx);
        if (server.gm_server_id) await removeHostedServer(server.gm_server_id, actorOf(ctx));
        else await deleteServer(server, actorOf(ctx));
        return { success: true };
    }));

    r.get('/servers/:id/activity', handle((ctx) => {
        const server = accessServer(ctx);
        return all<any>(`SELECT a.event, a.details, a.created_at AS createdAt, u.username FROM activity a
            LEFT JOIN users u ON u.id = a.user_id WHERE a.server_id = ? ORDER BY a.id DESC LIMIT 50`, server.id);
    }));

    void ({} as UserRow);
    return r;
};
