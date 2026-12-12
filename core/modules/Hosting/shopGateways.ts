/**
 * Stripe and PayPal, the shop's built-in ways to pay with money. Both are talked to over their own REST APIs (no
 * extra libraries); their keys are kept sealed (secrets.ts) and never shown again. Their webhooks tell gmAdmin when
 * something was paid, renewed, failed or cancelled.
 *
 * Stripe: Checkout (cards, Apple Pay, Google Pay, MobilePay and the rest Stripe offers) makes a subscription that
 * renews by itself; a change of plan updates it with proration (the difference is charged now); Stripe Tax can work
 * out VAT; Stripe's own page (the customer portal) changes the card and shows receipts.
 * PayPal: orders for one-off payments (packs, the difference of a change), subscriptions for plans that renew.
 */
import crypto from 'node:crypto';
import Router from '@koa/router';
import consoleFactory from '@lib/console';
import { getSetting, one, run, setSetting } from './db';
import { UserError, type UserRow } from './servers';
import { getSecret, hasSecret, setSecret } from './secrets';
import { hostingConfig } from './config';
import { getOrder, getSub, orderFailed, orderPaid, registerGateway, renewedNow, renewFailed, shopSettings, type Order, type SubRow } from './shop';
const console = consoleFactory('Hosting:ShopPay');

//MARK: Settings (keys sealed)
export type PaySettings = { stripe: { on: boolean, tax: boolean, portal: boolean }, paypal: { on: boolean, sandbox: boolean, clientId: string } };
export const paySettings = (): PaySettings => {
    try {
        const s = JSON.parse(getSetting('shop_pay', '{}'));
        return { stripe: { on: !!s.stripe?.on, tax: !!s.stripe?.tax, portal: s.stripe?.portal !== false }, paypal: { on: !!s.paypal?.on, sandbox: !!s.paypal?.sandbox, clientId: String(s.paypal?.clientId ?? '') } };
    } catch {
        return { stripe: { on: false, tax: false, portal: true }, paypal: { on: false, sandbox: false, clientId: '' } };
    }
};
export const payPublic = () => {
    const s = paySettings();
    return {
        stripe: { ...s.stripe, keySet: hasSecret('stripe_key'), webhookSet: hasSecret('stripe_webhook'), webhookUrl: `${hostingConfig.peopleUrl()}/shop/stripe/webhook` },
        paypal: { ...s.paypal, secretSet: hasSecret('paypal_secret'), webhookId: getSetting('paypal_webhook_id'), webhookUrl: `${hostingConfig.peopleUrl()}/shop/paypal/webhook` },
    };
};
export const savePaySettings = async (input: any) => {
    const s = paySettings();
    if (input.stripe) {
        const key = String(input.stripe.key ?? '').trim();
        if (key) {
            if (!/^(sk|rk)_(live|test)_[A-Za-z0-9]+$/.test(key)) throw new UserError('A Stripe secret key starts with sk_live_ or sk_test_ (Stripe → Developers → API keys).');
            setSecret('stripe_key', key);
            //checked by asking Stripe for the account
            try { await stripe('GET', '/v1/account'); } catch (error) { setSecret('stripe_key', ''); throw new UserError(`Stripe didn't take that key: ${(error as Error).message}`); }
        }
        const wh = String(input.stripe.webhookSecret ?? '').trim();
        if (wh) {
            if (!wh.startsWith('whsec_')) throw new UserError('The signing secret of a Stripe webhook starts with whsec_.');
            setSecret('stripe_webhook', wh);
        }
        s.stripe = { on: input.stripe.on === undefined ? s.stripe.on : !!input.stripe.on, tax: input.stripe.tax === undefined ? s.stripe.tax : !!input.stripe.tax, portal: input.stripe.portal === undefined ? s.stripe.portal : !!input.stripe.portal };
        if (s.stripe.on && !hasSecret('stripe_key')) throw new UserError('Give Stripe\'s secret key first.');
    }
    if (input.paypal) {
        const secret = String(input.paypal.secret ?? '').trim();
        s.paypal = { on: input.paypal.on === undefined ? s.paypal.on : !!input.paypal.on, sandbox: input.paypal.sandbox === undefined ? s.paypal.sandbox : !!input.paypal.sandbox, clientId: input.paypal.clientId === undefined ? s.paypal.clientId : String(input.paypal.clientId).trim() };
        if (secret) setSecret('paypal_secret', secret);
        if (input.paypal.webhookId !== undefined) setSetting('paypal_webhook_id', String(input.paypal.webhookId).trim());
        if (secret || input.paypal.clientId) {
            setSetting('shop_pay', JSON.stringify(s));
            try { await paypalToken(true); } catch (error) { throw new UserError(`PayPal didn't take that client ID and secret: ${(error as Error).message}`); }
        }
        if (s.paypal.on && !(s.paypal.clientId && hasSecret('paypal_secret'))) throw new UserError('Give PayPal\'s client ID and secret first.');
    }
    setSetting('shop_pay', JSON.stringify(s));
};

//MARK: Stripe
const form = (obj: Record<string, unknown>, prefix = ''): string[] => Object.entries(obj).flatMap(([k, v]) => {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v === undefined || v === null) return [];
    if (typeof v === 'object') return form(v as Record<string, unknown>, key);
    return [`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`];
});
export const stripe = async <T = any>(method: string, path: string, body?: Record<string, unknown>): Promise<T> => {
    const key = getSecret('stripe_key');
    if (!key) throw new UserError('Stripe isn\'t set up.');
    const r = await fetch(`https://api.stripe.com${path}${method === 'GET' && body ? `?${form(body).join('&')}` : ''}`, {
        method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2024-06-20' },
        body: method === 'GET' || !body ? undefined : form(body).join('&'), signal: AbortSignal.timeout(30_000),
    });
    const j = await r.json().catch(() => ({})) as any;
    if (!r.ok) throw new Error(j?.error?.message ?? `Stripe answered ${r.status}`);
    return j as T;
};
const stripeCustomer = async (user: UserRow) => {
    const saved = getSetting(`stripe_customer_${user.id}`);
    if (saved) return saved;
    const c = await stripe<{ id: string }>('POST', '/v1/customers', { email: user.email || undefined, name: user.username, metadata: { gmadmin_user: user.id } });
    setSetting(`stripe_customer_${user.id}`, c.id);
    return c.id;
};
const withQuery = (url: string, q: string) => `${url}${url.includes('?') ? '&' : '?'}${q}`;
registerGateway({
    id: 'stripe', name: 'Card, Apple Pay, Google Pay, MobilePay (Stripe)', from: 'built in', takes: 'money',
    ready: () => paySettings().stripe.on && hasSecret('stripe_key'),
    checkout: async (order, o) => {
        const s = paySettings().stripe;
        const currency = shopSettings().currency.toLowerCase();
        const recurring = o.renews ? (o.period === 'year' ? { interval: 'year' } : { interval: 'month', interval_count: o.period === 'quarter' ? 3 : 1 }) : undefined;
        const session = await stripe<{ id: string, url: string }>('POST', '/v1/checkout/sessions', {
            mode: o.renews ? 'subscription' : 'payment',
            customer: await stripeCustomer(o.user),
            line_items: { 0: { quantity: 1, price_data: { currency, unit_amount: order.amount, product_data: { name: order.what.slice(0, 250) }, recurring } } },
            success_url: withQuery(o.returnUrl, `paid=${order.id}`), cancel_url: withQuery(o.returnUrl, `cancelled=${order.id}`),
            metadata: { gmadmin_order: order.id },
            ...(o.renews ? { subscription_data: { metadata: { gmadmin_order: order.id } } } : { payment_intent_data: { metadata: { gmadmin_order: order.id } } }),
            ...(s.tax ? { automatic_tax: { enabled: true }, customer_update: { address: 'auto' } } : {}),
        });
        run('UPDATE orders SET ref = ? WHERE id = ?', session.id, order.id);
        return { redirect: session.url };
    },
    change: async (sub, price, _diff) => {
        if (!sub.ref) throw new UserError('This plan isn\'t a Stripe subscription.');
        const current = await stripe<any>('GET', `/v1/subscriptions/${sub.ref}`);
        const item = current?.items?.data?.[0];
        await stripe('POST', `/v1/subscriptions/${sub.ref}`, {
            items: { 0: { id: item.id, price_data: { currency: shopSettings().currency.toLowerCase(), unit_amount: price, product: item.price.product, recurring: sub.period === 'year' ? { interval: 'year' } : { interval: 'month', interval_count: sub.period === 'quarter' ? 3 : 1 } } } },
            proration_behavior: 'always_invoice',
        });
    },
    cancel: async (sub) => {
        if (sub.ref) await stripe('POST', `/v1/subscriptions/${sub.ref}`, { cancel_at_period_end: 'true' });
    },
    refund: async (order) => {
        if (!order.ref) throw new UserError('Stripe has nothing for this order.');
        const session = await stripe<any>('GET', `/v1/checkout/sessions/${order.ref}`, { 'expand[]': 'invoice' });
        const intent = session.payment_intent ?? session.invoice?.payment_intent;
        if (!intent) throw new UserError('Stripe has no payment for this order.');
        await stripe('POST', '/v1/refunds', { payment_intent: intent });
    },
    portal: async (user, returnUrl) => {
        const p = await stripe<{ url: string }>('POST', '/v1/billing_portal/sessions', { customer: await stripeCustomer(user), return_url: returnUrl });
        return p.url;
    },
});
/** Stripe's webhook: the signature is checked with the endpoint's signing secret (whsec_…) */
const stripeEvent = async (raw: string, signature: string) => {
    const secret = getSecret('stripe_webhook');
    if (!secret) throw new Error('No signing secret');
    const parts = Object.fromEntries(signature.split(',').map((x) => x.split('=') as [string, string]));
    const t = Number(parts.t);
    const want = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw}`).digest('hex');
    const sigs = signature.split(',').filter((x) => x.startsWith('v1=')).map((x) => x.slice(3));
    if (!sigs.some((sig) => sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)))) throw new Error('Bad signature');
    if (!t || Math.abs(Date.now() / 1000 - t) > 600) throw new Error('Too old');
    const ev = JSON.parse(raw);
    const o = ev.data?.object ?? {};
    const subOf = (stripeSubId: string) => one<SubRow>('SELECT * FROM shop_subs WHERE pay = \'stripe\' AND ref = ?', stripeSubId);
    switch (ev.type) {
        case 'checkout.session.completed': {
            const orderId = Number(o.metadata?.gmadmin_order);
            if (orderId && (o.payment_status === 'paid' || o.payment_status === 'no_payment_required')) await orderPaid(orderId, o.id, o.subscription ?? undefined);
            break;
        }
        case 'checkout.session.expired': {
            const orderId = Number(o.metadata?.gmadmin_order);
            if (orderId) orderFailed(orderId, 'The payment page was left without paying.');
            break;
        }
        case 'invoice.paid': {
            //the first invoice is the order itself; the next ones are renewals
            if (o.billing_reason === 'subscription_cycle' && o.subscription) {
                const sub = subOf(o.subscription);
                if (sub) await renewedNow(sub);
            }
            break;
        }
        case 'invoice.payment_failed': {
            const sub = o.subscription ? subOf(o.subscription) : undefined;
            if (sub) renewFailed(sub, 'The card was declined.');
            break;
        }
        case 'customer.subscription.deleted': {
            const sub = subOf(o.id);
            if (sub && sub.status !== 'ended') run('UPDATE shop_subs SET status = \'cancelled\' WHERE id = ?', sub.id);
            break;
        }
    }
};

//MARK: PayPal
const paypalBase = () => (paySettings().paypal.sandbox ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com');
let ppToken: { token: string, until: number } | null = null;
const paypalToken = async (fresh = false) => {
    if (!fresh && ppToken && ppToken.until > Date.now()) return ppToken.token;
    const id = paySettings().paypal.clientId, secret = getSecret('paypal_secret');
    if (!id || !secret) throw new UserError('PayPal isn\'t set up.');
    const r = await fetch(`${paypalBase()}/v1/oauth2/token`, {
        method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials', signal: AbortSignal.timeout(20_000),
    });
    const j = await r.json().catch(() => ({})) as any;
    if (!r.ok) throw new Error(j?.error_description ?? `PayPal answered ${r.status}`);
    ppToken = { token: j.access_token, until: Date.now() + (Number(j.expires_in ?? 300) - 60) * 1000 };
    return ppToken.token;
};
export const paypal = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`${paypalBase()}${path}`, {
        method, headers: { Authorization: `Bearer ${await paypalToken()}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    if (r.status === 204) return {} as T;
    const j = await r.json().catch(() => ({})) as any;
    if (!r.ok) throw new Error(j?.message ?? j?.details?.[0]?.description ?? `PayPal answered ${r.status}`);
    return j as T;
};
const amountOf = (cents: number) => ({ currency_code: shopSettings().currency, value: (cents / 100).toFixed(2) });
registerGateway({
    id: 'paypal', name: 'PayPal', from: 'built in', takes: 'money',
    ready: () => { const s = paySettings().paypal; return s.on && !!s.clientId && hasSecret('paypal_secret'); },
    checkout: async (order, o) => {
        const back = `${hostingConfig.peopleUrl()}/shop/paypal/return?order=${order.id}&to=${encodeURIComponent(o.returnUrl)}`;
        if (o.renews) {
            //a product and a plan at this price, then the subscription
            const product = await paypal<{ id: string }>('POST', '/v1/catalogs/products', { name: order.what.slice(0, 127), type: 'SERVICE' });
            const plan = await paypal<{ id: string }>('POST', '/v1/billing/plans', {
                product_id: product.id, name: order.what.slice(0, 127),
                billing_cycles: [{ frequency: { interval_unit: o.period === 'year' ? 'YEAR' : 'MONTH', interval_count: o.period === 'quarter' ? 3 : 1 }, tenure_type: 'REGULAR', sequence: 1, total_cycles: 0, pricing_scheme: { fixed_price: amountOf(order.amount) } }],
                payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 1 },
            });
            const sub = await paypal<any>('POST', '/v1/billing/subscriptions', {
                plan_id: plan.id, custom_id: String(order.id),
                application_context: { return_url: back, cancel_url: withQuery(o.returnUrl, `cancelled=${order.id}`), user_action: 'SUBSCRIBE_NOW', shipping_preference: 'NO_SHIPPING' },
            });
            run('UPDATE orders SET ref = ? WHERE id = ?', sub.id, order.id);
            return { redirect: sub.links.find((l: any) => l.rel === 'approve').href };
        }
        const po = await paypal<any>('POST', '/v2/checkout/orders', {
            intent: 'CAPTURE', purchase_units: [{ custom_id: String(order.id), description: order.what.slice(0, 127), amount: amountOf(order.amount) }],
            application_context: { return_url: back, cancel_url: withQuery(o.returnUrl, `cancelled=${order.id}`), user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING' },
        });
        run('UPDATE orders SET ref = ? WHERE id = ?', po.id, order.id);
        return { redirect: po.links.find((l: any) => l.rel === 'approve' || l.rel === 'payer-action').href };
    },
    cancel: async (sub) => {
        if (sub.ref) await paypal('POST', `/v1/billing/subscriptions/${sub.ref}/cancel`, { reason: 'Cancelled in gmAdmin' });
    },
    refund: async (order) => {
        if (!order.ref) throw new UserError('PayPal has nothing for this order.');
        const capture = getSetting(`paypal_capture_${order.id}`);
        if (!capture) throw new UserError('Refund this one on PayPal\'s site.');
        await paypal('POST', `/v2/payments/captures/${capture}/refund`, {});
    },
});
/** Back from PayPal: a one-off order is captured; a subscription is checked as active */
const paypalReturn = async (orderId: number) => {
    const order = getOrder(orderId);
    if (!order?.ref || order.status === 'paid') return;
    if (order.ref.startsWith('I-')) {
        const sub = await paypal<any>('GET', `/v1/billing/subscriptions/${order.ref}`);
        if (sub.status === 'ACTIVE' || sub.status === 'APPROVED') await orderPaid(order.id, order.ref, order.ref);
        return;
    }
    const cap = await paypal<any>('POST', `/v2/checkout/orders/${order.ref}/capture`, {});
    if (cap.status === 'COMPLETED') {
        const id = cap.purchase_units?.[0]?.payments?.captures?.[0]?.id;
        if (id) setSetting(`paypal_capture_${order.id}`, id);
        await orderPaid(order.id, order.ref);
    }
};
/** PayPal's webhook, checked with PayPal (verify-webhook-signature) */
const paypalEvent = async (headers: Record<string, string | string[] | undefined>, body: any) => {
    const webhookId = getSetting('paypal_webhook_id');
    if (!webhookId) throw new Error('No webhook id');
    const h = (k: string) => String(headers[k] ?? '');
    const v = await paypal<{ verification_status: string }>('POST', '/v1/notifications/verify-webhook-signature', {
        auth_algo: h('paypal-auth-algo'), cert_url: h('paypal-cert-url'), transmission_id: h('paypal-transmission-id'), transmission_sig: h('paypal-transmission-sig'),
        transmission_time: h('paypal-transmission-time'), webhook_id: webhookId, webhook_event: body,
    });
    if (v.verification_status !== 'SUCCESS') throw new Error('Bad signature');
    const r = body.resource ?? {};
    const subOf = (id: string) => one<SubRow>('SELECT * FROM shop_subs WHERE pay = \'paypal\' AND ref = ?', id);
    switch (body.event_type) {
        case 'BILLING.SUBSCRIPTION.ACTIVATED': {
            const orderId = Number(r.custom_id);
            if (orderId) await orderPaid(orderId, r.id, r.id);
            break;
        }
        case 'PAYMENT.SALE.COMPLETED': {
            const sub = r.billing_agreement_id ? subOf(r.billing_agreement_id) : undefined;
            //the first payment comes with ACTIVATED; later ones renew
            if (sub && sub.created_at < Date.now() - 86_400_000) await renewedNow(sub);
            break;
        }
        case 'BILLING.SUBSCRIPTION.PAYMENT.FAILED': {
            const sub = subOf(r.id);
            if (sub) renewFailed(sub, 'PayPal couldn\'t take the payment.');
            break;
        }
        case 'BILLING.SUBSCRIPTION.CANCELLED':
        case 'BILLING.SUBSCRIPTION.EXPIRED': {
            const sub = subOf(r.id);
            if (sub && sub.status !== 'ended') run('UPDATE shop_subs SET status = \'cancelled\' WHERE id = ?', sub.id);
            break;
        }
    }
};

//MARK: Routes (public: Stripe and PayPal call them)
export const shopPayRouter = () => {
    const r = new Router({ prefix: '/shop' });
    r.post('/stripe/webhook', async (ctx: any) => {
        try {
            await stripeEvent(String(ctx.request.rawBody ?? ''), String(ctx.get('stripe-signature') ?? ''));
            ctx.body = { received: true };
        } catch (error) {
            console.warn(`Stripe webhook: ${(error as Error).message}`);
            ctx.status = 400;
            ctx.body = { error: (error as Error).message };
        }
    });
    r.post('/paypal/webhook', async (ctx: any) => {
        try {
            await paypalEvent(ctx.headers, ctx.request.body);
            ctx.body = { received: true };
        } catch (error) {
            console.warn(`PayPal webhook: ${(error as Error).message}`);
            ctx.status = 400;
            ctx.body = { error: (error as Error).message };
        }
    });
    r.get('/paypal/return', async (ctx: any) => {
        const orderId = Number(ctx.query.order);
        let to = String(ctx.query.to ?? '/');
        //only back into gmAdmin itself
        const base = hostingConfig.peopleUrl();
        if (to.startsWith(base)) to = to.slice(base.length) || '/';
        if (!to.startsWith('/') || to.startsWith('//')) to = '/';
        try {
            await paypalReturn(orderId);
            ctx.redirect(withQuery(to, `paid=${orderId}`));
        } catch (error) {
            console.warn(`PayPal return: ${(error as Error).message}`);
            ctx.redirect(withQuery(to, `failed=${orderId}`));
        }
    });
    return r;
};
export const _forTests = { stripeEvent };
export type { Order };
