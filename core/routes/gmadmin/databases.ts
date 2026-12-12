/**
 * A server's or app's Databases tab: its databases on its pool's SQL server (poolSql.ts), and installing that SQL
 * server when the pool has none. Servers: the current server (?server=); apps: /gmadmin/apps/:id/databases.
 * Who may: the owner, the host, and people with "Change settings" on the server (or Settings on the app).
 */
const modulename = 'WebServer:Databases';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { serverContext } from '@lib/serverContext';
import { hostedOf } from '@modules/Hosting/hostedServers';
import { hostingUserFor } from '@modules/Hosting/accounts';
import { getApp, appPermsFor } from '@modules/Hosting/apps';
import { UserError } from '@modules/Hosting/servers';
import { getPool, poolPublic } from '@modules/Hosting/nodePools';
import {
    databaseDetails, databasesOf, deleteDatabase, installPoolSql, newDatabase, newDatabasePassword, sqlAppOf,
} from '@modules/Hosting/poolSql';
import { one } from '@modules/Hosting/db';

const wrap = (fn: (ctx: AuthedCtx) => Promise<unknown> | unknown) => async (ctx: AuthedCtx) => {
    try {
        return ctx.send((await fn(ctx)) ?? { success: true });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        console.error(`${modulename}: ${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
};
const body = (ctx: AuthedCtx) => (ctx.request.body ?? {}) as any;

/** The server or app this is about, its pool, and whether this person may change its databases */
const itemOf = async (ctx: AuthedCtx) => {
    const appId = (ctx as any).params?.id as string | undefined;
    if (appId) {
        const app = getApp(appId);
        if (!app) throw new UserError('No such app.');
        const perms = await appPermsFor(app, { name: ctx.admin.name, isFullAdmin: ctx.admin.isFullAdmin });
        if (!perms.includes('app.settings')) throw new UserError('You don\'t have permission for this app\'s settings.');
        return { kind: 'app' as const, id: app.id, poolId: app.pool_id, ownerId: app.owner_id };
    }
    const srv = serverContext.current();
    const hosted = srv && srv.runner === 'wings' ? hostedOf(srv.id) : undefined;
    if (!hosted) throw new UserError('Databases are for servers on nodes.');
    if (!ctx.admin.hasPermission('settings.write')) throw new UserError('You need "Change settings" on this server for its databases.');
    return { kind: 'server' as const, id: hosted.id, poolId: hosted.pool_id, ownerId: hosted.owner_id };
};

export const databasesGet = wrap(async (ctx) => {
    const it = await itemOf(ctx);
    const pool = it.poolId ? getPool(it.poolId) : undefined;
    if (!pool) return { pool: null, server: null, databases: [], why: 'Only servers in a pool can have databases (host servers have none).' };
    const me = hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
    const out = await databasesOf(it.kind, it.id, pool.id);
    const sql = sqlAppOf(pool.id);
    //installing: its app is there, its container not yet answering
    const state = sql ? one<{ n: number }>('SELECT COUNT(*) AS n FROM apps WHERE id = ?', sql.id) : null;
    return {
        pool: poolPublic(pool), ...out, installing: !!state && !out.server?.address,
        prefix: `${it.kind === 'server' ? 's' : 'a'}${it.id}_`,
        canInstall: !sql && !!pool.sql && (pool.user_id === me.id || ctx.admin.isFullAdmin),
        sqlInPlan: !!pool.sql,
    };
});
export const databasesInstall = wrap(async (ctx) => {
    const it = await itemOf(ctx);
    const pool = it.poolId ? getPool(it.poolId) : undefined;
    if (!pool) throw new UserError('This isn\'t in a pool.');
    const owner = one<any>('SELECT * FROM users WHERE id = ?', pool.user_id);
    const me = hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
    if (pool.user_id !== me.id && !ctx.admin.isFullAdmin) throw new UserError('Only the pool\'s owner can install its SQL server.');
    const out = await installPoolSql(owner, pool);
    ctx.admin.logAction(`Installed a SQL server in the pool ${pool.label}.`);
    return out;
});
export const databasesNew = wrap(async (ctx) => {
    const it = await itemOf(ctx);
    if (!it.poolId) throw new UserError('This isn\'t in a pool.');
    const out = await newDatabase(it.kind, it.id, it.poolId, String(body(ctx).name ?? ''));
    ctx.admin.logAction(`Made the database ${out.name}.`);
    return out;
});
export const databaseDetailsGet = wrap(async (ctx) => {
    const it = await itemOf(ctx);
    return databaseDetails(it.kind, it.id, Number((ctx as any).params.db));
});
export const databasePassword = wrap(async (ctx) => {
    const it = await itemOf(ctx);
    const out = await newDatabasePassword(it.kind, it.id, Number((ctx as any).params.db));
    ctx.admin.logAction(`Gave the database ${out.name} a new password.`);
    return out;
});
export const databaseDelete = wrap(async (ctx) => {
    const it = await itemOf(ctx);
    await deleteDatabase(it.kind, it.id, Number((ctx as any).params.db));
    ctx.admin.logAction('Deleted a database.');
    return { success: true };
});
