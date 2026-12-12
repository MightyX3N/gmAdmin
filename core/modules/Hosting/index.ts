import type Koa from 'koa';
import Router from '@koa/router';
import consoleFactory from '@lib/console';
import { serverContext } from '@lib/serverContext';
import { apiAuthMw } from '@modules/WebServer/middlewares/authMws';
import { openDb } from './db';
import { hostingConfig } from './config';
import { autoAddLocalNode, initLocalNode } from './localNode';
import { resumeInstallWatches } from './installWatch';
import { startUsageSampling } from './usage';
import { hostPermsForPath, initRoles } from './roles';
import { startNodeHealth } from './nodeHealth';
import { migrateToNodePools, nodePoolsTick, oldPoolSize } from './nodePools';
import { shopTick } from './shop';
import { startAppSync } from './apps';
import { initSitePlans } from './sitePlans';
import { remoteRouter } from './routes/remote';
import { shopPayRouter } from './shopGateways';
import { joinRouter } from './routes/join';
import { addRoutes, applicationRouter } from './routes/admin';
import { clientRouter } from './routes/client';
import { hostingUserFor } from './accounts';
const console = consoleFactory('Hosting');

/**
 * Every account can open the servers it owns: an owner missing from a server's admins (data from an older version,
 * or a hand-made change) gets the owner's permissions there again. Owners who were given fewer stay as they are.
 */
const ownersCanOpenTheirServers = async () => {
    const { all } = await import('./db');
    const { ownerPermissions } = await import('./accounts');
    const rows = all<{ gm_server_id: string, username: string }>(`SELECT s.gm_server_id, u.username FROM servers s JOIN users u ON u.id = s.owner_id
        WHERE s.gm_server_id IS NOT NULL AND s.host_owned = 0`);
    for (const r of rows) {
        const admin = txCore.adminStore.getAdminByName(r.username) as any;
        if (!admin || admin.master || (admin.permissions?.includes('all_permissions') && !admin.servers)) continue;
        if (admin.servers && r.gm_server_id in admin.servers) continue;
        if (!admin.servers && admin.permissions?.length) continue;
        await txCore.adminStore.setAdminServerPerms(r.username, r.gm_server_id, ownerPermissions()).catch(() => { });
    }
};

/**
 * Nodes (machines running Wings), the game library and hosted servers, inside gmAdmin.
 * gmAdmin runs a hosted server like any other (its own console, players, restarts...), Wings only
 * hosts its container on a node.
 */
export default class Hosting {
    constructor() {
        openDb(hostingConfig.dataDir);
        migrateToNodePools(oldPoolSize);
        setImmediate(async () => {
            try {
                initRoles();
                await initLocalNode();
                autoAddLocalNode();
                resumeInstallWatches();
                startUsageSampling();
                startNodeHealth();
                initSitePlans();
                //every minute: pools whose time ended, plans to renew (or pause and end when unpaid)
                let ticking = false;
                setInterval(async () => {
                    if (ticking) return;
                    ticking = true;
                    try {
                        await nodePoolsTick();
                        await shopTick();
                    } catch (error) {
                        console.error(`Pools and shop: ${(error as Error).message}`);
                    }
                    //apps: stops nobody asked for, and their Discord status and logs
                    try {
                        const { appWatchTick } = await import('./appExtras');
                        await appWatchTick();
                        const { checkPortProblems } = await import('./portSync');
                        await checkPortProblems();
                    } catch (error) {
                        console.error(`Watching apps: ${(error as Error).message}`);
                    } finally {
                        ticking = false;
                    }
                }, 60_000);
                startAppSync();
                //once the admins are read: every owner can open their servers
                const ownerCheck = setInterval(() => {
                    if (!(txCore.adminStore as any)?.admins?.length) return;
                    clearInterval(ownerCheck);
                    ownersCanOpenTheirServers().catch((e) => console.error(`Owner access check: ${(e as Error).message}`));
                }, 5_000);
                //WordPress sites gmAdmin set up get gmAdmin's plugin as this version has it (after the agents are up)
                setTimeout(() => { import('./wordpress').then((m) => m.refreshWpPlugins()).catch(() => { }); }, 60_000);
            } catch (error) {
                console.error(`Failed to start hosting: ${(error as Error).message}`);
            }
        });
    }

    /**
     * Routes: Wings' remote API, the host's hosting API (panel) and the application API (API keys)
     */
    public routes(): Koa.Middleware[] {
        //host admin pages in the panel: gmAdmin's login, and admins with all permissions
        const admin = new Router({ prefix: '/hosting' });
        admin.use(apiAuthMw as any);
        admin.use(async (ctx: any, next) => {
            //full hosts, or a role with this part of the host area (Host area → Roles); pricing and the like are read by more pages
            const full = !!ctx.admin?.hasPermission('all_permissions');
            const need = hostPermsForPath(ctx.path);
            const readsOnly = ctx.method === 'GET' && /^\/hosting\/(shop|settings|nodes|node-groups|shared-folders)$/.test(ctx.path);
            const anyHost = !!ctx.admin && ['host.overview', 'host.servers', 'host.nodes', 'host.library', 'host.accounts', 'host.roles', 'host.shop', 'host.pages', 'host.settings'].some((p) => ctx.admin.hostCan(p));
            if (!full && !(need && need.some((p) => ctx.admin?.hostCan(p))) && !(readsOnly && anyHost)) {
                ctx.status = 403;
                ctx.body = { error: 'Your roles don\'t give you that part of the host area.' };
                return;
            }
            //the hosting data (pools, ownership) of this admin
            ctx.state.auth = { user: hostingUserFor(ctx.admin.name, full), via: 'session' };
            //hosting is gmAdmin-wide, not about one server
            return serverContext.run(serverContext.main()!, () => next());
        });
        addRoutes(admin);

        const remote = remoteRouter();
        const join = joinRouter();
        const app = applicationRouter();
        const client = clientRouter();
        const pay = shopPayRouter();
        //an app (its plugin, an extension) asks if someone may join: GET /api/apps/:id/players/allowed?id=, with the app's key
        const players = new Router();
        players.get('/api/apps/:id/players/allowed', async (ctx) => {
            const { getApp } = await import('./apps');
            const { appKeyOk, allowedByApi } = await import('./appExtras');
            const app = getApp(String(ctx.params.id));
            const key = ctx.get('authorization').replace(/^Bearer\s+/i, '');
            if (!app || !appKeyOk(app, key)) {
                ctx.status = 401;
                ctx.body = { error: 'Use the app\'s key (its Settings → Players) as a Bearer token.' };
                return;
            }
            ctx.body = allowedByApi(app, String(ctx.query.id ?? ''));
        });
        return [
            players.routes() as any,
            pay.routes() as any, pay.allowedMethods() as any,
            remote.routes() as any, remote.allowedMethods() as any,
            join.routes() as any,
            admin.routes() as any, admin.allowedMethods() as any,
            app.routes() as any, app.allowedMethods() as any,
            client.routes() as any, client.allowedMethods() as any,
        ];
    }
}
