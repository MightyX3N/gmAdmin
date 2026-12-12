const modulename = 'WebServer:Billing';
import type { AuthedCtx, InitializedCtx } from '@modules/WebServer/ctxTypes';
import { hostingEnabled, hostingUserFor } from '@modules/Hosting/accounts';
import { all, one } from '@modules/Hosting/db';
import { UserError, type UserRow } from '@modules/Hosting/servers';
import { accountCode } from '@modules/Hosting/accounts';
import { poolPorts, poolPublic, poolsOfUser } from '@modules/Hosting/nodePools';
import {
    balanceOf, buyPack, cancelPlan, changePlan, changeQuote, checkout, findCoupon, applyCoupon, gateway, getProduct, getSub, listProducts, money,
    creditsText, orderPublic, ordersOf, payNow, productPublic, quote, readyGateways, shopSettings, subPublic, subsOf, walletHistory,
} from '@modules/Hosting/shop';
import { hostingConfig } from '@modules/Hosting/config';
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

/** Where a gateway sends the person back to after paying (gmAdmin's own address, on that page) */
const backTo = (path: string) => `${hostingConfig.peopleUrl().replace(/\/+$/, '')}${path}`;

/**
 * GET /gmadmin/billing?owner=: Plans & billing: its plans (each a pool), its credits wallet, its orders, and the
 * accounts that share their billing with it.
 */
export const billingGet = wrap(async (ctx) => {
    const user = billingOwner(ctx);
    const me = meOf(ctx);
    const s = shopSettings();
    return {
        account: { id: user.id, username: user.username, mine: user.id === me.id },
        others: all<{ owner_id: number }>('SELECT owner_id FROM shares WHERE user_id = ? AND status = \'accepted\'', me.id)
            .filter((r) => shareAllows(r.owner_id, me.id, 'billing'))
            .map((r) => ({ id: r.owner_id, username: one<{ username: string }>('SELECT username FROM users WHERE id = ?', r.owner_id)?.username ?? '?' })),
        shop: s.on && readyGateways().length > 0,
        currency: s.currency,
        credits: s.credits.on ? { balance: balanceOf(user.id), name: s.credits.name, history: walletHistory(user.id, 30), packs: s.packs.map((p, i) => ({ i, credits: p.credits, price: p.price, priceText: money(p.price) })) } : null,
        plans: subsOf(user.id).map(subPublic),
        pools: poolsOfUser(user.id).map(poolPublic),
        orders: ordersOf(user.id, 50).map(orderPublic),
        portal: readyGateways().some((g) => !!g.portal && subsOf(user.id).some((x) => x.pay === g.id)),
        code: accountCode(user as any),
        email: /@admins\.gmadmin$/.test(user.email) ? null : user.email,
        hasEmail: !!emailOf(user),
    };
});

/**
 * GET /gmadmin/plans?owner=: what the Add server page shows: the pools it can go in (each on a node, with its free
 * ports), or for the host's own servers the nodes
 */
export const plansGet = wrap((ctx) => {
    const me = meOf(ctx);
    const owners = ownersSharingCreate(me.id);
    const ownerId = Number(ctx.query.owner ?? 0);
    const owner = ownerId && ownerId !== me.id ? owners.find((o) => o.id === ownerId) : me;
    if (!owner) throw new UserError('You can\'t make servers for that account.');
    const s = shopSettings();
    return {
        isHost: ctx.admin.isFullAdmin,
        shop: s.on && readyGateways().length > 0,
        pools: poolsOfUser(owner.id).map((p) => ({ ...poolPublic(p), ports: poolPorts(p) })),
        owner: { id: owner.id, username: owner.username },
        owners: [{ id: me.id, username: me.username }, ...owners.map((o) => ({ id: o.id, username: o.username }))],
        //machines the host can pick for its own servers, with their free ports
        nodes: ctx.admin.isFullAdmin ? all<{ id: number, name: string, local: number }>('SELECT id, name, local FROM nodes WHERE accepts_new = 1 ORDER BY local DESC, name COLLATE NOCASE')
            .map((n) => ({ id: n.id, name: n.local ? 'This machine' : n.name, free: all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ? AND pool_id IS NULL AND server_id IS NULL AND app_id IS NULL ORDER BY port LIMIT 200', n.id).map((x) => x.port) })) : [],
    };
});

//MARK: The shop
/** GET /gmadmin/shop: the products for sale, ways to pay, the wallet */
export const shopGet = wrap((ctx) => {
    const user = meOf(ctx);
    const s = shopSettings();
    return {
        on: s.on, currency: s.currency,
        credits: s.credits.on ? { balance: balanceOf(user.id), name: s.credits.name, packs: s.packs.map((p, i) => ({ i, credits: p.credits, price: p.price, priceText: money(p.price) })) } : null,
        products: s.on ? listProducts().filter((p) => p.public).map((p) => productPublic(p, { buyer: true })).filter((p) => p.locations.length) : [],
        pay: readyGateways().map((g) => ({ id: g.id, name: g.name, takes: g.takes })),
        plans: subsOf(user.id).map(subPublic),
    };
});
/** POST /gmadmin/shop/quote {productId, nodeId, options, period, coupon}: the price lines before paying */
export const shopQuote = wrap((ctx) => {
    const b = ctx.request.body as any;
    const product = getProduct(Number(b?.productId));
    if (!product || !product.public) throw new UserError('That plan isn\'t for sale.');
    const q = quote(product, Number(b?.nodeId), b?.options ?? {});
    const coupon = b?.coupon ? findCoupon(b.coupon, product.id) : null;
    if (b?.coupon && !coupon) throw new UserError('That code doesn\'t work.');
    const m = applyCoupon(q.money, coupon);
    const c = applyCoupon(q.credits, coupon);
    return {
        lines: q.lines.map((l) => ({ ...l, moneyText: money(l.money), creditsText: creditsText(l.credits) })), size: q.size,
        money: m, credits: c, moneyText: money(m), creditsText: creditsText(c), coupon: coupon ? { code: coupon.code, off: coupon.percent ? `${coupon.percent} %` : money(coupon.amount) } : null,
    };
});
export const shopCheckout = wrap(async (ctx) => {
    const out = await checkout(meOf(ctx), ctx.request.body ?? {}, backTo('/account/plans'));
    ctx.admin.logAction(`Bought a plan (order ${out.order}).`);
    return out;
});
export const shopPack = wrap(async (ctx) => buyPack(meOf(ctx), ctx.request.body ?? {}, backTo('/account/plans')));
const mySub = (ctx: AuthedCtx) => {
    const sub = getSub(Number((ctx as any).params.id));
    if (!sub || sub.user_id !== meOf(ctx).id) throw new UserError('That plan isn\'t yours.');
    return sub;
};
/** POST /gmadmin/shop/plans/:id/quote {productId, nodeId, options}: what changing costs, and what doesn't fit */
export const shopChangeQuote = wrap((ctx) => {
    const c = changeQuote(mySub(ctx), ctx.request.body ?? {});
    return {
        product: { id: c.product.id, name: c.product.name }, price: c.price, diff: c.diff, problems: c.problems, takesCredits: c.takesCredits,
        priceText: c.takesCredits ? creditsText(c.price) : money(c.price), diffText: c.takesCredits ? creditsText(Math.abs(c.diff)) : money(Math.abs(c.diff)),
        size: c.quote.size,
    };
});
export const shopChange = wrap(async (ctx) => changePlan(meOf(ctx), mySub(ctx).id, ctx.request.body ?? {}, backTo('/account/plans')));
export const shopCancel = wrap(async (ctx) => {
    await cancelPlan(meOf(ctx), mySub(ctx).id);
    return { success: true };
});
export const shopPayNow = wrap(async (ctx) => payNow(meOf(ctx), mySub(ctx).id, backTo('/account/plans')));
/** GET /gmadmin/shop/portal?pay=stripe: the gateway's own page for the card and receipts */
export const shopPortal = wrap(async (ctx) => {
    const g = gateway(String(ctx.query.pay ?? 'stripe'));
    if (!g?.portal) throw new UserError('That way to pay has no page of its own.');
    return { url: await g.portal(meOf(ctx), backTo('/account/plans')) };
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
