import type Router from '@koa/router';
import type Koa from 'koa';
import { all, one } from '../db';
import { UserError, type UserRow } from '../servers';
import { handle } from './client';
import { appStartSize, poolPublicOf, withPool } from '../pools';
import {
    changePool, decideTestRequest, endPool, extraPoolsOf, getExtraPool, givePool, poolPublic, waitingTestRequests, testRequestPublic,
} from '../extraPools';
import { startTransfer } from '../transfers';
import { getPoolUsage } from '../servers';

const body = (ctx: Koa.Context) => (ctx.request.body ?? {}) as any;
const userOr404 = (id: unknown) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(id));
    if (!u) throw new UserError('No such account.');
    return u;
};
const poolOr404 = (id: unknown) => {
    const p = getExtraPool(Number(id));
    if (!p) throw new UserError('No such pool.');
    return p;
};

/** What a list of things to make in a pool needs, checked before anything is made */
const sizeOfMake = async (items: any[]) => {
    const { getGame } = await import('../games');
    const { loadRecipe, recipeLibraryEntry } = await import('../recipes');
    let memory = 0;
    let disk = 0;
    for (const it of items) {
        if (it.gameId || it.recipe) {
            if (it.gameId && !getGame(Number(it.gameId))) throw new UserError(`No game ${it.gameId}.`);
            if (it.recipe) {
                const r = await loadRecipe(String(it.recipe)).catch(() => null);
                if (!r || !recipeLibraryEntry(r)) throw new UserError(`No recipe ${it.recipe}.`);
            }
            if (!Number(it.memory) || !Number(it.disk)) throw new UserError('Give each server its memory and disk (MB).');
            memory += Number(it.memory);
            disk += Number(it.disk);
        } else if (it.storeId || it.ownAppId || it.appRecipe) {
            const start = appStartSize(String(it.storeId ?? ''));
            memory += Number(it.memory) || start.memory;
            disk += Number(it.disk) || start.disk;
        } else {
            throw new UserError('Each thing to make has a gameId, a recipe, a storeId, an appRecipe or an ownAppId.');
        }
    }
    return { memory, disk, items: items.length };
};

/** Makes one server or app for an account, in one of its pools */
const makeOne = async (owner: UserRow, poolId: number | null, it: any) => {
    if (it.gameId || it.recipe) {
        const { createHostedServer } = await import('../hostedServers');
        const { loadRecipe, recipeLibraryEntry } = await import('../recipes');
        const { importFromLibrary } = await import('../games');
        const { hostingConfig } = await import('../config');
        const { ownerPermissions } = await import('../accounts');
        const recipe = it.recipe ? await loadRecipe(String(it.recipe)) : undefined;
        let gameId = it.gameId;
        if (recipe && !gameId) {
            const lib = recipeLibraryEntry(recipe)!;
            gameId = one<{ id: number }>('SELECT id FROM games WHERE uuid = ?', lib.uuid)?.id ?? importFromLibrary(hostingConfig.eggsDir, lib.file);
        }
        const out = await createHostedServer(owner, {
            name: it.name ?? recipe?.name ?? 'Server', gameId, recipe, memory: Number(it.memory), disk: Number(it.disk), cpu: Number(it.cpu ?? 0),
            environment: it.environment, externalId: it.externalId, startOnCompletion: !!it.startOnCompletion, poolId,
        }, { isAdmin: false });
        const admin = txCore.adminStore.getAdminByName(owner.username) as any;
        if (admin?.servers) await txCore.adminStore.setAdminServerPerms(owner.username, out.instance.id, ownerPermissions()).catch(() => { });
        return { kind: 'server', id: out.hosted.id, uuid: out.hosted.uuid, gmId: out.instance.id };
    }
    const { installApp } = await import('@routes/gmadmin/apps');
    const out = await installApp({
        storeId: it.storeId, ownAppId: it.ownAppId, recipeId: it.appRecipe, name: it.name, memory: it.memory, disk: it.disk, env: it.env,
        recipe: it.recipeSettings, poolId,
    }, { me: owner, isHost: false, log: () => { } });
    return { kind: 'app', uuid: (out as any).id, job: (out as any).job };
};

/**
 * Extra pools, test pool requests and transfers for the host (Host area) and billing systems (application API).
 * Pools are given with POST /users/:id/pools; with make: [...] the servers and apps in it are made in the same call
 * (all checked first: if one doesn't fit, nothing is made).
 */
export const addPoolRoutes = (r: Router) => {
    const listOf = (ctx: Koa.Context) => {
        const user = userOr404(ctx.params.id);
        return { main: poolPublicOf(user), pools: extraPoolsOf(user.id).map(poolPublic) };
    };
    r.get('/accounts/:id/pools', handle(listOf));
    r.get('/users/:id/pools', handle(listOf));
    const give = async (ctx: Koa.Context) => {
        const user = userOr404(ctx.params.id);
        const b = body(ctx);
        const make: any[] = Array.isArray(b.make) ? b.make : [];
        if (make.length) {
            //everything must fit in the new pool before anything is made
            const need = await sizeOfMake(make);
            const size = { memory: b.memory ?? null, disk: b.disk ?? null, servers: b.servers ?? null };
            if (size.servers !== null && size.servers !== undefined && need.items > Number(size.servers)) throw new UserError(`The pool has room for ${size.servers} servers and apps; make has ${need.items}.`);
            if (size.disk !== null && size.disk !== undefined && need.disk > Number(size.disk)) throw new UserError(`What make has needs ${need.disk} MB of storage; the pool has ${size.disk}.`);
            if (size.memory !== null && size.memory !== undefined && need.memory > Number(size.memory)) throw new UserError(`What make has needs ${need.memory} MB of RAM; the pool has ${size.memory}.`);
        }
        const pool = givePool(user, b, { userId: user.id });
        const made: any[] = [];
        try {
            for (const it of make) made.push(await makeOne(user, pool.id, it));
        } catch (error) {
            //nothing half-made: what was made goes, and the pool too
            await endPool(pool, 'making what was in it failed').catch(() => { });
            throw error;
        }
        return { pool: poolPublic(getExtraPool(pool.id)!), made };
    };
    r.post('/accounts/:id/pools', handle(give));
    r.post('/users/:id/pools', handle(give));
    r.get('/pools/external/:externalId', handle((ctx) => {
        const p = one<any>('SELECT * FROM pools WHERE external_id = ?', ctx.params.externalId);
        if (!p) throw new UserError('No such pool.');
        return poolPublic(p);
    }));
    r.get('/pools/:id', handle((ctx) => poolPublic(poolOr404(ctx.params.id))));
    r.patch('/pools/:id', handle((ctx) => poolPublic(changePool(poolOr404(ctx.params.id), body(ctx)))));
    r.delete('/pools/:id', handle(async (ctx) => {
        await endPool(poolOr404(ctx.params.id), 'ended by the host');
        return { success: true };
    }));
    /** POST /users/:id/pools/:poolId/make: more servers and apps in a pool that exists (main: poolId "main") */
    r.post('/users/:id/pools/:poolId/make', handle(async (ctx) => {
        const user = userOr404(ctx.params.id);
        const poolId = ctx.params.poolId === 'main' ? null : poolOr404(ctx.params.poolId).id;
        const make: any[] = Array.isArray(body(ctx).make) ? body(ctx).make : [];
        const need = await sizeOfMake(make);
        const lim = withPool(user, poolId);
        const used = getPoolUsage(user.id, 0, 0, poolId);
        if (lim.limit_servers !== null && used.items + need.items > lim.limit_servers) throw new UserError('Not enough room for that many servers and apps.');
        if (lim.limit_disk !== null && used.disk + need.disk > lim.limit_disk) throw new UserError('Not enough storage for that.');
        const made: any[] = [];
        for (const it of make) made.push(await makeOne(user, poolId, it));
        return { made };
    }));

    //MARK: Test pool requests
    r.get('/test-requests', handle(() => ({
        waiting: waitingTestRequests(),
        now: all<any>('SELECT * FROM pools WHERE kind = \'test\' ORDER BY ends_at').map((p) => ({ ...poolPublic(p), account: one<{ username: string }>('SELECT username FROM users WHERE id = ?', p.user_id)?.username })),
    })));
    r.post('/test-requests/:id', handle(async (ctx) => {
        const b = body(ctx);
        const decision = b.decision === 'decline' ? 'decline' : 'accept';
        const pool = await decideTestRequest(Number(ctx.params.id), decision, b.change ?? null);
        return { success: true, pool: pool ? poolPublic(pool) : null, request: testRequestPublic(one('SELECT * FROM test_requests WHERE id = ?', Number(ctx.params.id))) };
    }));

    //MARK: Transfers by the host or the API: at once, no accepting
    r.post('/pools/:id/transfer', handle(async (ctx) => {
        const p = poolOr404(ctx.params.id);
        const from = userOr404(p.user_id);
        return startTransfer(from, { kind: 'pool', id: p.id, to: String(body(ctx).to ?? ''), keepAdmin: !!body(ctx).keepAdmin }, { byHost: true });
    }));
    r.post('/users/:id/pool/transfer', handle(async (ctx) => {
        const from = userOr404(ctx.params.id);
        return startTransfer(from, { kind: 'main', to: String(body(ctx).to ?? ''), keepAdmin: !!body(ctx).keepAdmin }, { byHost: true });
    }));
    const transferItem = (kind: 'server' | 'app') => handle(async (ctx) => {
        const row = kind === 'server'
            ? one<any>('SELECT * FROM servers WHERE id = ? OR uuid = ? OR gm_server_id = ?', Number(ctx.params.id) || -1, String(ctx.params.id), String(ctx.params.id))
            : one<any>('SELECT * FROM apps WHERE id = ? OR uuid = ?', Number(ctx.params.id) || -1, String(ctx.params.id));
        if (!row) throw new UserError(`No such ${kind}.`);
        const b = body(ctx);
        return startTransfer(userOr404(row.owner_id), {
            kind, id: row.id, to: String(b.to ?? ''), intoPoolId: b.intoPoolId ?? null, keepAdmin: !!b.keepAdmin,
        }, { byHost: true });
    });
    r.post('/servers/:id/transfer', transferItem('server'));
    r.post('/apps/:id/transfer', transferItem('app'));

    /** POST /apps: an app for an account, in one of its pools: {userId, poolId?, storeId | ownAppId | appRecipe, name, memory?, disk?} */
    r.post('/apps', handle(async (ctx) => {
        const b = body(ctx);
        const user = userOr404(b.userId);
        const poolId = b.poolId === undefined || b.poolId === null ? null : poolOr404(b.poolId).id;
        return makeOne(user, poolId, b);
    }));
};
