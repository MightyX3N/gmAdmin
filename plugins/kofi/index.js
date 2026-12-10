/**
 * Ko-fi for gmAdmin: payments on Ko-fi become credits (or a plan) on the account that paid.
 *
 * Ko-fi sends every payment to a webhook (Ko-fi → More → API → Webhooks) as a form field "data" with JSON.
 * The account is found by the payment's email, the supporter's Discord (when Ko-fi sends it), or an account code
 * (like GM-7K2Q) written in the message, in the order the host chose. What a payment gives is set per membership
 * tier and shop item; donations (and anything not set) give credits at the host's rate. Payments that can't be
 * matched go to the host's Unmatched payments list.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULTS = {
    token: '',
    /** the host's Ko-fi page, shown to accounts under "Get credits" */
    page: '',
    order: [
        { by: 'email', on: true },
        { by: 'discord', on: true },
        { by: 'code', on: true },
    ],
    /** what a payment gives: { kind: 'tier' | 'shop', key: tier name or shop item code, name, credits?, planId? } */
    gives: [],
};

exports.register = (api) => {
    const file = path.join(api.plugin.dataPath, 'settings.json');
    const lastFile = path.join(api.plugin.dataPath, 'last.json');
    const read = (f, fallback) => {
        try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; }
    };
    const settings = () => ({ ...DEFAULTS, ...read(file, {}) });
    const save = (s) => fs.writeFileSync(file, JSON.stringify(s, null, 2));
    const pay = api.payments;

    const sameToken = (a, b) => {
        const x = Buffer.from(String(a ?? ''));
        const y = Buffer.from(String(b ?? ''));
        return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
    };

    /** The account a payment is for, in the host's order */
    const findAccount = (s, p) => {
        for (const step of s.order) {
            if (!step.on) continue;
            let found = null;
            if (step.by === 'email' && p.email) found = pay.findAccount({ email: p.email });
            if (step.by === 'discord' && p.discord_userid) found = pay.findAccount({ discordId: String(p.discord_userid) });
            if (step.by === 'code' && p.message) found = pay.findAccount({ text: p.message });
            if (found) return found;
        }
        return null;
    };

    /** A tier or shop item seen for the first time is added to the list (giving credits at the rate until the host sets it) */
    const remember = (s, kind, key, name) => {
        if (!key || s.gives.some((g) => g.kind === kind && g.key === key)) return;
        s.gives.push({ kind, key, name: name || key });
        save(s);
    };

    const handle = async (p) => {
        const s = settings();
        const amount = Number(p.amount);
        const currency = String(p.currency ?? '').toUpperCase();
        //"£5.00 (DKK 44.60)": in the host's currency too, when it's another one
        const money = pay.money ? await pay.money(amount, currency) : `${amount.toFixed(2)} ${currency}`;
        const label = p.type === 'Subscription' ? `${p.tier_name || 'Membership'} (tier)` : p.type === 'Shop Order' ? 'Shop order' : (p.type || 'Payment');
        const contact = [p.email, p.discord_username ? `Discord ${p.discord_username}` : ''].filter(Boolean).join(' · ');
        const ref = String(p.kofi_transaction_id || p.message_id || '');
        const at = Date.parse(p.timestamp) || Date.now();

        //what it gives: a tier's or shop items' setting, else credits at the rate
        let credits = 0;
        let planId = null;
        let unknownCurrency = false;
        const atRate = async (n) => {
            const c = await pay.creditsFor(n, currency);
            if (c === null) unknownCurrency = true;
            return c ?? 0;
        };
        if (p.type === 'Subscription' && p.tier_name) {
            remember(s, 'tier', p.tier_name, p.tier_name);
            const g = s.gives.find((x) => x.kind === 'tier' && x.key === p.tier_name);
            if (g?.planId) planId = g.planId;
            else if (g?.credits) credits = g.credits;
            else credits = await atRate(amount);
        } else if (p.type === 'Shop Order' && Array.isArray(p.shop_items) && p.shop_items.length) {
            let unset = 0;
            for (const item of p.shop_items) {
                remember(s, 'shop', item.direct_link_code, item.variation_name || item.direct_link_code);
                const g = s.gives.find((x) => x.kind === 'shop' && x.key === item.direct_link_code);
                if (g?.credits) credits += g.credits * (Number(item.quantity) || 1);
                else unset++;
            }
            //items without a setting: the whole order at the rate
            if (unset) credits = await atRate(amount);
        } else {
            credits = await atRate(amount);
        }

        const account = findAccount(s, p);
        const gives = planId ? { planId, until: at + 32 * 86_400_000 } : { credits };
        let result;
        if (!account || unknownCurrency) {
            const reason = !account
                ? `No account has this email${p.discord_userid ? ' or Discord' : ''}, no code`
                : `Paid in ${currency}: payments in other currencies go here (Credits & payments → Currency and rate)`;
            pay.unmatched({ from: p.from_name || 'Anonymous', contact, paid: `${money} · ${label}`, reason, gives, ref });
            result = `Put in Unmatched payments: ${reason}.`;
        } else if (planId) {
            //each payment of the same membership extends it (Ko-fi has no membership id: the supporter and tier are the same)
            const membership = `${(p.email || p.from_name || '').toLowerCase()}:${p.tier_name}`;
            pay.givePlan(account.id, planId, { until: gives.until, ref: membership });
            result = `${account.username} has the plan until ${new Date(gives.until).toISOString().slice(0, 10)}.`;
        } else if (credits > 0) {
            const added = pay.addCredits(account.id, credits, { what: `Ko-fi ${label.toLowerCase()} ${money}`, ref });
            result = added ? `${account.username} got ${credits} credits.` : 'Already counted (Ko-fi sent it again).';
        } else {
            result = `${account.username} found, but this gives nothing (set what it gives).`;
        }
        fs.writeFileSync(lastFile, JSON.stringify({
            at: Date.now(), type: p.type, from: p.from_name, email: p.email ?? null, paid: money, label, result,
            test: String(p.email ?? '').toLowerCase() === 'jo.example@example.com',
        }, null, 2));
        api.log(`Ko-fi ${label} ${money}: ${result}`);
    };

    //what accounts see under "Get credits"
    pay.howToPay(() => {
        const s = settings();
        if (!s.page) return null;
        return {
            name: 'Ko-fi',
            url: s.page,
            button: 'Get credits on Ko-fi',
            steps: s.order.filter((o) => o.on).map((o) => o.by),
            note: s.gives.some((g) => g.kind === 'tier') ? 'Memberships on Ko-fi give credits every month, or a plan.' : undefined,
        };
    });

    //Ko-fi posts here
    api.registerHook('POST', 'webhook', async (req) => {
        let p;
        try {
            p = typeof req.body?.data === 'string' ? JSON.parse(req.body.data) : req.body;
        } catch {
            return { ok: false };
        }
        const s = settings();
        if (!s.token || !sameToken(p?.verification_token, s.token)) {
            api.warn('A Ko-fi webhook came with the wrong verification token: ignored.');
            return { ok: false };
        }
        try {
            await handle(p);
        } catch (error) {
            api.error(`Ko-fi payment failed: ${error.message}`);
        }
        return { ok: true };
    });

    //the settings page
    api.registerRoute('GET', 'settings', () => {
        const s = settings();
        return {
            webhook: api.hookUrl('webhook'),
            page: s.page,
            tokenSet: !!s.token,
            order: s.order,
            gives: s.gives,
            plans: pay.plans(),
            credits: pay.settings(),
        };
    }, { permission: 'all_permissions' });
    api.registerRoute('POST', 'settings', (ctx) => {
        const b = ctx.request.body ?? {};
        const s = settings();
        if (typeof b.token === 'string' && b.token.trim()) s.token = b.token.trim().slice(0, 200);
        if (typeof b.page === 'string') {
            const page = b.page.trim();
            if (page && !/^https:\/\/(www\.)?ko-fi\.com\/[\w-]+\/?$/i.test(page)) return { error: 'Your Ko-fi page is a link like https://ko-fi.com/yourname.' };
            s.page = page;
        }
        if (Array.isArray(b.order)) {
            const ok = ['email', 'discord', 'code'];
            const order = b.order.filter((o) => ok.includes(o?.by)).map((o) => ({ by: o.by, on: !!o.on }));
            if (order.length === 3 && new Set(order.map((o) => o.by)).size === 3) s.order = order;
        }
        if (Array.isArray(b.gives)) {
            s.gives = b.gives.filter((g) => (g?.kind === 'tier' || g?.kind === 'shop') && typeof g.key === 'string' && g.key.trim()).map((g) => ({
                kind: g.kind,
                key: g.key.trim().slice(0, 120),
                name: String(g.name || g.key).slice(0, 120),
                credits: Number.isInteger(Number(g.credits)) && Number(g.credits) > 0 && !g.planId ? Number(g.credits) : undefined,
                planId: g.planId ? Number(g.planId) : undefined,
            }));
        }
        save(s);
        return { success: true };
    }, { permission: 'all_permissions' });
    api.registerRoute('GET', 'last', () => ({ last: read(lastFile, null) }), { permission: 'all_permissions' });
};
