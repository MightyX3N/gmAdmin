const modulename = 'WebServer:Billing';
import type { AuthedCtx, InitializedCtx } from '@modules/WebServer/ctxTypes';
import { hostingEnabled, hostingUserFor } from '@modules/Hosting/accounts';
import { all, one } from '@modules/Hosting/db';
import { UserError, type UserRow } from '@modules/Hosting/servers';
import { accountCode, firstTierBlocked } from '@modules/Hosting/billing';
import { classesOf, listClasses, listTiers, poolOf, poolPublicOf, pricing } from '@modules/Hosting/pools';
import { billingOf, creditRate } from '@modules/Hosting/paymenter';
import { billingSystem, howToPayList } from '@modules/Hosting/payments';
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
 * GET /gmadmin/billing?owner=: the short Credits & billing page: the pool, the credits (kept by Paymenter) and
 * the billing site's links (Upgrade, Add credits, Invoices, What renews). Without a billing system: the pool, and
 * asking the host.
 */
export const billingGet = wrap(async (ctx) => {
    const user = billingOwner(ctx);
    const me = meOf(ctx);
    const p = pricing();
    const pool = poolPublicOf(user);
    const pm = await billingOf(user);
    //what renews the pool, and the next tier up (or the size, per unit)
    const tiers = listTiers();
    const at = pool.tierId ? tiers.findIndex((t) => t.id === pool.tierId) : 0;
    const next = p.mode === 'units' ? 'units' : tiers[at + 1] ? `tier:${tiers[at + 1].id}` : null;
    const svc = pm && 'services' in pm ? (pm.services as any[]).find((x) => x.what === (pool.kind === 'units' ? 'units' : `tier:${pool.tierId}`)) : null;
    const rate = creditRate();
    return {
        account: { id: user.id, username: user.username, mine: user.id === me.id },
        others: all<{ owner_id: number }>('SELECT owner_id FROM shares WHERE user_id = ? AND status = \'accepted\'', me.id)
            .filter((r) => shareAllows(r.owner_id, me.id, 'billing'))
            .map((r) => ({ id: r.owner_id, username: one<{ username: string }>('SELECT username FROM users WHERE id = ?', r.owner_id)?.username ?? '?' })),
        pool,
        billing: billingSystem(),
        paymenter: pm && 'credits' in pm ? {
            credits: pm.credits, url: pm.url, links: pm.links,
            upgrade: next && pm.buy?.[next] ? pm.buy[next] : null,
            renews: svc ? { at: svc.expires_at, credits: Math.round(svc.price * rate), unit: svc.period?.unit ?? null, status: svc.status, url: svc.url } : null,
            open: (pm.open as any[]).length,
        } : pm ? { error: (pm as any).error, url: pm.url } : null,
        payWith: howToPayList(),
        code: accountCode(user as any),
        email: /@admins\.gmadmin$/.test(user.email) ? null : user.email,
        hasEmail: !!emailOf(user),
    };
});

/**
 * GET /gmadmin/plans?owner=: what the Add server page shows: the pool it is made from and the node classes to put it on
 */
export const plansGet = wrap((ctx) => {
    const me = meOf(ctx);
    const owners = ownersSharingCreate(me.id);
    const ownerId = Number(ctx.query.owner ?? 0);
    const owner = ownerId && ownerId !== me.id ? owners.find((o) => o.id === ownerId) : me;
    if (!owner) throw new UserError('You can\'t make servers for that account.');
    const pool = poolOf(owner);
    return {
        name: 'credits',
        billing: billingSystem(),
        isHost: ctx.admin.isFullAdmin,
        pool: ctx.admin.isFullAdmin && owner.id === me.id ? null : poolPublicOf(owner),
        //the first tier may need a checked email
        blocked: !ctx.admin.isFullAdmin && pool.kind === 'tier' && listTiers()[0]?.id === pool.tier?.id ? firstTierBlocked(owner as any) : null,
        //node classes it has (new servers go on the first, unless another is picked)
        classes: (ctx.admin.isFullAdmin ? listClasses() : classesOf(owner)).map((c) => ({ id: c.id, name: c.name })),
        owner: { id: owner.id, username: owner.username },
        owners: [{ id: me.id, username: me.username }, ...owners.map((o) => ({ id: o.id, username: o.username }))],
        //machines the host can pick (accounts pick a node class)
        nodes: ctx.admin.isFullAdmin ? all<{ id: number, name: string, group_id: number | null, local: number }>('SELECT id, name, group_id, local FROM nodes WHERE accepts_new = 1 ORDER BY local DESC, name COLLATE NOCASE')
            .map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name, groupId: n.group_id })) : [],
    };
});

/** POST /gmadmin/billing/change: buying is done on the billing site now */
export const billingChange = wrap(async () => {
    throw new UserError('Buying is done on the billing site (Credits & billing → Upgrade).');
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
