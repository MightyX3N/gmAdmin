import { emailReady } from '../email';
import type Router from '@koa/router';
import type Koa from 'koa';
import { all, one, run } from '../db';
import { UserError, type UserRow } from '../servers';
import { handle } from './client';
import {
    addCredits, balanceOf, changePlan, creditSettings, deletePlan, endSubscription, freeSettings, getPlan, getSub, listPlans,
    PERIODS, planPublic, saveCreditSettings, saveFreeSettings, savePlan, saveSchedule, subscribe, subsOf, syncOwnerPerms,
    type Period, type ScheduleRow,
} from '../billing';
import { givePlanUntil, pluginPlaces } from '../payments';

const body = (ctx: Koa.Context) => (ctx.request.body ?? {}) as any;
const userOr404 = (id: unknown) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(id));
    if (!u) throw new UserError('No such account.');
    return u;
};

const scheduleTarget = (target: string) => {
    if (target === 'all') return 'Every account';
    if (target.startsWith('plan:')) return `Accounts on ${getPlan(Number(target.slice(5)))?.name ?? 'a removed plan'}`;
    return one<{ username: string }>('SELECT username FROM users WHERE id = ?', Number(target.slice(5)))?.username ?? 'a removed account';
};

/**
 * The host's plans, credits and free servers (Host area). Served for the panel (/hosting) and the
 * application API (/api/application), so a shop can give credits and plans too.
 */
export const addBillingRoutes = (r: Router) => {
    //MARK: Plans
    r.get('/plans', handle(() => ({
        plans: listPlans().map(planPublic),
        groups: all<{ id: number, name: string }>('SELECT id, name FROM node_groups ORDER BY id'),
        games: all<{ id: number, name: string }>('SELECT id, name FROM games WHERE enabled = 1 ORDER BY name COLLATE NOCASE'),
        rates: creditSettings().rates,
        name: creditSettings().name,
    })));
    r.post('/plans', handle((ctx) => planPublic(getPlan(savePlan(null, body(ctx)))!)));
    r.put('/plans/:id', handle(async (ctx) => {
        const id = savePlan(Number(ctx.params.id), body(ctx));
        //locked or not may have changed: everyone on it gets what it allows
        for (const s of all<{ id: number }>('SELECT id FROM subscriptions WHERE plan_id = ?', id)) await syncOwnerPerms(s.id);
        return planPublic(getPlan(id)!);
    }));
    r.post('/plans/:id/move', handle((ctx) => {
        const list = listPlans();
        const i = list.findIndex((p) => p.id === Number(ctx.params.id));
        const j = i + (body(ctx).up ? -1 : 1);
        if (i < 0 || j < 0 || j >= list.length) return { success: true };
        [list[i], list[j]] = [list[j], list[i]];
        list.forEach((p, n) => run('UPDATE plans SET sort = ? WHERE id = ?', n, p.id));
        return { success: true };
    }));
    r.delete('/plans/:id', handle((ctx) => {
        deletePlan(Number(ctx.params.id));
        return { success: true };
    }));

    //MARK: Credits & payments
    r.get('/credits', handle(() => ({
        settings: creditSettings(),
        unmatched: all<any>('SELECT * FROM payments_unmatched WHERE status = \'open\' ORDER BY created_at DESC LIMIT 200').map((p) => ({
            id: p.id, source: p.source, from: p.from_name, contact: p.contact, paid: p.paid, reason: p.reason, at: p.created_at,
            gives: JSON.parse(p.gives || '{}'),
        })),
        schedules: all<ScheduleRow>('SELECT * FROM credit_schedules ORDER BY id').map((s) => ({
            id: s.id, target: s.target, who: scheduleTarget(s.target), amount: s.amount, every: s.every, next: s.next_at,
        })),
        //payment extensions and their settings pages
        extensions: pluginPlaces('credits'),
        plans: listPlans().map((p) => ({ id: p.id, name: p.name })),
        accounts: all<{ id: number, username: string }>('SELECT id, username FROM users ORDER BY username COLLATE NOCASE'),
    })));
    r.put('/credits/settings', handle((ctx) => saveCreditSettings(body(ctx))));
    r.post('/credits/schedules', handle((ctx) => {
        saveSchedule(null, body(ctx));
        return { success: true };
    }));
    r.put('/credits/schedules/:id', handle((ctx) => {
        saveSchedule(Number(ctx.params.id), body(ctx));
        return { success: true };
    }));
    r.delete('/credits/schedules/:id', handle((ctx) => {
        run('DELETE FROM credit_schedules WHERE id = ?', Number(ctx.params.id));
        return { success: true };
    }));
    /** An unmatched payment goes to an account after all (what it would have given) */
    r.post('/credits/unmatched/:id/give', handle(async (ctx) => {
        const p = one<any>('SELECT * FROM payments_unmatched WHERE id = ? AND status = \'open\'', Number(ctx.params.id));
        if (!p) throw new UserError('That payment was already handled.');
        const user = userOr404(body(ctx).userId);
        const gives = JSON.parse(p.gives || '{}');
        const credits = Number(body(ctx).credits ?? gives.credits ?? 0);
        if (!Number.isInteger(credits) || credits < 0) throw new UserError('Give a whole number of credits.');
        if (gives.planId && gives.until) givePlanUntil(user, gives.planId, gives.until, gives.ref ?? `unmatched:${p.id}`, p.source);
        if (credits > 0) addCredits(user.id, credits, 'paid', `${p.paid} (${p.source}, matched by the host)`, p.ref ? `${p.ref}` : null);
        run('UPDATE payments_unmatched SET status = \'given\' WHERE id = ?', p.id);
        return { success: true };
    }));
    r.post('/credits/unmatched/:id/ignore', handle((ctx) => {
        run('UPDATE payments_unmatched SET status = \'ignored\' WHERE id = ?', Number(ctx.params.id));
        return { success: true };
    }));

    //MARK: An account's credits and plans
    r.get('/accounts/:id/billing', handle((ctx) => {
        const user = userOr404(ctx.params.id);
        return {
            credits: balanceOf(user.id),
            subs: subsOf(user.id).map((s) => ({ id: s.id, plan: getPlan(s.plan_id)?.name, period: s.period, status: s.status, paidUntil: s.paid_until })),
        };
    }));
    /** Give (or with a negative amount take) credits: given ones unless kind is paid (a shop selling them) */
    r.post('/accounts/:id/credits', handle((ctx) => {
        const user = userOr404(ctx.params.id);
        const b = body(ctx);
        const kind = b.kind === 'paid' ? 'paid' : 'given';
        const ok = addCredits(user.id, Number(b.amount), kind, String(b.what ?? (kind === 'paid' ? 'Bought credits' : Number(b.amount) < 0 ? 'Taken away by the host' : 'Credits from the host')).slice(0, 120), b.ref ? String(b.ref) : null);
        return { success: true, duplicate: !ok, credits: balanceOf(user.id) };
    }));
    /** Give an account a plan: free from the host, or paid with its credits (period) */
    r.post('/accounts/:id/plans', handle((ctx) => {
        const user = userOr404(ctx.params.id);
        const b = body(ctx);
        const plan = getPlan(Number(b.planId));
        if (!plan) throw new UserError('No such plan.');
        const sub = b.period && PERIODS.includes(b.period)
            ? subscribe(user, plan, { period: b.period as Period, source: 'credits' })
            : subscribe(user, plan, { source: 'host' });
        return { success: true, id: sub.id };
    }));
    r.post('/subscriptions/:id/change', handle(async (ctx) => {
        const sub = getSub(Number(ctx.params.id));
        if (!sub) throw new UserError('No such plan.');
        const plan = getPlan(Number(body(ctx).planId));
        if (!plan) throw new UserError('No such plan.');
        await changePlan(sub, plan, body(ctx).period, true);
        return { success: true };
    }));
    r.delete('/subscriptions/:id', handle(async (ctx) => {
        const sub = getSub(Number(ctx.params.id));
        if (!sub) throw new UserError('No such plan.');
        await endSubscription(sub, 'Ended by the host');
        return { success: true };
    }));

    //MARK: Free servers
    r.get('/free', handle(() => ({
        settings: freeSettings(),
        //"Email checked" needs gmAdmin to be able to send the link
        emailReady: emailReady(),
        plans: listPlans().map((p) => ({ id: p.id, name: p.name, gives: planPublic(p).gives, locked: !!p.locked })),
        games: all<{ id: number, name: string }>('SELECT id, name FROM games WHERE enabled = 1 ORDER BY name COLLATE NOCASE'),
    })));
    r.put('/free', handle(async (ctx) => {
        const out = saveFreeSettings(body(ctx));
        //"Locked" is the free plan's own setting
        const b = body(ctx);
        if (b.locked !== undefined && out.planId) {
            run('UPDATE plans SET locked = ? WHERE id = ?', b.locked ? 1 : 0, out.planId);
            for (const s of all<{ id: number }>('SELECT id FROM subscriptions WHERE plan_id = ?', out.planId)) await syncOwnerPerms(s.id);
        }
        return out;
    }));
};
