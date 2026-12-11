const modulename = 'WebServer:Pools';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { hostingUserFor } from '@modules/Hosting/accounts';
import { one } from '@modules/Hosting/db';
import { UserError } from '@modules/Hosting/servers';
import { chooseTier, chooseUnits, poolPublicOf } from '@modules/Hosting/pools';
import {
    askTestPool, cancelPool, getExtraPool, moveToPool, poolsOf, testInfo, upgradeFor, withdrawTestRequest,
} from '@modules/Hosting/extraPools';
import { acceptTransfer, checkTransfer, dropTransfer, startTransfer, transfersOf } from '@modules/Hosting/transfers';
import { PERIODS, type Period } from '@modules/Hosting/billing';
const console = consoleFactory(modulename);

const meOf = (ctx: AuthedCtx) => hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
const body = (ctx: AuthedCtx) => (ctx.request.body ?? {}) as any;
const wrap = (fn: (ctx: AuthedCtx) => Promise<unknown> | unknown) => async (ctx: AuthedCtx) => {
    try {
        const out = await fn(ctx);
        return ctx.send(out ?? { success: true });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message, ...((error as any).upgrade ? { upgrade: (error as any).upgrade } : {}), ...((error as any).needs ? { needs: (error as any).needs } : {}) });
        console.error(`${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
};
/** A server (its gmAdmin id or uuid) or app (uuid) of the account */
const itemOf = (kind: string, id: string) => {
    if (kind === 'server') return one<{ id: number }>('SELECT id FROM servers WHERE gm_server_id = ? OR uuid = ?', id, id);
    if (kind === 'app') return one<{ id: number }>('SELECT id FROM apps WHERE uuid = ?', id);
    return undefined;
};

/** GET /gmadmin/pools: the account's main pool, its extra pools, the test pool it can ask for, transfers */
export const poolsGet = wrap((ctx) => {
    const me = meOf(ctx);
    return { main: poolPublicOf(me), pools: poolsOf(me), test: testInfo(me), transfers: transfersOf(me) };
});

/** POST /gmadmin/pools/test: ask for a test pool {memory, disk, cpu, servers, days}; DELETE: take the request back */
export const poolsTestAsk = wrap(async (ctx) => {
    const out = await askTestPool(meOf(ctx), body(ctx));
    ctx.admin.logAction('Asked for a test pool.');
    return out;
});
export const poolsTestWithdraw = wrap((ctx) => withdrawTestRequest(meOf(ctx)));

/** POST /gmadmin/pools/:id/cancel: a pool it pays for ends at its next payment */
export const poolsCancel = wrap((ctx) => {
    const p = getExtraPool(Number((ctx as any).params.id));
    if (!p) throw new UserError('No such pool.');
    cancelPool(meOf(ctx), p);
    return { success: true };
});

/**
 * POST /gmadmin/pools/move: {kind: server|app, id, poolId (null: the main pool), keep?, upgrade?: {tierId, period} | {units}}
 * Moves a server or app to another of the account's pools; with upgrade, the main pool is upgraded first.
 */
export const poolsMove = wrap(async (ctx) => {
    const me = meOf(ctx);
    const b = body(ctx);
    const item = itemOf(String(b.kind), String(b.id ?? ''));
    if (!item) throw new UserError('Not found.');
    const poolId = b.poolId === null || b.poolId === undefined || b.poolId === 'main' ? null : Number(b.poolId);
    //an upgrade is bought on the billing site first
    if (b.upgrade) throw new UserError('Upgrade on the billing site first (Credits & billing → Upgrade), then move it.');
    await moveToPool(meOf(ctx), b.kind, item.id, poolId, { keep: !!b.keep });
    ctx.admin.logAction(`Moved a ${b.kind} to another pool.`);
    return { success: true };
});
/** GET /gmadmin/pools/upgrade-for?memory=&disk=: the nearest tier (or per-unit size) that fits that much more */
export const poolsUpgradeFor = wrap((ctx) => upgradeFor(meOf(ctx), {
    memory: Number(ctx.query.memory ?? 0), disk: Number(ctx.query.disk ?? 0), items: Number(ctx.query.items ?? 1), ports: Number(ctx.query.ports ?? 0),
}));

//MARK: Transfers
/** POST /gmadmin/transfers: {kind: server|app|pool|main, id, to, upgrade?: sender|receiver} */
export const transfersStart = wrap(async (ctx) => {
    const me = meOf(ctx);
    const b = body(ctx);
    let id: number | undefined;
    if (b.kind === 'server' || b.kind === 'app') {
        const item = itemOf(b.kind, String(b.id ?? ''));
        if (!item) throw new UserError('Not found.');
        id = item.id;
    } else if (b.kind === 'pool') {
        id = Number(b.id);
    }
    const out = await startTransfer(me, { kind: String(b.kind), id, to: String(b.to ?? ''), upgrade: b.upgrade });
    ctx.admin.logAction(`Started a transfer to ${b.to}.`);
    return out;
});
/** POST /gmadmin/transfers/:id/accept: {intoPoolId, keepAdmin, period} */
export const transfersAccept = wrap(async (ctx) => {
    const b = body(ctx);
    const out = await acceptTransfer(meOf(ctx), Number((ctx as any).params.id), {
        intoPoolId: b.intoPoolId === undefined || b.intoPoolId === null || b.intoPoolId === 'main' ? null : Number(b.intoPoolId),
        keepAdmin: !!b.keepAdmin, period: b.period,
    });
    ctx.admin.logAction('Accepted a transfer.');
    return out;
});
/** POST /gmadmin/transfers/:id/drop: declined by the receiver, or taken back by the sender */
export const transfersDrop = wrap((ctx) => dropTransfer(meOf(ctx), Number((ctx as any).params.id)));
/** GET /gmadmin/transfers/check?kind=&id=&to=: whether it fits in their pool, and the upgrade it needs if not */
export const transfersCheck = wrap((ctx) => {
    const kind = String(ctx.query.kind);
    const item = itemOf(kind, String(ctx.query.id ?? ''));
    if (!item) throw new UserError('Not found.');
    return checkTransfer(meOf(ctx), kind as 'server' | 'app', item.id, String(ctx.query.to ?? ''));
});
