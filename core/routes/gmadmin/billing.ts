const modulename = 'WebServer:Billing';
import type { AuthedCtx, InitializedCtx } from '@modules/WebServer/ctxTypes';
import { hostingEnabled, hostingUserFor } from '@modules/Hosting/accounts';
import { all, one } from '@modules/Hosting/db';
import { getPoolUsage, UserError, type UserRow } from '@modules/Hosting/servers';
import {
    billingSummary, changePlan, creditSettings, freePlan, freeServerBlocked, freeSettings, freeTimeInfo, getPlan, getSub,
    listPlans, PERIODS, planGames, planGives, parsePrices, subLimits, subsOf, subUsage, balanceOf, type Period,
} from '@modules/Hosting/billing';
import {
    acceptShare, assertShareOwner, editShare, getShare, invite, ownersSharingCreate, removeShare, shareAllows, sharesOf,
} from '@modules/Hosting/shares';
import { checkEmailToken, emailOf, emailReady, sendCheckMail, setEmail } from '@modules/Hosting/email';

/** The hosting account of the admin making the request */
const meOf = (ctx: AuthedCtx) => hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);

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

/** Whose billing an account may look at: its own, or an owner's who shares "billing" with it */
const billingOwner = (ctx: AuthedCtx) => {
    const me = meOf(ctx);
    const ownerId = Number(ctx.query.owner ?? 0);
    if (!ownerId || ownerId === me.id) return me;
    const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', ownerId);
    if (!owner || !(ctx.admin.isFullAdmin || shareAllows(owner.id, me.id, 'billing'))) throw new UserError('You can\'t see that account\'s billing.');
    return owner;
};

/**
 * GET /gmadmin/billing?owner=: credits, what the account pays for, free time, history
 */
export const billingGet = wrap((ctx) => {
    const user = billingOwner(ctx);
    const me = meOf(ctx);
    return {
        ...billingSummary(user as any),
        account: { id: user.id, username: user.username, mine: user.id === me.id },
        //accounts whose billing this one may also see
        others: all<{ owner_id: number }>('SELECT owner_id FROM shares WHERE user_id = ? AND status = \'accepted\'', me.id)
            .filter((r) => shareAllows(r.owner_id, me.id, 'billing'))
            .map((r) => ({ id: r.owner_id, username: one<{ username: string }>('SELECT username FROM users WHERE id = ?', r.owner_id)?.username ?? '?' })),
        //plans it can change to
        plans: listPlans().filter((p) => p.self_pick && !p.free).map((p) => ({ id: p.id, name: p.name, prices: parsePrices(p), gives: planGives(p), whole: !!p.whole })),
        //payment extensions tell accounts how to pay
        hasEmail: !!emailOf(user),
        emailChecked: !!(user as any).email_checked,
        emailReady: emailReady(),
    };
});

/**
 * GET /gmadmin/plans?owner=: what the Add server page offers: plans to pay for, plans with room, a free server
 */
export const plansGet = wrap((ctx) => {
    const me = meOf(ctx);
    const owners = ownersSharingCreate(me.id);
    const ownerId = Number(ctx.query.owner ?? 0);
    const owner = ownerId && ownerId !== me.id ? owners.find((o) => o.id === ownerId) : me;
    if (!owner) throw new UserError('You can\'t make servers for that account.');
    const settings = creditSettings();
    const free = freeSettings();
    const fp = freePlan();
    const freeBlocked = fp ? freeServerBlocked(owner as any) : 'There are no free servers here.';
    return {
        name: settings.name,
        rates: settings.rates,
        credits: balanceOf(owner.id),
        //plans are in use: accounts pick one (the host can make servers without)
        inUse: listPlans().length > 0,
        isHost: ctx.admin.isFullAdmin,
        plans: listPlans().filter((p) => (p.self_pick || ctx.admin.isFullAdmin) && !p.free).map((p) => ({
            id: p.id, name: p.name, kind: p.kind, prices: parsePrices(p), gives: planGives(p), games: planGames(p), whole: !!p.whole, groupId: p.group_id,
            memory: p.memory, disk: p.disk, cpu: p.cpu, servers: p.servers, billed: p.billed, locked: !!p.locked,
        })),
        //plans the account has with room for another server
        withRoom: subsOf(owner.id).filter((s) => {
            const lim = subLimits(s);
            const used = subUsage(s.id);
            return s.period !== 'free' && (lim.servers === null || used.servers < lim.servers) && (lim.disk === null || used.disk < lim.disk);
        }).map((s) => {
            const p = getPlan(s.plan_id)!;
            const lim = subLimits(s);
            const used = subUsage(s.id);
            return {
                id: s.id, planId: p.id, name: p.name, kind: p.kind, period: s.period, games: planGames(p), groupId: p.group_id, whole: !!p.whole,
                memory: lim.memory, disk: lim.disk === null ? null : lim.disk - used.disk, cpu: lim.cpu,
                serversLeft: lim.servers === null ? null : lim.servers - used.servers,
            };
        }),
        free: fp && free.enabled ? {
            groupId: fp.group_id,
            planId: fp.id, name: fp.name, kind: fp.kind, blocked: freeBlocked, games: free.games, gives: planGives(fp), memory: fp.memory, disk: fp.disk, cpu: fp.cpu,
            time: freeTimeInfo(owner.id), locked: !!fp.locked,
        } : null,
        //the account's own pool from the host (Accounts → its RAM and storage): a choice next to plans
        pool: (() => {
            const u = one<UserRow>('SELECT * FROM users WHERE id = ?', owner.id);
            if (ctx.admin.isFullAdmin || !u?.can_create) return null;
            const used = getPoolUsage(u.id);
            const left = (limit: number | null, use: number) => limit === null ? null : Math.max(0, limit - use);
            return { memory: left(u.limit_memory, used.memory), disk: left(u.limit_disk, used.disk), cpu: left(u.limit_cpu, used.cpu) };
        })(),
        owner: { id: owner.id, username: owner.username },
        owners: [{ id: me.id, username: me.username }, ...owners.map((o) => ({ id: o.id, username: o.username }))],
        periods: PERIODS,
        //machines accounts can pick (by plan group); none picked: gmAdmin picks
        nodes: all<{ id: number, name: string, group_id: number | null, local: number }>('SELECT id, name, group_id, local FROM nodes WHERE accepts_new = 1 AND whole_user_id IS NULL ORDER BY local DESC, name COLLATE NOCASE')
            .map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name, groupId: n.group_id })),
    };
});

/**
 * POST /gmadmin/billing/change {subscriptionId, planId, period}: moves a plan's servers to another plan or period
 */
export const billingChange = wrap(async (ctx) => {
    const me = meOf(ctx);
    const b = ctx.request.body as any;
    const sub = getSub(Number(b?.subscriptionId));
    if (!sub || (sub.user_id !== me.id && !ctx.admin.isFullAdmin)) throw new UserError('That plan isn\'t yours.');
    const plan = getPlan(Number(b?.planId));
    if (!plan) throw new UserError('No such plan.');
    if (!PERIODS.includes(b?.period)) throw new UserError('Pick how often to pay.');
    await changePlan(sub, plan, b.period as Period, ctx.admin.isFullAdmin);
    ctx.admin.logAction(`Changed a plan to ${plan.name} (${b.period}).`);
    return { success: true };
});

//MARK: Sharing
export const sharesGet = wrap((ctx) => sharesOf(meOf(ctx), Number(ctx.query.owner ?? 0) || undefined));
export const sharesInvite = wrap((ctx) => {
    const me = meOf(ctx);
    const b = ctx.request.body as any;
    invite(Number(b?.ownerId ?? me.id), me, { who: b?.who, perms: b?.perms, servers: b?.servers });
    ctx.admin.logAction(`Invited ${String(b?.who ?? '').slice(0, 40)} to share servers.`);
    return { success: true };
});
export const sharesEdit = wrap(async (ctx) => {
    const row = assertShareOwner(getShare(Number((ctx as any).params.id)), meOf(ctx));
    const b = ctx.request.body as any;
    await editShare(row, { perms: b?.perms, servers: b?.servers });
    return { success: true };
});
export const sharesAccept = wrap(async (ctx) => {
    await acceptShare(getShare(Number((ctx as any).params.id)), meOf(ctx));
    return { success: true };
});
export const sharesRemove = wrap(async (ctx) => {
    await removeShare(getShare(Number((ctx as any).params.id)), meOf(ctx));
    return { success: true };
});

//MARK: Email
/** POST /gmadmin/account/email {email}: the account's email (sends a link to check it when the host can send email) */
export const accountEmail = wrap(async (ctx) => {
    if (!hostingEnabled() && !ctx.admin.isFullAdmin) throw new UserError('Hosting is off.');
    const out = await setEmail(meOf(ctx), (ctx.request.body as any)?.email);
    return { success: true, ...out };
});
/** POST /gmadmin/account/email/check: sends the link to check the email again */
export const accountEmailCheck = wrap(async (ctx) => {
    await sendCheckMail(meOf(ctx));
    return { success: true, sent: true };
});
/** GET /auth/email-check?t=: the link in the email (no login needed) */
export const emailCheckLink = async (ctx: InitializedCtx) => {
    const ok = checkEmailToken(String(ctx.query.t ?? ''));
    ctx.type = 'text/html';
    ctx.body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Email check</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#18181b;color:#fafafa;font-family:Inter,system-ui,sans-serif}
main{max-width:420px;padding:24px;display:flex;flex-direction:column;gap:12px}a{color:#93c5fd}</style></head>
<body><main><h1 style="margin:0;font-size:24px">${ok ? 'Your email is checked' : 'This link doesn\'t work'}</h1>
<p style="margin:0;color:#d4d4d8">${ok ? 'Thanks. You can close this page.' : 'It may be older than 2 days, or the email was changed since. Send a new link from Your account.'}</p>
<a href="/">Open gmAdmin</a></main></body></html>`;
};
