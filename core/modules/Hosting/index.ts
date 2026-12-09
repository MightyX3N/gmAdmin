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
import { startNodeHealth } from './nodeHealth';
import { startBilling } from './billing';
import { startAppSync } from './apps';
import { initSitePlans } from './sitePlans';
import { remoteRouter } from './routes/remote';
import { joinRouter } from './routes/join';
import { addRoutes, applicationRouter } from './routes/admin';
import { clientRouter } from './routes/client';
import { hostingUserFor } from './accounts';
const console = consoleFactory('Hosting');

/**
 * Nodes (machines running Wings), the game library and hosted servers, inside gmAdmin.
 * gmAdmin runs a hosted server like any other (its own console, players, restarts...), Wings only
 * hosts its container on a node.
 */
export default class Hosting {
    constructor() {
        openDb(hostingConfig.dataDir);
        setImmediate(async () => {
            try {
                await initLocalNode();
                autoAddLocalNode();
                resumeInstallWatches();
                startUsageSampling();
                startNodeHealth();
                initSitePlans();
                startBilling();
                startAppSync();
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
            if (!ctx.admin?.hasPermission('all_permissions')) {
                ctx.status = 403;
                ctx.body = { error: 'Only admins with all permissions can manage nodes and games.' };
                return;
            }
            //the hosting data (pools, ownership) of this admin
            ctx.state.auth = { user: hostingUserFor(ctx.admin.name, true), via: 'session' };
            //hosting is gmAdmin-wide, not about one server
            return serverContext.run(serverContext.main()!, () => next());
        });
        addRoutes(admin);

        const remote = remoteRouter();
        const join = joinRouter();
        const app = applicationRouter();
        const client = clientRouter();
        return [
            remote.routes() as any, remote.allowedMethods() as any,
            join.routes() as any,
            admin.routes() as any, admin.allowedMethods() as any,
            app.routes() as any, app.allowedMethods() as any,
            client.routes() as any, client.allowedMethods() as any,
        ];
    }
}
