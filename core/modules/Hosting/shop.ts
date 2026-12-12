/**
 * The shop, in gmAdmin (like WooCommerce, without what a game host doesn't need): products are pool plans with a
 * price per location (node) and options that add to the same price (an own IP, more ports, more memory, unlimited
 * assistant questions). A plan makes a pool; it renews every month (or year) and changing it charges or gives back
 * just the difference. Ways to pay are gateways: the credits wallet, Stripe and PayPal are built in, extensions add
 * more. A payment is all credits or all money, never both. Coupons take a percentage or an amount off.
 */
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting, tx } from './db';
import { UserError, type UserRow } from './servers';
import type { NodeRow } from './wings';
import { logActivity } from './activity';
import { emitEvent } from './webhooks';
import { getPool, makePool, nodeName, pausePool, poolRuns, poolUsage, syncPoolPorts, unpausePool, endPool, fmtMb, type PoolRow, type PoolSize } from './nodePools';
const console = consoleFactory('Hosting:Shop');

const DAY = 86_400_000;

//MARK: Settings
export type Pack = { credits: number, price: number };
export type ShopSettings = {
    on: boolean;
    currency: string;
    credits: { on: boolean, name: string, renew: boolean };
    packs: Pack[];
    pauseAfterDays: number;
    deleteAfterDays: number;
};
const DEFAULTS: ShopSettings = {
    on: false, currency: 'EUR', credits: { on: false, name: 'credits', renew: true }, packs: [], pauseAfterDays: 3, deleteAfterDays: 14,
};
export const shopSettings = (): ShopSettings => {
    try {
        const s = JSON.parse(getSetting('shop_settings', '{}'));
        return { ...DEFAULTS, ...s, credits: { ...DEFAULTS.credits, ...(s.credits ?? {}) }, packs: Array.isArray(s.packs) ? s.packs : [] };
    } catch {
        return DEFAULTS;
    }
};
const CURRENCIES = ['EUR', 'USD', 'GBP', 'DKK', 'SEK', 'NOK', 'CHF', 'PLN', 'CAD', 'AUD', 'NZD', 'JPY', 'BRL', 'CZK', 'HUF'];
export const saveShopSettings = (input: any) => {
    const now = shopSettings();
    const next: ShopSettings = { ...now };
    if (input.on !== undefined) next.on = !!input.on;
    if (input.currency !== undefined) {
        const c = String(input.currency).toUpperCase();
        if (!CURRENCIES.includes(c)) throw new UserError('Pick one of the currencies.');
        next.currency = c;
    }
    if (input.credits) {
        next.credits = {
            on: input.credits.on === undefined ? now.credits.on : !!input.credits.on,
            name: String(input.credits.name ?? now.credits.name).trim().slice(0, 24) || 'credits',
            renew: input.credits.renew === undefined ? now.credits.renew : !!input.credits.renew,
        };
    }
    if (Array.isArray(input.packs)) {
        next.packs = input.packs.slice(0, 12).map((p: any) => {
            const credits = Math.floor(Number(p.credits)), price = Math.round(Number(p.price));
            if (!(credits > 0) || !(price > 0)) throw new UserError('A pack needs a number of credits and a price.');
            return { credits, price };
        });
    }
    for (const k of ['pauseAfterDays', 'deleteAfterDays'] as const) {
        if (input[k] !== undefined) {
            const n = Math.floor(Number(input[k]));
            if (!(n >= 0 && n <= 365)) throw new UserError('Days must be a number from 0 to 365.');
            next[k] = n;
        }
    }
    setSetting('shop_settings', JSON.stringify(next));
    return next;
};
/** Money as people read it: 1100 → "11,00 €" (in the host's currency) */
export const money = (cents: number | null | undefined, currency = shopSettings().currency) => {
    if (cents === null || cents === undefined) return '';
    try {
        return new Intl.NumberFormat('da-DK', { style: 'currency', currency }).format(cents / 100);
    } catch {
        return `${(cents / 100).toFixed(2)} ${currency}`;
    }
};
export const creditsText = (n: number | null | undefined) => (n === null || n === undefined ? '' : `${n.toLocaleString('en-US')} ${shopSettings().credits.name}`);

//MARK: The wallet (credits)
export const balanceOf = (userId: number) => (one<{ b: number }>('SELECT COALESCE(SUM(amount), 0) AS b FROM credits WHERE user_id = ?', userId)?.b ?? 0);
/** Credits in or out of an account's wallet; ref makes it happen once (a payment told twice is counted once) */
export const walletMove = (userId: number, amount: number, kind: string, what: string, ref: string | null = null) => {
    if (ref && one('SELECT id FROM credits WHERE ref = ?', ref)) return false;
    run('INSERT INTO credits (user_id, amount, kind, what, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)', userId, Math.round(amount), kind, what, ref, Date.now());
    return true;
};
export const spendCredits = (userId: number, amount: number, what: string, ref: string | null = null) => tx(() => {
    if (balanceOf(userId) < amount) throw new UserError(`You don't have enough ${shopSettings().credits.name}: it costs ${creditsText(amount)}, you have ${creditsText(balanceOf(userId))}.`);
    walletMove(userId, -amount, 'spend', what, ref);
});
export const walletHistory = (userId: number, limit = 50) => all<{ amount: number, kind: string, what: string, created_at: number }>(
    'SELECT amount, kind, what, created_at FROM credits WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit);

//MARK: Products
export type ProductRow = {
    id: number, name: string, kind: string, memory: number | null, disk: number | null, cpu: number | null, servers: number | null, ports: number | null,
    sql: number, questions: number | null, runs: string | null, recipe: string | null, period: string, yearly_off: number, trial_days: number,
    public: number, sort: number, created_at: number,
};
export type LocationRow = { product_id: number, node_id: number, price: number | null, credits: number | null, moving: string, sold: number };
export type OptionRow = { id: number, product_id: number, kind: OptionKind, amount: number, price: number | null, credits: number | null, most: number, sold: number };
export type OptionKind = 'own_ip' | 'ports' | 'memory' | 'disk' | 'questions';
export const OPTION_KINDS: OptionKind[] = ['own_ip', 'ports', 'memory', 'disk', 'questions'];
export const optionLabel = (o: Pick<OptionRow, 'kind' | 'amount'>) => ({
    own_ip: 'Its own IP', ports: `${o.amount} more ports`, memory: `${fmtMb(o.amount)} more memory`, disk: `${fmtMb(o.amount)} more disk`, questions: 'Unlimited assistant questions',
}[o.kind] ?? o.kind);

export const listProducts = () => all<ProductRow>('SELECT * FROM products ORDER BY sort, id');
export const getProduct = (id: number) => one<ProductRow>('SELECT * FROM products WHERE id = ?', id);
export const locationsOf = (productId: number) => all<LocationRow>('SELECT * FROM product_locations WHERE product_id = ?', productId);
export const optionsOf = (productId: number) => all<OptionRow>('SELECT * FROM product_options WHERE product_id = ? ORDER BY id', productId);
const nodeOf = (id: number) => one<NodeRow>('SELECT * FROM nodes WHERE id = ?', id);

/** What a product's pool can run, in words */
export const runsText = (runs: string | null) => {
    if (!runs) return 'Games and apps';
    try {
        const r = JSON.parse(runs);
        const kind = r.kind === 'games' ? 'Only games' : r.kind === 'apps' ? 'Only apps' : 'Games and apps';
        if (!r.only?.length) return kind;
        return `Only ${r.only.map((o: string) => onlyLabel(o)).join(', ')}`;
    } catch {
        return 'Games and apps';
    }
};
export const onlyLabel = (o: string) => {
    const [k, v] = [o.slice(0, o.indexOf(':')), o.slice(o.indexOf(':') + 1)];
    if (k === 'group') return `every ${v.replace(/^\w/, (c) => c.toUpperCase())} kind`;
    if (k === 'category') return `${v}`;
    if (k === 'game') return one<{ name: string }>('SELECT name FROM games WHERE id = ?', Number(v))?.name ?? 'a game';
    if (k === 'app') return v;
    return o;
};

export const productPublic = (p: ProductRow, opts: { buyer?: boolean } = {}) => {
    const locs = locationsOf(p.id).filter((l) => !opts.buyer || l.sold);
    const opt = optionsOf(p.id).filter((o) => !opts.buyer || o.sold);
    const s = shopSettings();
    const prices = locs.map((l) => l.price).filter((x): x is number => x !== null);
    const credits = locs.map((l) => l.credits).filter((x): x is number => x !== null);
    return {
        id: p.id, name: p.name, kind: p.kind,
        size: { memory: p.memory, disk: p.disk, cpu: p.cpu, servers: p.servers, ports: p.ports },
        sql: !!p.sql, questions: p.questions, runs: p.runs ? JSON.parse(p.runs) : null, runsText: runsText(p.runs),
        recipe: p.recipe, period: p.period, yearlyOff: p.yearly_off, trialDays: p.trial_days, public: !!p.public, sort: p.sort,
        from: prices.length ? Math.min(...prices) : null, fromText: prices.length ? money(Math.min(...prices)) : (credits.length ? '' : 'Free'),
        fromCredits: s.credits.on && credits.length ? Math.min(...credits) : null,
        locations: locs.map((l) => {
            const n = nodeOf(l.node_id);
            return { nodeId: l.node_id, name: n ? nodeName(n) : '?', price: l.price, credits: s.credits.on ? l.credits : null, moving: l.moving, sold: !!l.sold };
        }),
        options: opt.map((o) => ({ id: o.id, kind: o.kind, amount: o.amount, label: optionLabel(o), price: o.price, credits: s.credits.on ? o.credits : null, most: o.most, sold: !!o.sold })),
        active: one<any>('SELECT COUNT(*) AS n FROM shop_subs WHERE product_id = ? AND status IN (\'active\', \'failed\')', p.id).n as number,
    };
};
const intOrNull = (v: unknown, what: string) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new UserError(`${what} must be a number.`);
    return Math.floor(n);
};
/** Saves a product with its locations and options (the host's product page) */
export const saveProduct = (id: number | null, input: any) => tx(() => {
    const name = String(input.name ?? '').trim().slice(0, 48);
    if (!name) throw new UserError('Give the plan a name.');
    const size = input.size ?? {};
    const row = [
        name, String(input.kind ?? 'pool').slice(0, 32), intOrNull(size.memory, 'Memory'), intOrNull(size.disk, 'Disk'), intOrNull(size.cpu, 'CPU'),
        intOrNull(size.servers, 'Servers and apps'), intOrNull(size.ports, 'Ports'), input.sql === false ? 0 : 1, intOrNull(input.questions, 'Assistant questions'),
        input.runs ? JSON.stringify({ kind: ['games', 'apps'].includes(input.runs.kind) ? input.runs.kind : 'both', only: Array.isArray(input.runs.only) ? input.runs.only.map(String).slice(0, 100) : [] }) : null,
        input.recipe ? String(input.recipe).slice(0, 64) : null, periodOf(input.period),
        Math.min(90, intOrNull(input.yearlyOff, 'Yearly discount') ?? 0), Math.min(90, intOrNull(input.trialDays, 'Free days') ?? 0), input.public === false ? 0 : 1,
    ];
    let pid = id;
    if (pid) {
        if (!getProduct(pid)) throw new UserError('That plan isn\'t there any more.');
        run('UPDATE products SET name = ?, kind = ?, memory = ?, disk = ?, cpu = ?, servers = ?, ports = ?, sql = ?, questions = ?, runs = ?, recipe = ?, period = ?, yearly_off = ?, trial_days = ?, public = ? WHERE id = ?', ...row, pid);
    } else {
        const sort = (one<{ m: number }>('SELECT COALESCE(MAX(sort), 0) AS m FROM products')?.m ?? 0) + 1;
        pid = Number(run('INSERT INTO products (name, kind, memory, disk, cpu, servers, ports, sql, questions, runs, recipe, period, yearly_off, trial_days, public, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...row, sort, Date.now()).lastInsertRowid);
    }
    if (Array.isArray(input.locations)) {
        run('DELETE FROM product_locations WHERE product_id = ?', pid);
        for (const l of input.locations) {
            if (!nodeOf(Number(l.nodeId))) continue;
            run('INSERT INTO product_locations (product_id, node_id, price, credits, moving, sold) VALUES (?, ?, ?, ?, ?, ?)', pid, Number(l.nodeId),
                intOrNull(l.price, 'Price'), intOrNull(l.credits, 'Price in credits'), ['plan', 'free', 'no'].includes(l.moving) ? l.moving : 'plan', l.sold === false ? 0 : 1);
        }
    }
    if (Array.isArray(input.options)) {
        const keep = new Set<number>();
        for (const o of input.options) {
            if (!OPTION_KINDS.includes(o.kind)) continue;
            const vals = [o.kind, Math.max(1, intOrNull(o.amount, 'Amount') ?? 1), intOrNull(o.price, 'Price'), intOrNull(o.credits, 'Price in credits'), Math.max(1, intOrNull(o.most, 'Most') ?? 1), o.sold === false ? 0 : 1];
            if (o.id && one('SELECT id FROM product_options WHERE id = ? AND product_id = ?', Number(o.id), pid)) {
                run('UPDATE product_options SET kind = ?, amount = ?, price = ?, credits = ?, most = ?, sold = ? WHERE id = ?', ...vals, Number(o.id));
                keep.add(Number(o.id));
            } else {
                keep.add(Number(run('INSERT INTO product_options (product_id, kind, amount, price, credits, most, sold) VALUES (?, ?, ?, ?, ?, ?, ?)', pid, ...vals).lastInsertRowid));
            }
        }
        for (const o of optionsOf(pid)) if (!keep.has(o.id)) run('DELETE FROM product_options WHERE id = ?', o.id);
    }
    return getProduct(pid)!;
});
export const deleteProduct = (id: number) => {
    const n = one<any>('SELECT COUNT(*) AS n FROM shop_subs WHERE product_id = ? AND status IN (\'active\', \'failed\')', id).n;
    if (n) throw new UserError(`${n} pool${n === 1 ? ' is' : 's are'} on this plan. Stop selling it instead (untick its locations).`);
    run('DELETE FROM products WHERE id = ?', id);
};
export const moveProduct = (id: number, up: boolean) => {
    const list = listProducts();
    const i = list.findIndex((p) => p.id === id);
    const j = up ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= list.length) return;
    run('UPDATE products SET sort = ? WHERE id = ?', list[j].sort, list[i].id);
    run('UPDATE products SET sort = ? WHERE id = ?', list[i].sort, list[j].id);
};

//MARK: Prices
/** Picked options: { [optionId]: count } (an own IP or unlimited questions: 1) */
export type Picked = Record<string, number>;
export type Quote = { money: number | null, credits: number | null, lines: { what: string, money: number | null, credits: number | null }[], size: PoolSize, ownIp: boolean, questions: number | null };
/** What a plan at a location with some options costs a period, and what it gives */
/** How a plan is paid: every month, every 3 months, or every year (its prices are per month) */
export type Period = 'month' | 'quarter' | 'year';
export const periodOf = (p: unknown): Period => (p === 'year' ? 'year' : p === 'quarter' ? 'quarter' : 'month');
export const monthsOf = (p: Period) => (p === 'year' ? 12 : p === 'quarter' ? 3 : 1);
export const quote = (product: ProductRow, nodeId: number, picked: Picked = {}, period: Period = periodOf(product.period)): Quote => {
    const loc = locationsOf(product.id).find((l) => l.node_id === nodeId && l.sold);
    if (!loc) throw new UserError(`${product.name} isn't sold at that location.`);
    const s = shopSettings();
    let m: number | null = loc.price;
    let c: number | null = s.credits.on ? loc.credits : null;
    const n = nodeOf(nodeId);
    const lines: Quote['lines'] = [{ what: `${product.name} · ${n ? nodeName(n) : ''}`, money: loc.price, credits: c }];
    const size: PoolSize = { memory: product.memory, disk: product.disk, cpu: product.cpu, servers: product.servers, ports: product.ports };
    let ownIp = false;
    //-1: unlimited (a product with no number, or the option)
    let questions: number | null = product.questions ?? -1;
    for (const o of optionsOf(product.id)) {
        const count = Math.max(0, Math.min(o.most, Math.floor(Number(picked[o.id] ?? 0))));
        if (!count || !o.sold) continue;
        const om = o.price === null ? null : o.price * count;
        const oc = c === null || o.credits === null ? null : o.credits * count;
        //an option without a money price can't be paid with money, and the other way round
        m = m === null || om === null ? (o.price === null ? null : m) : m + om;
        c = c === null || oc === null ? null : c + oc;
        lines.push({ what: count > 1 ? `${optionLabel(o)} × ${count}` : optionLabel(o), money: om, credits: oc });
        if (o.kind === 'own_ip') ownIp = true;
        if (o.kind === 'ports' && size.ports !== null) size.ports += o.amount * count;
        if (o.kind === 'memory' && size.memory !== null) size.memory += o.amount * count;
        if (o.kind === 'disk' && size.disk !== null) size.disk += o.amount * count;
        if (o.kind === 'questions') questions = -1;
    }
    //paid every 3 months or every year: that many months (a year cheaper by the plan's yearly discount)
    if (period !== 'month') {
        const f = monthsOf(period) * (period === 'year' ? (100 - (product.yearly_off ?? 0)) / 100 : 1);
        if (m !== null) m = Math.round(m * f);
        if (c !== null) c = Math.round(c * f);
        for (const l of lines) {
            if (l.money !== null) l.money = Math.round(l.money * f);
            if (l.credits !== null) l.credits = Math.round(l.credits * f);
        }
    }
    return { money: m, credits: c, lines, size, ownIp, questions };
};
/** A coupon, if it can be used for this product now */
export type CouponRow = { id: number, code: string, percent: number | null, amount: number | null, lasts: string, most: number | null, used: number, ends_at: number | null, product_id: number | null, active: number, created_at: number };
export const findCoupon = (code: unknown, productId?: number) => {
    const c = one<CouponRow>('SELECT * FROM coupons WHERE code = ? AND active = 1', String(code ?? '').trim());
    if (!c) throw new UserError('That coupon isn\'t valid.');
    if (c.ends_at && c.ends_at < Date.now()) throw new UserError('That coupon has ended.');
    if (c.most !== null && c.used >= c.most) throw new UserError('That coupon has been used up.');
    if (c.product_id && productId && c.product_id !== productId) throw new UserError('That coupon is for another plan.');
    return c;
};
export const applyCoupon = (cents: number | null, c: CouponRow | null) => {
    if (cents === null || !c) return cents;
    if (c.percent) return Math.max(0, Math.round(cents * (100 - c.percent) / 100));
    if (c.amount) return Math.max(0, cents - c.amount);
    return cents;
};
const couponMonths = (c: CouponRow) => (c.lasts === 'forever' ? null : c.lasts === 'months3' ? 3 : 1);

//MARK: Gateways (ways to pay)
export type Order = { id: number, user_id: number, sub_id: number | null, what: string, amount: number, credits: number, pay: string, ref: string | null, status: string, data: string, created_at: number };
export type SubRow = {
    id: number, user_id: number, pool_id: number | null, product_id: number | null, node_id: number | null, options: string, price: number | null, credits: number | null,
    pay: string, ref: string | null, period: string, status: string, coupon: string | null, coupon_left: number | null, paid_until: number | null, failed_at: number | null, created_at: number,
};
/**
 * A way to pay. checkout() either pays at once (credits) or gives a page to send the person to (Stripe, PayPal); that
 * page's answer comes back through a webhook and calls orderPaid(). Gateways that renew by themselves (cards) call
 * renewed() / renewFailed() from their webhooks; the others are charged by gmAdmin when a plan is due (credits).
 */
export type Gateway = {
    id: string;
    name: string;
    from: 'built in' | 'extension';
    /** set up and turned on by the host */
    ready: () => boolean;
    /** money (cents in the shop's currency) or credits */
    takes: 'money' | 'credits';
    checkout: (order: Order, o: { user: UserRow, returnUrl: string, renews: boolean, period: string }) => Promise<{ paid: true, ref?: string } | { redirect: string }>;
    /** charge for one renewal (gateways that don't renew by themselves) */
    charge?: (sub: SubRow, amount: number, what: string) => Promise<boolean>;
    /** change the price of a plan that renews by itself; the difference for the rest of the period is charged now */
    change?: (sub: SubRow, price: number, diff: number) => Promise<void>;
    cancel?: (sub: SubRow) => Promise<void>;
    refund?: (order: Order) => Promise<void>;
    /** the gateway's own page for changing the card or seeing receipts */
    portal?: (user: UserRow, returnUrl: string) => Promise<string>;
};
const gatewaysList = new Map<string, Gateway>();
export const registerGateway = (g: Gateway) => { gatewaysList.set(g.id, g); };
export const unregisterGateway = (id: string) => { gatewaysList.delete(id); };
export const gateway = (id: string) => gatewaysList.get(id);
export const gateways = () => [...gatewaysList.values()];
export const readyGateways = () => gateways().filter((g) => g.ready() && (g.takes !== 'credits' || shopSettings().credits.on));

//the wallet: paid at once, renewed by gmAdmin from the balance
registerGateway({
    id: 'credits', name: 'Credits wallet', from: 'built in', takes: 'credits',
    ready: () => shopSettings().credits.on,
    checkout: async (order) => {
        spendCredits(order.user_id, order.credits, order.what, `order:${order.id}`);
        return { paid: true, ref: `order:${order.id}` };
    },
    charge: async (sub, amount, what) => {
        if (!shopSettings().credits.renew || balanceOf(sub.user_id) < amount) return false;
        spendCredits(sub.user_id, amount, what, `renew:${sub.id}:${sub.paid_until}`);
        return true;
    },
    change: async (sub, _price, diff) => {
        if (diff > 0) spendCredits(sub.user_id, diff, 'Plan changed (the difference)', `change:${sub.id}:${Date.now()}`);
        else if (diff < 0) walletMove(sub.user_id, -diff, 'refund', 'Plan changed (the difference back)', `change:${sub.id}:${Date.now()}`);
    },
    refund: async (order) => { walletMove(order.user_id, order.credits, 'refund', `Refund: ${order.what}`, `refund:${order.id}`); },
});

//MARK: Buying
const periodMs = (period: string, from = Date.now()) => {
    const d = new Date(from);
    if (period === 'year') d.setFullYear(d.getFullYear() + 1);
    else d.setMonth(d.getMonth() + (period === 'quarter' ? 3 : 1));
    return d.getTime() - from;
};
export const getOrder = (id: number) => one<Order>('SELECT * FROM orders WHERE id = ?', id);
export const getSub = (id: number) => one<SubRow>('SELECT * FROM shop_subs WHERE id = ?', id);
const userById = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);

/**
 * Buys a plan: { productId, nodeId, options, pay, coupon, period }. Free plans and credits are done at once; card
 * and PayPal give a page to send the person to.
 */
export const checkout = async (user: UserRow, input: any, returnUrl: string) => {
    const s = shopSettings();
    if (!s.on) throw new UserError('The shop isn\'t open.');
    const product = getProduct(Number(input.productId));
    if (!product || !product.public) throw new UserError('That plan isn\'t for sale.');
    const nodeId = Number(input.nodeId);
    const period = periodOf(product.period);
    const q = quote(product, nodeId, input.options ?? {}, period);
    //the location has the ports for it (never paid for a pool that can't be made)
    const { freeNodePorts } = await import('./nodePools');
    if (q.size.ports && freeNodePorts(nodeId) < q.size.ports) throw new UserError('That location is full right now. Pick another one, or ask the host.');
    const coupon = input.coupon ? findCoupon(input.coupon, product.id) : null;
    const free = (q.money ?? 0) === 0 && (q.credits ?? 0) === 0 && q.money !== null;
    const payId = free ? 'free' : String(input.pay ?? '');
    const g = free ? null : gateway(payId);
    if (!free && (!g || !g.ready() || !readyGateways().includes(g))) throw new UserError('Pick a way to pay.');
    if (g?.takes === 'credits' && q.credits === null) throw new UserError('This plan can\'t be paid with credits.');
    if (g?.takes === 'money' && q.money === null) throw new UserError('This plan can only be paid with credits.');
    const amount = g?.takes === 'money' ? applyCoupon(q.money, coupon) ?? 0 : 0;
    const credits = g?.takes === 'credits' ? applyCoupon(q.credits, coupon) ?? 0 : 0;
    const what = q.lines.map((l) => l.what).join(' + ');
    const data = { kind: 'new', productId: product.id, nodeId, options: input.options ?? {}, period, coupon: coupon?.code ?? null, label: input.label ?? null };
    const orderId = Number(run('INSERT INTO orders (user_id, what, amount, credits, pay, status, data, created_at) VALUES (?, ?, ?, ?, ?, \'waiting\', ?, ?)',
        user.id, what, amount, credits, payId, JSON.stringify(data), Date.now()).lastInsertRowid);
    if (free) {
        await orderPaid(orderId, `free:${orderId}`);
        return { done: true, order: orderId, poolId: getOrderSub(orderId)?.pool_id ?? null };
    }
    const out = await g!.checkout(getOrder(orderId)!, { user, returnUrl, renews: true, period });
    if ('paid' in out) {
        await orderPaid(orderId, out.ref ?? `order:${orderId}`);
        return { done: true, order: orderId, poolId: getOrderSub(orderId)?.pool_id ?? null };
    }
    return { redirect: out.redirect, order: orderId };
};
const getOrderSub = (orderId: number) => {
    const o = getOrder(orderId);
    return o?.sub_id ? getSub(o.sub_id) : undefined;
};

/** An order was paid (at once, or a gateway's webhook says so): its pool is made, or its change is done */
export const orderPaid = async (orderId: number, ref: string, gatewayRef?: string) => {
    const order = getOrder(orderId);
    if (!order || order.status === 'paid') return;
    const data = JSON.parse(order.data || '{}');
    const user = userById(order.user_id);
    if (!user) return;
    run('UPDATE orders SET status = \'paid\', ref = ? WHERE id = ?', ref, order.id);
    if (data.kind === 'new') {
        const product = getProduct(data.productId);
        if (!product) return;
        const q = quote(product, data.nodeId, data.options, data.period);
        const pool = makePool(user, { nodeId: data.nodeId, label: data.label, kind: 'plan', productId: product.id, size: q.size, sql: !!product.sql, runs: product.runs ? JSON.parse(product.runs) : null, questions: q.questions });
        if (q.ownIp) giveOwnIpFromNode(pool);
        const coupon = data.coupon ? one<CouponRow>('SELECT * FROM coupons WHERE code = ?', data.coupon) : null;
        if (coupon) run('UPDATE coupons SET used = used + 1 WHERE id = ?', coupon.id);
        const subId = Number(run(`INSERT INTO shop_subs (user_id, pool_id, product_id, node_id, options, price, credits, pay, ref, period, status, coupon, coupon_left, paid_until, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`, user.id, pool.id, product.id, data.nodeId, JSON.stringify(data.options ?? {}),
        q.money, q.credits, order.pay, gatewayRef ?? null, data.period, coupon?.code ?? null, coupon ? couponMonths(coupon) : null,
        Date.now() + periodMs(data.period) + (product.trial_days ?? 0) * DAY, Date.now()).lastInsertRowid);
        run('UPDATE orders SET sub_id = ? WHERE id = ?', subId, order.id);
        logActivity({ userId: user.id, event: 'shop:buy', details: order.what });
        emitShopEvent('paid', { userId: user.id, subId, orderId: order.id, product: product.name });
        if (product.recipe) {
            try {
                const { runPoolRecipe } = await import('./poolRecipes');
                await runPoolRecipe(user, pool, product.recipe, {});
            } catch (error) {
                console.warn(`Recipe of ${product.name}: ${(error as Error).message}`);
            }
        }
    } else if (data.kind === 'change') {
        await applyChange(data.subId, data);
    } else if (data.kind === 'pack') {
        walletMove(user.id, data.credits, 'buy', order.what, `pack:${order.id}`);
        emitShopEvent('credits', { userId: user.id, credits: data.credits, orderId: order.id });
    } else if (data.kind === 'renew') {
        const sub = getSub(data.subId);
        if (sub) await renewedNow(sub);
    }
};
export const orderFailed = (orderId: number, why: string) => {
    run('UPDATE orders SET status = \'failed\', data = json_set(data, \'$.why\', ?) WHERE id = ? AND status = \'waiting\'', why, orderId);
};
/** A pool with an own IP from its plan gets one of the node's IPs that can be given whole */
export const giveOwnIpFromNode = async (pool: PoolRow) => {
    const ip = one<{ ip: string }>(`SELECT ip FROM node_ips WHERE node_id = ? AND whole = 1 AND ip NOT IN (SELECT own_ip FROM pools WHERE own_ip IS NOT NULL AND node_id = ?)
        AND ip NOT IN (SELECT ip FROM allocations WHERE node_id = ? AND (server_id IS NOT NULL OR app_id IS NOT NULL OR (pool_id IS NOT NULL AND pool_id != ?)))`, pool.node_id, pool.node_id, pool.node_id, pool.id)?.ip;
    if (!ip) {
        console.warn(`Pool ${pool.id}: no IP to give whole on its node.`);
        return;
    }
    const { setOwnIp } = await import('./nodePools');
    setOwnIp(pool, ip);
};

/** Buying credits (a pack), paid with money */
export const buyPack = async (user: UserRow, input: any, returnUrl: string) => {
    const s = shopSettings();
    if (!s.credits.on) throw new UserError('Credits aren\'t on.');
    const pack = s.packs[Number(input.pack)];
    if (!pack) throw new UserError('Pick a pack.');
    const g = gateway(String(input.pay ?? ''));
    if (!g || g.takes !== 'money' || !g.ready()) throw new UserError('Pick a way to pay.');
    const what = `${creditsText(pack.credits)}`;
    const orderId = Number(run('INSERT INTO orders (user_id, what, amount, credits, pay, status, data, created_at) VALUES (?, ?, ?, 0, ?, \'waiting\', ?, ?)',
        user.id, `Bought ${what}`, pack.price, g.id, JSON.stringify({ kind: 'pack', credits: pack.credits }), Date.now()).lastInsertRowid);
    const out = await g.checkout(getOrder(orderId)!, { user, returnUrl, renews: false, period: 'once' });
    if ('paid' in out) {
        await orderPaid(orderId, out.ref ?? `order:${orderId}`);
        return { done: true, order: orderId };
    }
    return { redirect: out.redirect, order: orderId };
};

//MARK: Changing and cancelling
/** What a change of plan costs: the difference for what is left of the period, and the new price */
export const changeQuote = (sub: SubRow, input: any) => {
    const product = getProduct(Number(input.productId ?? sub.product_id));
    if (!product) throw new UserError('That plan isn\'t there.');
    const nodeId = Number(input.nodeId ?? sub.node_id);
    const q = quote(product, nodeId, input.options ?? JSON.parse(sub.options || '{}'), periodOf(sub.period));
    const takesCredits = sub.pay === 'credits';
    const oldPrice = takesCredits ? sub.credits ?? 0 : sub.price ?? 0;
    const newPrice = takesCredits ? q.credits : q.money;
    if (newPrice === null) throw new UserError(takesCredits ? 'That can\'t be paid with credits.' : 'That can only be paid with credits.');
    const now = Date.now();
    const left = sub.paid_until && sub.paid_until > now ? sub.paid_until - now : 0;
    const len = periodMs(sub.period, now);
    const diff = Math.round((newPrice - oldPrice) * Math.min(1, left / len));
    //does what is in the pool fit the new plan
    const problems: string[] = [];
    if (sub.pool_id) {
        const u = poolUsage(sub.pool_id);
        if (q.size.servers !== null && u.items > q.size.servers) problems.push(`it has ${u.items} servers and apps, the plan has room for ${q.size.servers}`);
        if (q.size.disk !== null && u.disk > q.size.disk) problems.push(`it uses ${fmtMb(u.disk)} of disk, the plan has ${fmtMb(q.size.disk)}`);
        if (q.size.memory !== null && u.memory > q.size.memory) problems.push(`what runs uses ${fmtMb(u.memory)} of memory, the plan has ${fmtMb(q.size.memory)}`);
        if (product.runs) {
            const r = { runs: product.runs };
            for (const s of all<any>('SELECT s.name, s.game_id, g.name AS gname, g.category FROM servers s JOIN games g ON g.id = s.game_id WHERE s.pool_id = ?', sub.pool_id)) {
                if (!poolRuns(r, { kind: 'server', gameId: s.game_id, gameName: s.gname, category: s.category, groups: [String(s.category).toLowerCase()] })) problems.push(`${s.name} (${s.gname}) isn't allowed on it`);
            }
            for (const a of all<any>('SELECT name, store_id FROM apps WHERE pool_id = ?', sub.pool_id)) {
                if (!poolRuns(r, { kind: 'app', storeId: a.store_id })) problems.push(`${a.name} (an app) isn't allowed on it`);
            }
        }
    }
    return { product, nodeId, quote: q, price: newPrice, diff, takesCredits, problems, period: sub.period };
};
export const changePlan = async (user: UserRow, subId: number, input: any, returnUrl: string) => {
    const sub = getSub(subId);
    if (!sub || sub.user_id !== user.id) throw new UserError('That plan isn\'t yours.');
    if (sub.status === 'cancelled' || sub.status === 'ended') throw new UserError('That plan is cancelled.');
    const c = changeQuote(sub, input);
    if (c.problems.length) throw new UserError(`Not possible: ${c.problems.join('; ')}. Move or delete them first.`);
    const g = gateway(sub.pay);
    const data = { kind: 'change', subId: sub.id, productId: c.product.id, nodeId: c.nodeId, options: input.options ?? JSON.parse(sub.options || '{}'), price: c.price, moveTo: input.moveTo ? Number(input.moveTo) : null };
    if (g?.change) {
        await g.change(sub, c.price, c.diff);
        await applyChange(sub.id, data);
        if (c.diff) run('INSERT INTO orders (user_id, sub_id, what, amount, credits, pay, status, data, created_at) VALUES (?, ?, ?, ?, ?, ?, \'paid\', ?, ?)',
            user.id, sub.id, `Plan changed: ${c.product.name}${c.diff < 0 ? ' (the difference back)' : ' (the difference)'}`, c.takesCredits ? 0 : c.diff, c.takesCredits ? c.diff : 0, sub.pay, JSON.stringify(data), Date.now());
        return { done: true, diff: c.diff };
    }
    //a gateway that can't change a running plan: the difference is paid as an order of its own
    if (c.diff > 0 && g) {
        const orderId = Number(run('INSERT INTO orders (user_id, sub_id, what, amount, credits, pay, status, data, created_at) VALUES (?, ?, ?, ?, ?, ?, \'waiting\', ?, ?)',
            user.id, sub.id, `Plan changed: ${c.product.name} (the difference)`, c.takesCredits ? 0 : c.diff, c.takesCredits ? c.diff : 0, sub.pay, JSON.stringify(data), Date.now()).lastInsertRowid);
        const out = await g.checkout(getOrder(orderId)!, { user, returnUrl, renews: false, period: 'once' });
        if ('paid' in out) {
            await orderPaid(orderId, out.ref ?? `order:${orderId}`);
            return { done: true, diff: c.diff };
        }
        return { redirect: out.redirect };
    }
    await applyChange(sub.id, data);
    return { done: true, diff: 0 };
};
const applyChange = async (subId: number, data: any) => {
    const sub = getSub(subId);
    if (!sub) return;
    const product = getProduct(data.productId);
    if (!product) return;
    const q = quote(product, data.nodeId, data.options, periodOf(sub.period));
    run('UPDATE shop_subs SET product_id = ?, node_id = ?, options = ?, price = ?, credits = ? WHERE id = ?', product.id, data.nodeId, JSON.stringify(data.options ?? {}), q.money, q.credits, sub.id);
    const pool = sub.pool_id ? getPool(sub.pool_id) : undefined;
    if (pool) {
        run('UPDATE pools SET product_id = ?, memory = ?, disk = ?, cpu = ?, servers = ?, ports = ?, sql = ?, runs = ?, questions = ? WHERE id = ?',
            product.id, q.size.memory, q.size.disk, q.size.cpu, q.size.servers, q.size.ports, product.sql, product.runs, q.questions, pool.id);
        const fresh = getPool(pool.id)!;
        //moving to another node: the move gives it its ports and own IP there
        if (data.moveTo && data.moveTo !== fresh.node_id) {
            const { movePool } = await import('./moving');
            await movePool(fresh, data.moveTo, { userId: sub.user_id }).catch((error) => console.warn(`Pool ${pool.id}: ${(error as Error).message}`));
            logActivity({ userId: sub.user_id, event: 'shop:change', details: `${product.name}, moving` });
            return;
        }
        syncPoolPorts(fresh);
        if (q.ownIp && !fresh.own_ip) await giveOwnIpFromNode(fresh);
        if (!q.ownIp && fresh.own_ip) {
            try {
                const { setOwnIp } = await import('./nodePools');
                setOwnIp(fresh, null);
            } catch (error) {
                console.warn(`Pool ${pool.id}: own IP stays: ${(error as Error).message}`);
            }
        }
    }
    logActivity({ userId: sub.user_id, event: 'shop:change', details: `${product.name}` });
    emitShopEvent('changed', { userId: sub.user_id, subId: sub.id, product: product.name });
};
/** Cancels a plan: it runs to the end of what was paid, then its pool ends */
export const cancelPlan = async (user: UserRow | null, subId: number) => {
    const sub = getSub(subId);
    if (!sub || (user && sub.user_id !== user.id)) throw new UserError('That plan isn\'t yours.');
    const g = gateway(sub.pay);
    if (g?.cancel) await g.cancel(sub);
    run('UPDATE shop_subs SET status = \'cancelled\' WHERE id = ?', sub.id);
    logActivity({ userId: sub.user_id, event: 'shop:cancel', details: `plan ${sub.id}` });
    emitShopEvent('cancelled', { userId: sub.user_id, subId: sub.id });
};
export const refundOrder = async (orderId: number) => {
    const order = getOrder(orderId);
    if (!order || order.status !== 'paid') throw new UserError('Only a paid order can be refunded.');
    const g = gateway(order.pay);
    if (!g?.refund) throw new UserError(`${g?.name ?? order.pay} can't refund from here: refund it on its own site.`);
    await g.refund(order);
    run('UPDATE orders SET status = \'refunded\' WHERE id = ?', order.id);
    emitShopEvent('refunded', { userId: order.user_id, orderId: order.id });
};

//MARK: Renewing
/** A plan was paid for another period (a card renewed by itself, or gmAdmin charged the wallet) */
export const renewedNow = async (sub: SubRow) => {
    const until = Math.max(sub.paid_until ?? 0, Date.now()) + periodMs(sub.period, Math.max(sub.paid_until ?? 0, Date.now()));
    const couponLeft = sub.coupon_left === null ? null : Math.max(0, sub.coupon_left - 1);
    run('UPDATE shop_subs SET paid_until = ?, status = \'active\', failed_at = NULL, coupon_left = ? WHERE id = ?', until, couponLeft, sub.id);
    const pool = sub.pool_id ? getPool(sub.pool_id) : undefined;
    if (pool?.status === 'paused') unpausePool(pool);
    emitShopEvent('renewed', { userId: sub.user_id, subId: sub.id });
};
/** A renewal didn't go through: the pool pauses after some days, and is deleted after more */
export const renewFailed = (sub: SubRow, why: string) => {
    if (sub.status !== 'failed') run('UPDATE shop_subs SET status = \'failed\', failed_at = ? WHERE id = ?', Date.now(), sub.id);
    logActivity({ userId: sub.user_id, event: 'shop:failed', details: why });
    emitShopEvent('failed', { userId: sub.user_id, subId: sub.id, why });
};
/** What a renewal costs (with what is left of its coupon) */
const renewPrice = (sub: SubRow) => {
    const coupon = sub.coupon && (sub.coupon_left === null || sub.coupon_left > 0) ? one<CouponRow>('SELECT * FROM coupons WHERE code = ?', sub.coupon) ?? null : null;
    return sub.pay === 'credits' ? applyCoupon(sub.credits, coupon) ?? 0 : applyCoupon(sub.price, coupon) ?? 0;
};
export const shopTick = async () => {
    const s = shopSettings();
    const now = Date.now();
    for (const sub of all<SubRow>('SELECT * FROM shop_subs WHERE status IN (\'active\', \'failed\', \'cancelled\') AND paid_until IS NOT NULL AND paid_until < ?', now)) {
        try {
            const pool = sub.pool_id ? getPool(sub.pool_id) : undefined;
            if (sub.status === 'cancelled') {
                run('UPDATE shop_subs SET status = \'ended\' WHERE id = ?', sub.id);
                if (pool) await endPool(pool, 'its plan was cancelled');
                continue;
            }
            const g = gateway(sub.pay);
            const price = renewPrice(sub);
            //a free plan, and gateways gmAdmin charges itself (the wallet)
            if (sub.status === 'active' && (price === 0 || g?.charge)) {
                const ok = price === 0 || await g!.charge!(sub, price, `Renewed: ${one<{ name: string }>('SELECT name FROM products WHERE id = ?', sub.product_id)?.name ?? 'plan'}`);
                if (ok) {
                    await renewedNow(sub);
                    if (price) run('INSERT INTO orders (user_id, sub_id, what, amount, credits, pay, status, created_at) VALUES (?, ?, ?, ?, ?, ?, \'paid\', ?)',
                        sub.user_id, sub.id, 'Renewed', sub.pay === 'credits' ? 0 : price, sub.pay === 'credits' ? price : 0, sub.pay, now);
                    continue;
                }
                renewFailed(sub, `Not enough ${s.credits.name} to renew.`);
                continue;
            }
            //gateways that renew by themselves say so through their webhook; a day late without a word is a failure
            if (sub.status === 'active' && sub.paid_until! + DAY < now) renewFailed(sub, 'The renewal didn\'t come.');
            const failed = getSub(sub.id)!;
            if (failed.status === 'failed' && failed.failed_at) {
                if (pool && pool.status !== 'paused' && failed.failed_at + s.pauseAfterDays * DAY < now) await pausePool(pool, 'its plan isn\'t paid');
                if (failed.failed_at + (s.pauseAfterDays + s.deleteAfterDays) * DAY < now) {
                    run('UPDATE shop_subs SET status = \'ended\' WHERE id = ?', sub.id);
                    if (pool) await endPool(pool, 'its plan wasn\'t paid');
                }
            }
        } catch (error) {
            console.warn(`Plan ${sub.id}: ${(error as Error).message}`);
        }
    }
};
/** Pay a failed renewal now (from Plans & billing) */
export const payNow = async (user: UserRow, subId: number, returnUrl: string) => {
    const sub = getSub(subId);
    if (!sub || sub.user_id !== user.id) throw new UserError('That plan isn\'t yours.');
    if (sub.status !== 'failed') throw new UserError('That plan is paid.');
    const g = gateway(sub.pay);
    if (!g) throw new UserError('Its way to pay isn\'t there any more. Cancel it and buy it again.');
    const price = renewPrice(sub);
    if (g.charge && await g.charge(sub, price, 'Renewed')) {
        await renewedNow(sub);
        return { done: true };
    }
    const orderId = Number(run('INSERT INTO orders (user_id, sub_id, what, amount, credits, pay, status, data, created_at) VALUES (?, ?, ?, ?, ?, ?, \'waiting\', ?, ?)',
        user.id, sub.id, 'Renewed', sub.pay === 'credits' ? 0 : price, sub.pay === 'credits' ? price : 0, sub.pay, JSON.stringify({ kind: 'renew', subId: sub.id }), Date.now()).lastInsertRowid);
    const out = await g.checkout(getOrder(orderId)!, { user, returnUrl, renews: false, period: 'once' });
    if ('paid' in out) {
        await orderPaid(orderId, out.ref ?? `order:${orderId}`);
        return { done: true };
    }
    return { redirect: out.redirect };
};

//MARK: For the panel
export const subPublic = (sub: SubRow) => {
    const product = sub.product_id ? getProduct(sub.product_id) : undefined;
    const pool = sub.pool_id ? getPool(sub.pool_id) : undefined;
    const n = sub.node_id ? nodeOf(sub.node_id) : undefined;
    const picked: Picked = JSON.parse(sub.options || '{}');
    const opts = product ? optionsOf(product.id).filter((o) => Number(picked[o.id] ?? 0) > 0).map((o) => optionLabel(o)) : [];
    const g = gateway(sub.pay);
    return {
        id: sub.id, status: sub.status, pay: sub.pay, payName: g?.name ?? (sub.pay === 'free' ? 'Free' : sub.pay), period: sub.period,
        product: product ? { id: product.id, name: product.name } : null, options: opts, picked,
        location: n ? { id: n.id, name: nodeName(n) } : null,
        pool: pool ? { id: pool.id, label: pool.label, status: pool.status } : null,
        price: sub.price, credits: sub.credits, priceText: sub.pay === 'credits' ? creditsText(sub.credits) : money(sub.price),
        paidUntil: sub.paid_until, failedAt: sub.failed_at, coupon: sub.coupon,
        portal: !!g?.portal,
    };
};
export const subsOf = (userId: number) => all<SubRow>('SELECT * FROM shop_subs WHERE user_id = ? AND status != \'ended\' ORDER BY id', userId);
export const ordersOf = (userId: number | null, limit = 100, filter = '') => all<Order & { username: string }>(
    `SELECT o.*, u.username FROM orders o JOIN users u ON u.id = o.user_id WHERE (? IS NULL OR o.user_id = ?) AND (? = '' OR o.status = ?) ORDER BY o.id DESC LIMIT ?`,
    userId, userId, filter, filter, limit);
export const orderPublic = (o: Order & { username?: string }) => ({
    id: o.id, user: o.username ?? null, what: o.what, amount: o.amount, credits: o.credits, status: o.status, pay: o.pay,
    payName: gateway(o.pay)?.name ?? (o.pay === 'free' ? 'Free' : o.pay),
    amountText: o.credits ? creditsText(o.credits) : money(o.amount), at: o.created_at, canRefund: o.status === 'paid' && !!gateway(o.pay)?.refund,
});

//MARK: Events (for extensions: give a Discord role when paid, and so on)
type ShopEvent = 'paid' | 'renewed' | 'changed' | 'failed' | 'cancelled' | 'refunded' | 'credits';
const listeners = new Set<(event: ShopEvent, data: any) => void>();
export const onShopEvent = (fn: (event: ShopEvent, data: any) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
const emitShopEvent = (event: ShopEvent, data: any) => {
    for (const fn of listeners) {
        try { fn(event, data); } catch (error) { console.warn(`A shop listener failed: ${(error as Error).message}`); }
    }
    try { emitEvent(`shop.${event}` as any, data); } catch { }
};

//MARK: Coupons
export const listCoupons = () => all<CouponRow>('SELECT * FROM coupons ORDER BY id DESC');
export const saveCoupon = (input: any) => {
    const code = String(input.code ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    if (!code) throw new UserError('Give the coupon a code (letters and numbers).');
    const percent = input.percent ? Math.floor(Number(input.percent)) : null;
    const amount = input.amount ? Math.round(Number(input.amount)) : null;
    if (!percent && !amount) throw new UserError('Give a percentage or an amount off.');
    if (percent !== null && !(percent > 0 && percent <= 100)) throw new UserError('A percentage is from 1 to 100.');
    if (one('SELECT id FROM coupons WHERE code = ?', code)) throw new UserError('There is already a coupon with that code.');
    run('INSERT INTO coupons (code, percent, amount, lasts, most, ends_at, product_id, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
        code, percent, percent ? null : amount, ['once', 'months3', 'forever'].includes(input.lasts) ? input.lasts : 'once',
        input.most ? Math.floor(Number(input.most)) : null, input.endsAt ? Number(input.endsAt) : null, input.productId ? Number(input.productId) : null, Date.now());
};
export const stopCoupon = (id: number) => run('UPDATE coupons SET active = 0 WHERE id = ?', id);
