const modulename = 'WebServer:Pools';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { hostingUserFor } from '@modules/Hosting/accounts';
import { all, one } from '@modules/Hosting/db';
import { UserError } from '@modules/Hosting/servers';
import { assignPort, getPool, poolPorts, poolPublic, poolsOfUser, type ItemKind } from '@modules/Hosting/nodePools';
import { acceptTransfer, checkTransfer, dropTransfer, startTransfer, transfersOf } from '@modules/Hosting/transfers';
import { shareAllows } from '@modules/Hosting/shares';

const meOf = (ctx: AuthedCtx) => hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
const body = (ctx: AuthedCtx) => (ctx.request.body ?? {}) as any;
const wrap = (fn: (ctx: AuthedCtx) => Promise<unknown> | unknown) => async (ctx: AuthedCtx) => {
    try {
        const out = await fn(ctx);
        return ctx.send(out ?? { success: true });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        console.error(`${modulename}: ${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
};
/** A pool this person may look at: their own, or an owner's who shares billing with them */
const poolFor = (ctx: AuthedCtx, id: unknown) => {
    const p = getPool(Number(id));
    const me = meOf(ctx);
    if (!p || (p.user_id !== me.id && !ctx.admin.isFullAdmin && !shareAllows(p.user_id, me.id, 'billing'))) throw new UserError('That pool isn\'t yours.');
    return p;
};

/** GET /gmadmin/pools: your pools (one per node), what each uses, its ports, own IP and SQL server */
export const poolsGet = wrap((ctx) => {
    const me = meOf(ctx);
    return { pools: poolsOfUser(me.id).map(poolPublic), transfers: transfersOf(me) };
});
/** GET /gmadmin/pools/:id/ports: the pool's ports, and what uses each; the servers and apps in it to give one to */
export const poolPortsGet = wrap((ctx) => {
    const p = poolFor(ctx, (ctx as any).params.id);
    return {
        pool: poolPublic(p), ports: poolPorts(p),
        items: [
            ...all<{ id: number, name: string }>('SELECT id, name FROM servers WHERE pool_id = ? ORDER BY name COLLATE NOCASE', p.id).map((x) => ({ kind: 'server', ...x })),
            ...all<{ id: number, name: string }>('SELECT id, name FROM apps WHERE pool_id = ? ORDER BY name COLLATE NOCASE', p.id).map((x) => ({ kind: 'app', ...x })),
        ],
    };
});
/**
 * PUT /gmadmin/pools/:id/ports/:alloc {to: {kind, id} | null, notes}: gives a port to another server or app in the pool
 * (both restart), frees it, or changes its notes
 */
export const poolPortSet = wrap(async (ctx) => {
    const p = poolFor(ctx, (ctx as any).params.id);
    if (p.user_id !== meOf(ctx).id && !ctx.admin.isFullAdmin) throw new UserError('Only the pool\'s owner changes its ports.');
    const alloc = Number((ctx as any).params.alloc);
    const b = body(ctx);
    if (b.notes !== undefined) {
        const { run } = await import('@modules/Hosting/db');
        run('UPDATE allocations SET notes = ? WHERE id = ? AND pool_id = ?', String(b.notes).slice(0, 60), alloc, p.id);
    }
    if (b.to !== undefined) {
        const to = b.to ? { kind: (b.to.kind === 'app' ? 'app' : 'server') as ItemKind, id: Number(b.to.id) } : null;
        const changed = assignPort(p, alloc, to);
        //both get their new ports: a server through Wings, an app through its agent; then they restart
        const { applyPorts } = await import('@modules/Hosting/portSync');
        for (const it of [changed.before, changed.after]) if (it) await applyPorts(it.kind, it.id).catch((error: Error) => console.warn(`${modulename}: ${error.message}`));
        ctx.admin.logAction(`Gave a port of ${p.label} to ${to ? `${to.kind} ${to.id}` : 'nothing'}.`);
    }
    return { ports: poolPorts(getPool(p.id)!) };
});

//MARK: Transfers
export const transfersStart = wrap(async (ctx) => {
    const b = body(ctx);
    const me = meOf(ctx);
    let id = Number(b.id);
    if (b.kind === 'server' && typeof b.id === 'string' && !Number(b.id)) id = one<{ id: number }>('SELECT id FROM servers WHERE gm_server_id = ? OR uuid = ?', b.id, b.id)?.id ?? 0;
    if (b.kind === 'app' && typeof b.id === 'string' && !Number(b.id)) id = one<{ id: number }>('SELECT id FROM apps WHERE uuid = ?', b.id)?.id ?? 0;
    return startTransfer(me, { kind: String(b.kind), id, to: String(b.to ?? ''), keepAdmin: !!b.keepAdmin });
});
export const transfersAccept = wrap(async (ctx) => {
    const b = body(ctx);
    return acceptTransfer(meOf(ctx), Number((ctx as any).params.id), { intoPoolId: b.intoPoolId ?? null, keepAdmin: !!b.keepAdmin });
});
export const transfersDrop = wrap((ctx) => dropTransfer(meOf(ctx), Number((ctx as any).params.id)));
export const transfersCheck = wrap((ctx) => {
    const kind = ctx.query.kind === 'app' ? 'app' : 'server';
    let id = Number(ctx.query.id);
    if (!id && kind === 'server') id = one<{ id: number }>('SELECT id FROM servers WHERE gm_server_id = ? OR uuid = ?', String(ctx.query.id), String(ctx.query.id))?.id ?? 0;
    if (!id && kind === 'app') id = one<{ id: number }>('SELECT id FROM apps WHERE uuid = ?', String(ctx.query.id))?.id ?? 0;
    return checkTransfer(meOf(ctx), kind, id, String(ctx.query.to ?? ''));
});

//MARK: A pool's location (moving it to another node)
/** GET /gmadmin/pools/:id/location: each node it can move to (free, changes the plan, or not possible and why), and how far a move is */
export const poolLocationGet = wrap(async (ctx) => {
    const p = poolFor(ctx, (ctx as any).params.id);
    const { locationChoices, poolMoveState } = await import('@modules/Hosting/moving');
    const { money, creditsText } = await import('@modules/Hosting/shop');
    const c = locationChoices(p);
    return {
        pool: poolPublic(p), ...c,
        nodes: c.nodes.map((n) => ({ ...n, priceText: n.price ? (c.sub?.pay === 'credits' ? creditsText(n.price.credits) : money(n.price.price)) : null })),
        move: poolMoveState(p),
    };
});
/** POST /gmadmin/pools/:id/move {nodeId}: moves it (a plan change first where the host charges for that node) */
export const poolMove = wrap(async (ctx) => {
    const p = poolFor(ctx, (ctx as any).params.id);
    const me = meOf(ctx);
    if (p.user_id !== me.id && !ctx.admin.isFullAdmin) throw new UserError('Only the pool\'s owner can move it.');
    const nodeId = Number(body(ctx).nodeId);
    const { locationChoices, movePool } = await import('@modules/Hosting/moving');
    const c = locationChoices(p);
    const choice = c.nodes.find((n) => n.nodeId === nodeId);
    if (!choice) throw new UserError('No such node.');
    if (choice.result === 'no') throw new UserError(`It can't move there: ${choice.why}.`);
    if (choice.result === 'plan' && c.sub) {
        const { changePlan } = await import('@modules/Hosting/shop');
        const { hostingConfig } = await import('@modules/Hosting/config');
        const out = await changePlan(me, c.sub.id, { nodeId, moveTo: nodeId }, `${hostingConfig.peopleUrl().replace(/\/+$/, '')}/account/pools`);
        ctx.admin.logAction(`Moving the pool ${p.label} to ${choice.name} (plan changed).`);
        return out;
    }
    const out = await movePool(p, nodeId, { userId: me.id, ip: ctx.ip });
    ctx.admin.logAction(`Moving the pool ${p.label} to ${choice.name}.`);
    return { done: true, ...out };
});
/** PUT /gmadmin/pools/:id {label}: renames it */
export const poolRename = wrap(async (ctx) => {
    const p = poolFor(ctx, (ctx as any).params.id);
    if (p.user_id !== meOf(ctx).id && !ctx.admin.isFullAdmin) throw new UserError('Only the pool\'s owner can rename it.');
    const label = String(body(ctx).label ?? '').trim().slice(0, 40);
    if (!label) throw new UserError('Give it a name.');
    const { run } = await import('@modules/Hosting/db');
    run('UPDATE pools SET label = ? WHERE id = ?', label, p.id);
    return { success: true };
});

//MARK: Pool recipes (several servers set up together)
/** GET /gmadmin/pool-recipes: the pool recipes offered, and for each of your pools whether it fits */
export const poolRecipesGet = wrap(async (ctx) => {
    const me = meOf(ctx);
    const { listPoolRecipes, loadPoolRecipe, recipeFits, runsOf, runPublic } = await import('@modules/Hosting/poolRecipes');
    const recipes = await listPoolRecipes();
    const pools = poolsOfUser(me.id);
    const fits: Record<string, Record<number, string | null>> = {};
    for (const r of recipes) {
        const full = await loadPoolRecipe(r.id);
        fits[r.id] = Object.fromEntries(pools.map((p) => [p.id, recipeFits(p, full)]));
    }
    return { recipes, pools: pools.map(poolPublic), fits, runs: runsOf(me.id).slice(0, 10).map(runPublic) };
});
/** POST /gmadmin/pool-recipes/run {recipeId, poolId, answers}: sets it up in that pool */
export const poolRecipeRun = wrap(async (ctx) => {
    const b = body(ctx);
    const me = meOf(ctx);
    const p = poolFor(ctx, b.poolId);
    if (p.user_id !== me.id) throw new UserError('That pool isn\'t yours.');
    const { runPoolRecipe } = await import('@modules/Hosting/poolRecipes');
    const out = await runPoolRecipe(me, p, String(b.recipeId ?? ''), b.answers ?? {});
    ctx.admin.logAction(`Setting up the recipe ${b.recipeId} in ${p.label}.`);
    return out;
});
export const poolRecipeRunGet = wrap(async (ctx) => {
    const { runState, runPublic } = await import('@modules/Hosting/poolRecipes');
    const s = runState(String((ctx as any).params.id));
    if (!s || (s.userId !== meOf(ctx).id && !ctx.admin.isFullAdmin)) throw new UserError('No such setup.');
    return runPublic(s);
});
export const poolRecipeRetry = wrap(async (ctx) => {
    const { retryRun } = await import('@modules/Hosting/poolRecipes');
    return retryRun(meOf(ctx), String((ctx as any).params.id));
});
