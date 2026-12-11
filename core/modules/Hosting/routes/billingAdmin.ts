import { emailReady } from '../email';
import type Router from '@koa/router';
import type Koa from 'koa';
import { all, one, run } from '../db';
import { UserError, type UserRow } from '../servers';
import { handle } from './client';
import { freeSettings, PERIODS, saveFreeSettings } from '../billing';
import {
    chooseTier, classPublic, deleteClass, deleteTier, getTier, giveClass, listClasses, listTiers, moveTier, poolPublicOf, pricing,
    saveClass, savePricing, saveTier, setOwnSize, tierPublic,
} from '../pools';
import { billingSystem, pluginPlaces } from '../payments';
import { defaultCurrency } from '../currency';
import { domainPublic, domainsFor } from '../domains';
import { hostingUserFor } from '../accounts';
import {
    balanceOfAsync, billingEvent, billingOf, findForPayment, giveCredits, installPaymenter, installProgress, paymenterOn, paymenterPublic,
    stopPaymenter, syncProducts, syncSoon,
} from '../paymenter';
import { addPoolRoutes } from './poolsAdmin';

const body = (ctx: Koa.Context) => (ctx.request.body ?? {}) as any;
const userOr404 = (id: unknown) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(id));
    if (!u) throw new UserError('No such account.');
    return u;
};

/**
 * The host's plans, credits and free servers (Host area). Served for the panel (/hosting) and the
 * application API (/api/application), so a shop can give credits and plans too.
 */
export const addBillingRoutes = (r: Router) => {
    addPoolRoutes(r);
    //MARK: Pricing: how accounts pay for their pool, the tiers of the upgrade path, node classes
    const pricingOut = () => {
        const tiers = listTiers();
        return {
            pricing: pricing(),
            tiers: tiers.map((t, i) => tierPublic(t, i)),
            classes: listClasses().map((c) => classPublic(c)),
            name: 'credits',
            //who charges the prices (Paymenter, or an extension), and its rate
            billing: billingSystem(),
            periods: PERIODS,
        };
    };
    r.get('/pricing', handle(pricingOut));
    r.put('/pricing', handle((ctx) => {
        savePricing(body(ctx));
        syncSoon();
        return pricingOut();
    }));
    r.post('/tiers', handle((ctx) => {
        const id = saveTier(null, body(ctx));
        syncSoon();
        return tierPublic(getTier(id)!);
    }));
    r.put('/tiers/:id', handle(async (ctx) => {
        const id = saveTier(Number(ctx.params.id), body(ctx));
        syncSoon();
        return tierPublic(getTier(id)!);
    }));
    r.post('/tiers/:id/move', handle((ctx) => {
        moveTier(Number(ctx.params.id), !!body(ctx).up);
        syncSoon();
        return { success: true };
    }));
    r.delete('/tiers/:id', handle((ctx) => {
        deleteTier(Number(ctx.params.id));
        syncSoon();
        return { success: true };
    }));
    r.post('/classes', handle((ctx) => {
        const id = saveClass(null, body(ctx));
        syncSoon();
        return classPublic(listClasses().find((c) => c.id === id)!);
    }));
    r.put('/classes/:id', handle((ctx) => {
        const id = saveClass(Number(ctx.params.id), body(ctx));
        syncSoon();
        return classPublic(listClasses().find((c) => c.id === id)!);
    }));
    r.post('/classes/:id/move', handle((ctx) => {
        const list = listClasses();
        const i = list.findIndex((c) => c.id === Number(ctx.params.id));
        const j = i + (body(ctx).up ? -1 : 1);
        if (i >= 0 && j >= 0 && j < list.length) {
            [list[i], list[j]] = [list[j], list[i]];
            list.forEach((c, n) => run('UPDATE node_groups SET sort = ? WHERE id = ?', n, c.id));
        }
        return { success: true };
    }));
    r.delete('/classes/:id', handle((ctx) => {
        deleteClass(Number(ctx.params.id));
        syncSoon();
        return { success: true };
    }));

    //MARK: Payments: paid hosting through Paymenter (or the API, or an extension)
    r.get('/payments', handle(async (ctx) => ({
        ...(await paymenterPublic()),
        //payment extensions with a page of their own
        extensions: pluginPlaces('credits'),
        currencies: (Intl as any).supportedValuesOf('currency') as string[],
        defaultCurrency: defaultCurrency(),
        nodes: all<{ id: number, name: string, local: number }>('SELECT id, name, local FROM nodes ORDER BY local DESC, name COLLATE NOCASE').map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name })),
        domains: domainsFor({ isHost: true, planIds: [] }).map((x) => ({ id: x.id, base: domainPublic(x).base })),
        email: (() => {
            const e = hostingUserFor(ctx.admin.name, true).email;
            return e && !e.endsWith('.gmadmin') ? e : null;
        })(),
    })));
    r.post('/payments/paymenter', handle(async (ctx) => {
        const b = body(ctx);
        const me = hostingUserFor(ctx.admin.name, true);
        return installPaymenter(me, {
            nodeId: b.nodeId ? Number(b.nodeId) : undefined, domainName: b.domainName ?? null, currency: String(b.currency ?? ''), rate: Number(b.rate),
            adminEmail: String(b.adminEmail ?? ''), adminPassword: String(b.adminPassword ?? ''), kofi: b.kofi !== false, copy: b.copy !== false,
        });
    }));
    r.get('/payments/paymenter/progress', handle(() => installProgress()));
    r.post('/payments/paymenter/sync', handle(async () => syncProducts()));
    r.post('/payments/paymenter/stop', handle(async (ctx) => {
        await stopPaymenter(hostingUserFor(ctx.admin.name, true));
        return { success: true };
    }));
    //Paymenter's gmAdmin extension (with gmAdmin's application API key): what was bought there
    r.post('/billing/event', handle(async (ctx) => billingEvent(body(ctx))));
    r.post('/billing/find', handle(async (ctx) => findForPayment(body(ctx))));

    //MARK: An account's credits and pool
    r.get('/accounts/:id/billing', handle(async (ctx) => {
        const user = userOr404(ctx.params.id);
        return {
            billing: await billingOf(user),
            pool: poolPublicOf(user),
            classes: listClasses().map((c) => classPublic(c, user)),
            tiers: listTiers().map((t) => ({ id: t.id, name: t.name })),
            mode: pricing().mode,
        };
    }));
    /** Give (or with a negative amount take) credits: kept by Paymenter */
    r.post('/accounts/:id/credits', handle(async (ctx) => {
        const user = userOr404(ctx.params.id);
        const b = body(ctx);
        const amount = Number(b.amount);
        if (!Number.isInteger(amount) || !amount) throw new UserError('Give a whole number of credits.');
        if (!paymenterOn()) throw new UserError('Credits are kept by Paymenter: install it first (Host area → Payments).');
        await giveCredits(user, amount, String(b.what ?? (amount < 0 ? 'Taken away by the host' : 'Credits from the host')).slice(0, 120));
        return { success: true, credits: await balanceOfAsync(user) };
    }));
    /**
     * Set an account's pool: {tierId} a tier given by the host (nothing to pay; the first tier is where accounts
     * start), or {own: {memory, disk, cpu, ports, servers}} its own size
     */
    const setPool = handle(async (ctx) => {
        const user = userOr404(ctx.params.id);
        const b = body(ctx);
        if (b.own) {
            const num = (v: unknown, what: string) => {
                if (v === null || v === undefined || v === '') return null;
                const n = Number(v);
                if (!Number.isInteger(n) || n < 0) throw new UserError(`${what} must be a whole number.`);
                return n;
            };
            await setOwnSize(user, { memory: num(b.own.memory, 'RAM'), disk: num(b.own.disk, 'Storage'), cpu: num(b.own.cpu, 'CPU'), ports: num(b.own.ports, 'Ports'), servers: num(b.own.servers, 'Servers and apps') });
        } else if (b.tierId) {
            await chooseTier(user, Number(b.tierId), { byHost: true });
        } else if (b.free) {
            //back to the free pool (per unit)
            run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
            run('UPDATE users SET pool_kind = NULL WHERE id = ?', user.id);
        } else {
            throw new UserError('Pick a tier or set its own size.');
        }
        return { success: true, pool: poolPublicOf(userOr404(user.id)) };
    });
    r.put('/accounts/:id/pool', setPool);
    r.put('/users/:id/pool', setPool);
    /** Give an account a node class (free), or take it: {classId, on} */
    const setClasses = handle((ctx) => {
        const user = userOr404(ctx.params.id);
        const b = body(ctx);
        //{classId, on}, or {classIds: [...]}: exactly these given (the rest taken)
        if (Array.isArray(b.classIds)) {
            const want = b.classIds.map(Number);
            for (const c of listClasses()) giveClass(user, c.id, want.includes(c.id));
        } else {
            giveClass(user, Number(b.classId), !!b.on);
        }
        return { success: true };
    });
    r.put('/accounts/:id/classes', setClasses);
    r.put('/users/:id/classes', setClasses);

    //MARK: Free servers (the first tier)
    r.get('/free', handle(() => {
        const first = listTiers()[0];
        return {
            settings: freeSettings(),
            //"Email checked" needs gmAdmin to be able to send the link
            emailReady: emailReady(),
            first: first ? tierPublic(first, 0) : null,
            mode: pricing().mode,
        };
    }));
    r.put('/free', handle((ctx) => saveFreeSettings(body(ctx))));
};
