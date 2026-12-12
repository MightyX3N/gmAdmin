/**
 * Host area: the shop (products, ways to pay, orders, plans that renew, coupons), accounts' pools (given by the host,
 * their ports and own IP), and a node's IPs. The application API (API keys) has the same routes, for billing systems
 * and scripts.
 */
import type Router from '@koa/router';
import type Koa from 'koa';
import { all, one, run } from '../db';
import { startTransfer } from '../transfers';
import { UserError, type UserRow } from '../servers';
import { handle } from './client';
import {
    changePool, endPool, getPool, givePorts, givePool, nodeIps, poolPorts, poolPublic, poolsOfUser, saveNodeIp, setOwnIp, takeBackFreePorts,
} from '../nodePools';
import {
    cancelPlan, deleteProduct, gateways, getProduct, getSub, listCoupons, listProducts, moveProduct, money, orderPublic, ordersOf, productPublic,
    refundOrder, saveCoupon, saveProduct, saveShopSettings, shopSettings, stopCoupon, subPublic, walletMove, balanceOf, walletHistory, type SubRow,
} from '../shop';
import { payPublic, savePaySettings } from '../shopGateways';

const body = (ctx: Koa.Context) => (ctx.request.body ?? {}) as any;
const userOr404 = (id: unknown) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(id));
    if (!u) throw new UserError('No such account.');
    return u;
};
const poolOr404 = (id: unknown) => {
    const p = getPool(Number(id));
    if (!p) throw new UserError('No such pool.');
    return p;
};
const nodeOr404 = (id: unknown) => {
    const n = one<any>('SELECT * FROM nodes WHERE id = ?', Number(id));
    if (!n) throw new UserError('No such node.');
    return n;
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
            const { appStartSize } = await import('../nodePools');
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
export const makeOne = async (owner: UserRow, poolId: number | null, it: any) => {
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

export const addShopRoutes = (r: Router) => {
    //MARK: The shop
    const shopOut = () => ({
        settings: shopSettings(),
        pay: payPublic(),
        gateways: gateways().map((g) => ({ id: g.id, name: g.name, from: g.from, takes: g.takes, ready: g.ready() })),
        products: listProducts().map((p) => productPublic(p)),
        nodes: all<{ id: number, name: string, local: number }>('SELECT id, name, local FROM nodes ORDER BY local DESC, name COLLATE NOCASE').map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name })),
    });
    r.get('/shop', handle(shopOut));
    r.put('/shop/settings', handle((ctx) => { saveShopSettings(body(ctx)); return shopOut(); }));
    r.put('/shop/pay', handle(async (ctx) => { await savePaySettings(body(ctx)); return shopOut(); }));
    r.get('/shop/products/:id', handle((ctx) => {
        const p = getProduct(Number(ctx.params.id));
        if (!p) throw new UserError('No such plan.');
        return productPublic(p);
    }));
    r.post('/shop/products', handle((ctx) => productPublic(saveProduct(null, body(ctx)))));
    r.put('/shop/products/:id', handle((ctx) => productPublic(saveProduct(Number(ctx.params.id), body(ctx)))));
    r.post('/shop/products/:id/move', handle((ctx) => { moveProduct(Number(ctx.params.id), !!body(ctx).up); return shopOut(); }));
    r.delete('/shop/products/:id', handle((ctx) => { deleteProduct(Number(ctx.params.id)); return { success: true }; }));
    r.get('/shop/orders', handle((ctx) => ({
        orders: ordersOf(null, 200, String(ctx.query.status ?? '')).map(orderPublic),
        subs: all<SubRow & { username: string }>('SELECT s.*, u.username FROM shop_subs s JOIN users u ON u.id = s.user_id WHERE s.status != \'ended\' ORDER BY s.id DESC LIMIT 300')
            .map((s) => ({ ...subPublic(s), user: s.username })),
    })));
    r.post('/shop/orders/:id/refund', handle(async (ctx) => { await refundOrder(Number(ctx.params.id)); return { success: true }; }));
    r.post('/shop/subs/:id/cancel', handle(async (ctx) => {
        if (!getSub(Number(ctx.params.id))) throw new UserError('No such plan.');
        await cancelPlan(null, Number(ctx.params.id));
        return { success: true };
    }));
    //what a product can be limited to: games, apps, and groups (every game of a kind)
    r.get('/shop/run-choices', handle(async () => {
        const games = all<{ id: number, name: string, category: string }>('SELECT id, name, category FROM games ORDER BY name COLLATE NOCASE');
        const groups = [...new Set(games.map((g) => String(g.category || '').trim()).filter(Boolean))];
        const apps = all<{ store_id: string }>('SELECT store_id FROM app_store WHERE for_accounts = 1 ORDER BY store_id');
        const { onlyLabel } = await import('../shop');
        return {
            choices: [
                ...groups.map((g) => ({ key: `group:${g.toLowerCase()}`, label: onlyLabel(`group:${g.toLowerCase()}`).replace(/^every/, 'Every') })),
                ...games.map((g) => ({ key: `game:${g.id}`, label: g.name })),
                ...apps.map((a) => ({ key: `app:${a.store_id}`, label: `${a.store_id} (app)` })),
            ],
        };
    }));
    r.get('/shop/coupons', handle(() => ({ coupons: listCoupons().map((c) => ({ ...c, offText: c.percent ? `${c.percent} %` : money(c.amount) })) })));
    r.post('/shop/coupons', handle((ctx) => { saveCoupon(body(ctx)); return { success: true }; }));
    r.delete('/shop/coupons/:id', handle((ctx) => { stopCoupon(Number(ctx.params.id)); return { success: true }; }));

    //MARK: An account's wallet and plans (Host area → Accounts → Billing)
    const billingOf = (ctx: Koa.Context) => {
        const u = userOr404(ctx.params.id);
        return {
            credits: balanceOf(u.id), creditsOn: shopSettings().credits.on, creditsName: shopSettings().credits.name, history: walletHistory(u.id),
            subs: all<SubRow>('SELECT * FROM shop_subs WHERE user_id = ? AND status != \'ended\' ORDER BY id', u.id).map(subPublic),
            orders: ordersOf(u.id, 50).map(orderPublic),
        };
    };
    r.get('/accounts/:id/billing', handle(billingOf));
    r.get('/users/:id/billing', handle(billingOf));
    const credits = (ctx: Koa.Context) => {
        const u = userOr404(ctx.params.id);
        const amount = Math.round(Number(body(ctx).amount));
        if (!amount) throw new UserError('How many?');
        if (amount < 0 && balanceOf(u.id) + amount < 0) throw new UserError('They don\'t have that many.');
        walletMove(u.id, amount, amount > 0 ? 'given' : 'taken', String(body(ctx).what ?? (amount > 0 ? 'Given by the host' : 'Taken by the host')).slice(0, 120));
        (ctx as any).admin?.logAction?.(`${amount > 0 ? 'Gave' : 'Took'} ${Math.abs(amount)} credits ${amount > 0 ? 'to' : 'from'} ${u.username}.`);
        return { credits: balanceOf(u.id) };
    };
    r.post('/accounts/:id/credits', handle(credits));
    r.post('/users/:id/credits', handle(credits));

    //MARK: Pools
    const listOf = (ctx: Koa.Context) => ({ pools: poolsOfUser(userOr404(ctx.params.id).id).map(poolPublic) });
    r.get('/accounts/:id/pools', handle(listOf));
    r.get('/users/:id/pools', handle(listOf));
    //with make: [...] the servers and apps in it are made in the same call (all checked first: if one doesn't fit, nothing is made)
    const give = async (ctx: Koa.Context) => {
        const u = userOr404(ctx.params.id);
        const b = body(ctx);
        const make = Array.isArray(b.make) ? b.make : [];
        if (make.length) {
            const need = await sizeOfMake(make);
            for (const [k, v] of [['memory', need.memory], ['disk', need.disk]] as const) {
                if (b[k] !== undefined && b[k] !== null && Number(b[k]) < v) throw new UserError(`What it makes needs ${v} MB of ${k === 'memory' ? 'memory' : 'disk'}; the pool has ${b[k]}.`);
            }
        }
        const p = givePool(u, b);
        (ctx as any).admin?.logAction?.(`Gave ${u.username} a pool (${p.label}).`);
        const made = [];
        for (const it of make) made.push(await makeOne(u, p.id, it));
        return { ...poolPublic(getPool(p.id)!), made };
    };
    r.post('/accounts/:id/pools', handle(give));
    r.post('/users/:id/pools', handle(give));
    r.get('/pools/:id', handle((ctx) => {
        const p = poolOr404(ctx.params.id);
        const owner = one<{ id: number, username: string }>('SELECT id, username FROM users WHERE id = ?', p.user_id);
        return { ...poolPublic(p), ports: poolPorts(p), owner, fromPlan: p.product_id ? one<{ ports: number | null }>('SELECT ports FROM products WHERE id = ?', p.product_id)?.ports ?? null : null };
    }));
    r.patch('/pools/:id', handle((ctx) => poolPublic(changePool(poolOr404(ctx.params.id), body(ctx)))));
    r.delete('/pools/:id', handle(async (ctx) => {
        await endPool(poolOr404(ctx.params.id), 'ended by the host');
        return { success: true };
    }));
    r.post('/pools/:id/ports', handle((ctx) => {
        const p = poolOr404(ctx.params.id);
        const b = body(ctx);
        const ports = Array.isArray(b.ports) ? b.ports.map(Number).filter((x: number) => x > 0) : String(b.ports ?? '').split(/[\s,]+/).map(Number).filter((x) => x > 0);
        const given = givePorts(p, ports.length ? { ports } : { count: Number(b.count) });
        return { given, ports: poolPorts(getPool(p.id)!) };
    }));
    r.delete('/pools/:id/ports/free', handle((ctx) => {
        const p = poolOr404(ctx.params.id);
        return { back: takeBackFreePorts(p), ports: poolPorts(getPool(p.id)!) };
    }));
    r.put('/pools/:id/own-ip', handle((ctx) => {
        const p = poolOr404(ctx.params.id);
        setOwnIp(p, body(ctx).ip ? String(body(ctx).ip) : null);
        return { ...poolPublic(getPool(p.id)!), ports: poolPorts(getPool(p.id)!) };
    }));

    //MARK: A node's IPs (alias, can be given whole)
    r.get('/nodes/:id/ips', handle(async (ctx) => {
        const n = nodeOr404(ctx.params.id);
        const { machineIpsOf } = await import('../nodePools');
        return { ips: nodeIps(n, await machineIpsOf(n)) };
    }));
    r.put('/nodes/:id/ips', handle(async (ctx) => {
        const n = nodeOr404(ctx.params.id);
        const b = body(ctx);
        if (!b.ip) throw new UserError('Which IP?');
        saveNodeIp(n.id, String(b.ip), { alias: b.alias, whole: b.whole });
        const { machineIpsOf } = await import('../nodePools');
        return { ips: nodeIps(n, await machineIpsOf(n)) };
    }));

    //MARK: Moving a pool to another node (the host may move any pool, also where its plan isn't sold)
    r.get('/pools/:id/location', handle(async (ctx) => {
        const { locationChoices, poolMoveState } = await import('../moving');
        const p = poolOr404(ctx.params.id);
        const owner = one<{ id: number, username: string }>('SELECT id, username FROM users WHERE id = ?', p.user_id);
        return { pool: poolPublic(p), owner, ...locationChoices(p), move: poolMoveState(p) };
    }));
    r.post('/pools/:id/move', handle(async (ctx) => {
        const { movePool } = await import('../moving');
        return movePool(poolOr404(ctx.params.id), Number(body(ctx).nodeId), { ip: ctx.ip });
    }));

    //MARK: Transfers by the host or the API: at once, no accepting
    r.post('/pools/:id/transfer', handle(async (ctx) => {
        const p = poolOr404(ctx.params.id);
        return startTransfer(userOr404(p.user_id), { kind: 'pool', id: p.id, to: String(body(ctx).to ?? ''), keepAdmin: !!body(ctx).keepAdmin }, { byHost: true });
    }));
    const transferItem = (kind: 'server' | 'app') => handle(async (ctx) => {
        const row = kind === 'server'
            ? one<any>('SELECT * FROM servers WHERE id = ? OR uuid = ? OR gm_server_id = ?', Number(ctx.params.id) || -1, String(ctx.params.id), String(ctx.params.id))
            : one<any>('SELECT * FROM apps WHERE id = ? OR uuid = ?', Number(ctx.params.id) || -1, String(ctx.params.id));
        if (!row) throw new UserError(`No such ${kind}.`);
        const b = body(ctx);
        return startTransfer(userOr404(row.owner_id), { kind, id: row.id, to: String(b.to ?? ''), intoPoolId: b.intoPoolId ?? null, keepAdmin: !!b.keepAdmin }, { byHost: true });
    });
    r.post('/servers/:id/transfer', transferItem('server'));
    r.post('/apps/:id/transfer', transferItem('app'));

    /** POST /apps: an app for an account, in one of its pools: {userId, poolId, storeId | ownAppId | appRecipe, name, memory?, disk?} */
    r.post('/apps', handle(async (ctx) => {
        const b = body(ctx);
        return makeOne(userOr404(b.userId), poolOr404(b.poolId).id, b);
    }));

    //MARK: Payments an extension couldn't match to an account
    r.get('/shop/unmatched', handle(() => ({
        payments: all<any>('SELECT * FROM payments_unmatched WHERE status = \'open\' ORDER BY id DESC LIMIT 200').map((p) => ({
            id: p.id, source: p.source, from: p.from_name, contact: p.contact, paid: p.paid, reason: p.reason, gives: JSON.parse(p.gives || '{}'), at: p.created_at,
        })),
    })));
    r.post('/shop/unmatched/:id', handle((ctx) => {
        const p = one<any>('SELECT * FROM payments_unmatched WHERE id = ? AND status = \'open\'', Number(ctx.params.id));
        if (!p) throw new UserError('No such payment.');
        const b = body(ctx);
        if (b.account) {
            const u = one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', String(b.account), String(b.account));
            if (!u) throw new UserError('No account has that name or email.');
            const gives = JSON.parse(p.gives || '{}');
            const n = Math.round(Number(b.credits ?? gives.credits ?? 0));
            if (n > 0) walletMove(u.id, n, 'bought', `${p.source}: ${p.paid || 'payment'}`, p.ref ?? null);
        }
        run('UPDATE payments_unmatched SET status = ? WHERE id = ?', b.account ? 'given' : 'dismissed', p.id);
        return { success: true };
    }));
};
