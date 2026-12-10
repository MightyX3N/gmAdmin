/**
 * Plans, credits and what accounts pay for.
 *
 * - Credits: every change is a row (paid: bought with money; given: from the host or a schedule). Spending takes
 *   given credits first, so what is left of paid credits is what a refund can cover.
 * - A plan gives RAM, storage, CPU and a number of servers (or a whole node). An account buys it with credits
 *   for a period (a subscription); the servers it makes on it share what the plan gives.
 * - Billing: every minute. Plans billed "while the server exists" are paid ahead for each period. Plans billed
 *   "only while it runs" pay for running time: a period is paid when a server starts, and again when it is used up.
 * - When credits run out: the plan's rule or the host's default: remove the servers, stop them and remove them after
 *   a grace period, or keep them but they can't start.
 */
import { defaultCurrency } from './currency';
import { emailReady } from './email';
import crypto from 'node:crypto';
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting, tx } from './db';
import { UserError, type UserRow } from './servers';
import type { NodeRow, ServerRow } from './wings';
import { capacityOf } from './nodeHealth';
import { logActivity } from './activity';
import { howToPayList } from './payments';
const console = consoleFactory('Hosting:Billing');

export const PERIODS = ['hour', 'day', 'week', 'month', 'year'] as const;
export type Period = typeof PERIODS[number];
export const PERIOD_LABEL: Record<Period, string> = { hour: 'hourly', day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' };
const RUNNING_STATES = ['starting', 'running', 'stopping'];

export type PlanRow = {
    id: number;
    name: string;
    kind: 'both' | 'games' | 'apps';
    group_id: number | null;
    whole: number;
    memory: number | null;
    disk: number | null;
    cpu: number | null;
    servers: number | null;
    games: string | null;
    prices: string;
    billed: 'exists' | 'running';
    on_empty: 'default' | 'remove' | 'grace' | 'keep';
    locked: number;
    shareable: number;
    /** what the plan gives of the assistant (JSON, see assistant.ts) */
    assistant?: string | null;
    public: number;
    self_pick: number;
    free: number;
    sort: number;
    created_at: number;
};
export type SubRow = {
    id: number;
    user_id: number;
    plan_id: number;
    /** a period, 'free' (free time), or 'host' (given by the host, nothing to pay) */
    period: Period | 'free' | 'host' | 'external';
    price: number;
    paid_until: number | null;
    paid_left: number;
    last_paid: number;
    last_given: number;
    status: 'active' | 'unpaid';
    unpaid_since: number | null;
    source: string;
    ref: string | null;
    node_id: number | null;
    ticked_at: number | null;
    created_at: number;
};

/** Adds one period to a time (months and years by the calendar) */
export const addPeriod = (ts: number, period: Period) => {
    const d = new Date(ts);
    switch (period) {
        case 'hour': return ts + 3_600_000;
        case 'day': return ts + 86_400_000;
        case 'week': return ts + 7 * 86_400_000;
        case 'month': d.setUTCMonth(d.getUTCMonth() + 1); return d.getTime();
        case 'year': d.setUTCFullYear(d.getUTCFullYear() + 1); return d.getTime();
    }
};
const periodMs = (period: Period, from = Date.now()) => addPeriod(from, period) - from;
const isPeriod = (p: unknown): p is Period => PERIODS.includes(p as Period);

//MARK: Settings
export type CreditSettings = {
    /** what credits are called for accounts */
    name: string;
    /** the host's currency: every price and payment shows in it */
    currency: string;
    /** credits per 1 of it ({ [currency]: rate }; one entry) */
    rates: Record<string, number>;
    /** a payment in a currency without a rate: put in unmatched payments, or convert with today's rate */
    otherCurrencies: 'unmatched' | 'convert';
    /** the default when an account can't pay */
    onEmpty: 'remove' | 'grace' | 'keep';
    graceDays: number;
    /** show the account a warning this many days before a renewal it can't pay */
    warnDays: number;
};
const creditDefaults = (): Omit<CreditSettings, 'currency' | 'rates'> => ({
    name: 'credits', otherCurrencies: 'convert', onEmpty: 'grace', graceDays: 7, warnDays: 3,
});
export const creditSettings = (): CreditSettings => {
    let saved: Partial<CreditSettings> = {};
    try {
        saved = JSON.parse(getSetting('credit_settings', '{}'));
    } catch { }
    //one currency: the saved one (older settings had a rate per currency: the first), or the host's browser's
    const [firstCur, firstRate] = Object.entries(saved.rates ?? {})[0] ?? [];
    const currency = saved.currency ?? firstCur ?? defaultCurrency();
    const rate = saved.rates?.[currency] ?? firstRate ?? 100;
    return { ...creditDefaults(), ...saved, currency, rates: { [currency]: rate } };
};
export const saveCreditSettings = (input: any) => {
    const cur = creditSettings();
    //{ currency, rate }, or (older callers) { rates: { CUR: rate } }: its first
    const [inCur, inRate] = Object.entries(input?.rates ?? {})[0] ?? [];
    const code = String(input?.currency ?? inCur ?? cur.currency).toUpperCase().trim();
    if (!/^[A-Z]{3}$/.test(code) || !(Intl as any).supportedValuesOf('currency').includes(code)) throw new UserError(`"${code}" isn't a currency code (like EUR).`);
    const rate = Number(input?.rate ?? inRate ?? cur.rates[cur.currency]);
    if (!(rate > 0) || rate > 1e9) throw new UserError('Give a rate above 0.');
    const next: CreditSettings = {
        name: String(input?.name ?? cur.name).trim().slice(0, 24) || 'credits',
        currency: code,
        rates: { [code]: rate },
        otherCurrencies: input?.otherCurrencies === 'convert' ? 'convert' : input?.otherCurrencies === 'unmatched' ? 'unmatched' : cur.otherCurrencies,
        onEmpty: ['remove', 'grace', 'keep'].includes(input?.onEmpty) ? input.onEmpty : cur.onEmpty,
        graceDays: clampInt(input?.graceDays ?? cur.graceDays, 0, 365, 'The grace period'),
        warnDays: clampInt(input?.warnDays ?? cur.warnDays, 0, 60, 'Warn the account'),
    };
    setSetting('credit_settings', JSON.stringify(next));
    return next;
};
const clampInt = (v: unknown, min: number, max: number, what: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`${what} must be a whole number from ${min} to ${max}.`);
    return n;
};

/** Today's exchange rates (ECB, through frankfurter.dev), kept for a day */
let fxCache: { day: string, base: string, rates: Record<string, number> }[] = [];
export const fxRate = async (from: string, to: string) => {
    const day = new Date().toISOString().slice(0, 10);
    fxCache = fxCache.filter((c) => c.day === day);
    let entry = fxCache.find((c) => c.base === from);
    if (!entry) {
        const resp = await fetch(`https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(from)}`, { signal: AbortSignal.timeout(10_000) });
        if (!resp.ok) throw new Error(`No exchange rate for ${from} (${resp.status})`);
        const data = await resp.json() as { rates: Record<string, number> };
        entry = { day, base: from, rates: data.rates };
        fxCache.push(entry);
    }
    const r = entry.rates[to];
    if (!r) throw new Error(`No exchange rate from ${from} to ${to}`);
    return r;
};

/**
 * How many credits an amount of money is: the host's rate for that currency, or (if the host chose so)
 * today's rate into a currency that has one. null: the host has no rate for it (it goes to unmatched payments).
 */
export const creditsForMoney = async (amount: number, currency: string): Promise<number | null> => {
    const s = creditSettings();
    const cur = currency.toUpperCase();
    if (s.rates[cur]) return Math.floor(amount * s.rates[cur]);
    if (s.otherCurrencies !== 'convert') return null;
    const [base, rate] = Object.entries(s.rates)[0] ?? [];
    if (!base) return null;
    try {
        return Math.floor(amount * await fxRate(cur, base) * rate);
    } catch (error) {
        console.warn((error as Error).message);
        return null;
    }
};

/** An amount in another currency, in the host's (today's rate), or null when there's no rate */
export const inHostCurrency = async (amount: number, from: string) => {
    const to = creditSettings().currency;
    if (from.toUpperCase() === to) return { amount, currency: to };
    try {
        return { amount: amount * await fxRate(from.toUpperCase(), to), currency: to };
    } catch {
        return null;
    }
};

//MARK: Credits
export const balanceOf = (userId: number) => {
    const rows = all<{ kind: string, n: number }>('SELECT kind, COALESCE(SUM(amount), 0) AS n FROM credits WHERE user_id = ? GROUP BY kind', userId);
    const paid = Math.max(0, rows.find((r) => r.kind === 'paid')?.n ?? 0);
    const given = Math.max(0, rows.find((r) => r.kind === 'given')?.n ?? 0);
    return { paid, given, total: paid + given };
};

/**
 * Adds (or with a negative amount takes away) credits. ref: an id of the payment, so the same payment never counts twice
 * (returns false then). Plans that weren't paid are paid right away when there's enough now.
 */
export const addCredits = (userId: number, amount: number, kind: 'paid' | 'given', what: string, ref?: string | null) => {
    if (!Number.isInteger(amount) || amount === 0) throw new UserError('Give a whole number of credits.');
    if (ref && one('SELECT id FROM credits WHERE ref = ?', ref)) return false;
    if (amount < 0) {
        const bal = balanceOf(userId)[kind];
        if (bal + amount < 0) throw new UserError(`The account has only ${bal} ${kind} credits.`);
    }
    run('INSERT INTO credits (user_id, amount, kind, what, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId, amount, kind, what.slice(0, 200), ref ?? null, Date.now());
    if (amount > 0) payUnpaid(userId);
    return true;
};

/** Takes credits for something: given ones first. Throws when there aren't enough */
export const spend = (userId: number, amount: number, what: string) => {
    if (amount <= 0) return { paid: 0, given: 0 };
    const bal = balanceOf(userId);
    if (bal.total < amount) throw new UserError(`Not enough ${creditSettings().name}: it costs ${amount}, the account has ${bal.total}.`);
    const fromGiven = Math.min(bal.given, amount);
    const fromPaid = amount - fromGiven;
    const now = Date.now();
    if (fromGiven) run('INSERT INTO credits (user_id, amount, kind, what, created_at) VALUES (?, ?, \'given\', ?, ?)', userId, -fromGiven, what, now);
    if (fromPaid) run('INSERT INTO credits (user_id, amount, kind, what, created_at) VALUES (?, ?, \'paid\', ?, ?)', userId, -fromPaid, what, now);
    return { paid: fromPaid, given: fromGiven };
};

/** The credit history of an account: one line per change (a spend from both kinds counts as one) */
export const creditHistory = (userId: number, limit = 50) => {
    const rows = all<{ amount: number, what: string, created_at: number }>(
        'SELECT SUM(amount) AS amount, what, created_at FROM credits WHERE user_id = ? GROUP BY created_at, what ORDER BY created_at DESC, MAX(id) DESC LIMIT ?',
        userId, limit);
    return rows.map((r) => ({ at: r.created_at, what: r.what, amount: r.amount }));
};

/** An account's code for payments (written in a payment message when it was paid with another email), like GM-7K2Q */
export const accountCode = (user: UserRow & { code?: string | null }) => {
    if (user.code) return user.code;
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let i = 0; i < 20; i++) {
        const code = 'GM-' + Array.from(crypto.randomBytes(4), (b) => alphabet[b % alphabet.length]).join('');
        if (!one('SELECT id FROM users WHERE code = ?', code)) {
            run('UPDATE users SET code = ? WHERE id = ?', code, user.id);
            return code;
        }
    }
    throw new Error('Could not make an account code.');
};

//MARK: Plans
export const parsePrices = (plan: Pick<PlanRow, 'prices'>): Partial<Record<Period, number>> => {
    try {
        const raw = JSON.parse(plan.prices || '{}');
        const out: Partial<Record<Period, number>> = {};
        for (const p of PERIODS) if (Number.isInteger(raw[p]) && raw[p] >= 0) out[p] = raw[p];
        return out;
    } catch {
        return {};
    }
};
export const planGames = (plan: Pick<PlanRow, 'games'>): number[] | null => {
    try {
        const v = plan.games ? JSON.parse(plan.games) : null;
        return Array.isArray(v) ? v.filter((x) => Number.isInteger(x)) : null;
    } catch {
        return null;
    }
};
export const listPlans = () => all<PlanRow>('SELECT * FROM plans ORDER BY sort, id');
export const getPlan = (id: number) => one<PlanRow>('SELECT * FROM plans WHERE id = ?', id);
export const freePlan = () => {
    const id = Number(freeSettings().planId);
    return (id && getPlan(id)) || one<PlanRow>('SELECT * FROM plans WHERE free = 1 ORDER BY id LIMIT 1');
};

const intOrNull = (v: unknown, what: string) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new UserError(`${what} must be a whole number.`);
    return n;
};

export const savePlan = (id: number | null, input: any) => {
    const name = String(input?.name ?? '').trim();
    if (!name || name.length > 48) throw new UserError('Give the plan a name (up to 48 characters).');
    const whole = input?.whole ? 1 : 0;
    const prices: Partial<Record<Period, number>> = {};
    for (const p of PERIODS) {
        const v = input?.prices?.[p];
        if (v === null || v === undefined || v === '') continue;
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0) throw new UserError(`The ${PERIOD_LABEL[p]} price must be a whole number of credits.`);
        prices[p] = n;
    }
    const free = input?.free ? 1 : 0;
    if (!free && !Object.keys(prices).length && !input?.hostOnly) {
        //a plan only the host gives out needs no price; any other needs one
        if (input?.self_pick) throw new UserError('Give the plan at least one price, or untick "Accounts can pick it themselves".');
    }
    const games = Array.isArray(input?.games) ? input.games.map(Number).filter((n: number) => Number.isInteger(n)) : null;
    if (games && !games.length) throw new UserError('Pick at least one game, or allow all games.');
    const groupId = input?.groupId ? Number(input.groupId) : null;
    if (groupId && !one('SELECT id FROM node_groups WHERE id = ?', groupId)) throw new UserError('That node group doesn\'t exist.');
    const vals = {
        name,
        kind: ['both', 'games', 'apps'].includes(input?.kind) ? input.kind : 'both',
        group_id: groupId,
        whole,
        memory: whole ? null : intOrNull(input?.memory, 'RAM'),
        disk: whole ? null : intOrNull(input?.disk, 'Storage'),
        cpu: whole ? null : intOrNull(input?.cpu, 'CPU'),
        servers: whole ? null : intOrNull(input?.servers, 'Servers'),
        games: games ? JSON.stringify(games) : null,
        prices: JSON.stringify(prices),
        billed: input?.billed === 'running' ? 'running' : 'exists',
        on_empty: ['default', 'remove', 'grace', 'keep'].includes(input?.onEmpty) ? input.onEmpty : 'default',
        locked: input?.locked ? 1 : 0,
        shareable: input?.shareable === false ? 0 : 1,
        public: input?.public === false ? 0 : 1,
        self_pick: input?.self_pick === false ? 0 : 1,
        free,
    };
    if (!whole && (vals.memory === null || vals.disk === null || vals.servers === null)) {
        throw new UserError('Set the RAM, storage and number of servers the plan gives (or give a whole node).');
    }
    if (whole && !groupId) throw new UserError('Pick the node group whole nodes come from.');
    const cols = Object.keys(vals);
    if (id) {
        if (!getPlan(id)) throw new UserError('That plan doesn\'t exist.');
        run(`UPDATE plans SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(vals), id);
        return id;
    }
    const sort = (one<{ n: number }>('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM plans')?.n ?? 1);
    const res = run(`INSERT INTO plans (${cols.join(', ')}, sort, created_at) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`,
        ...Object.values(vals), sort, Date.now());
    return Number(res.lastInsertRowid);
};

export const deletePlan = (id: number) => {
    const n = one<{ n: number }>('SELECT COUNT(*) AS n FROM subscriptions WHERE plan_id = ?', id)?.n ?? 0;
    if (n) throw new UserError(`${n} account${n === 1 ? ' has' : 's have'} this plan. Move them to another plan first, or hide it from the website.`);
    run('DELETE FROM plans WHERE id = ?', id);
};

/** What a plan gives, in words ("4 GB RAM", "20 GB storage", "1 server", "All games") */
export const planGives = (plan: PlanRow) => {
    const gb = (mb: number) => mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
    const out: string[] = [];
    if (plan.whole) {
        out.push('Whole node');
        const g = plan.group_id ? one<{ name: string }>('SELECT name FROM node_groups WHERE id = ?', plan.group_id)?.name : null;
        if (g) out.push(`${g} machine`);
        out.push('Any number of servers');
    } else {
        if (plan.memory !== null) out.push(`${gb(plan.memory)} RAM`);
        if (plan.disk !== null) out.push(`${gb(plan.disk)} storage`);
        if (plan.cpu) out.push(`${+(plan.cpu / 100).toFixed(2)} CPU core${plan.cpu === 100 ? '' : 's'}`);
        if (plan.servers !== null) out.push(`${plan.servers} server${plan.servers === 1 ? '' : 's'}`);
    }
    const games = planGames(plan);
    if (games) {
        const names = all<{ name: string }>(`SELECT name FROM games WHERE id IN (${games.map(() => '?').join(',')}) ORDER BY name`, ...games).map((g) => g.name);
        out.push(names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));
    } else {
        out.push(plan.kind === 'apps' ? 'Apps only' : plan.kind === 'games' ? 'All games' : 'Games and apps');
    }
    return out;
};

export const planPublic = (plan: PlanRow) => ({
    id: plan.id,
    name: plan.name,
    kind: plan.kind,
    groupId: plan.group_id,
    whole: !!plan.whole,
    memory: plan.memory,
    disk: plan.disk,
    cpu: plan.cpu,
    servers: plan.servers,
    games: planGames(plan),
    prices: parsePrices(plan),
    billed: plan.billed,
    onEmpty: plan.on_empty,
    locked: !!plan.locked,
    shareable: !!plan.shareable,
    public: !!plan.public,
    self_pick: !!plan.self_pick,
    free: !!plan.free,
    gives: planGives(plan),
    accounts: one<{ n: number }>('SELECT COUNT(DISTINCT user_id) AS n FROM subscriptions WHERE plan_id = ?', plan.id)?.n ?? 0,
    serverCount: one<{ n: number }>('SELECT COUNT(*) AS n FROM servers s JOIN subscriptions b ON b.id = s.subscription_id WHERE b.plan_id = ?', plan.id)?.n ?? 0,
});

//MARK: Subscriptions
export const getSub = (id: number) => one<SubRow>('SELECT * FROM subscriptions WHERE id = ?', id);
export const subsOf = (userId: number) => all<SubRow>('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id', userId);
const subServers = (subId: number, excludeServerId = 0) => all<ServerRow>('SELECT * FROM servers WHERE subscription_id = ? AND id != ?', subId, excludeServerId);

/** What a subscription gives (a whole node: what that node has for servers) */
export const subLimits = (sub: SubRow) => {
    const plan = getPlan(sub.plan_id)!;
    if (plan.whole) {
        const node = sub.node_id ? one<NodeRow>('SELECT * FROM nodes WHERE id = ?', sub.node_id) : undefined;
        const cap = node ? capacityOf(node) : { memory: 0, disk: 0, cpu: 0 };
        return { memory: cap.memory, disk: cap.disk, cpu: cap.cpu || null, servers: null as number | null };
    }
    return { memory: plan.memory, disk: plan.disk, cpu: plan.cpu || null, servers: plan.servers };
};
export const subUsage = (subId: number, excludeServerId = 0) => {
    const list = subServers(subId, excludeServerId);
    const running = list.filter((s) => RUNNING_STATES.includes(s.state));
    //apps on the plan count as running (Docker keeps them running) and as servers
    const apps = all<{ memory: number, cpu: number, disk: number }>('SELECT memory, cpu, disk FROM apps WHERE subscription_id = ?', subId);
    return {
        memory: running.reduce((a, s) => a + s.memory, 0) + apps.reduce((a, s) => a + s.memory, 0),
        cpu: running.reduce((a, s) => a + s.cpu, 0) + apps.reduce((a, s) => a + s.cpu, 0),
        disk: list.reduce((a, s) => a + s.disk, 0) + apps.reduce((a, s) => a + s.disk, 0),
        servers: list.length + apps.length,
    };
};
/** A subscription's plan is locked */
export const isLockedSub = (subId: number) => {
    const sub = getSub(subId);
    return !!sub && !!getPlan(sub.plan_id)?.locked;
};

const fmtMb = (mb: number) => mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`;

/** Checks a new or changed server fits in its plan (storage and the number of servers always count; RAM/CPU while running) */
export const checkFitsSub = (sub: SubRow, size: { memory: number, disk: number, cpu: number }, opts: { excludeServerId?: number, gameId?: number, running?: boolean } = {}) => {
    const plan = getPlan(sub.plan_id)!;
    const lim = subLimits(sub);
    const used = subUsage(sub.id, opts.excludeServerId ?? 0);
    if (opts.gameId !== undefined) {
        if (plan.kind === 'apps') throw new UserError(`The ${plan.name} plan is for apps only.`);
        const games = planGames(plan);
        if (games && !games.includes(opts.gameId)) throw new UserError(`The ${plan.name} plan isn't for this game.`);
    }
    if (!opts.excludeServerId && lim.servers !== null && used.servers + 1 > lim.servers) {
        throw new UserError(`Your ${plan.name} plan has room for ${lim.servers} server${lim.servers === 1 ? '' : 's'}, and you have that many.`);
    }
    if (lim.disk !== null && used.disk + size.disk > lim.disk) {
        throw new UserError(`Not enough storage left in your ${plan.name} plan: ${fmtMb(Math.max(0, lim.disk - used.disk))} free of ${fmtMb(lim.disk)}.`);
    }
    if (lim.memory !== null && size.memory > lim.memory) throw new UserError(`That's more RAM than your ${plan.name} plan has (${fmtMb(lim.memory)}).`);
    if (lim.cpu !== null && size.cpu > lim.cpu) throw new UserError(`That's more CPU than your ${plan.name} plan has (${lim.cpu}%).`);
    if (lim.cpu !== null && size.cpu === 0) throw new UserError(`Choose a CPU limit (your ${plan.name} plan has ${lim.cpu}%).`);
    if (opts.running) {
        if (lim.memory !== null && used.memory + size.memory > lim.memory) {
            throw new UserError(`Not enough RAM free in your ${plan.name} plan to run this: it needs ${fmtMb(size.memory)}, and ${fmtMb(Math.max(0, lim.memory - used.memory))} is free. Stop another server first.`);
        }
        if (lim.cpu !== null && used.cpu + size.cpu > lim.cpu) throw new UserError(`Not enough CPU free in your ${plan.name} plan to run this. Stop another server first.`);
    }
};

/** A free node for a whole-node plan: in the plan's group, allowed to be given whole, with no servers on it */
const freeWholeNode = (plan: PlanRow) => {
    const nodes = all<NodeRow>('SELECT * FROM nodes WHERE whole_allowed = 1 AND whole_user_id IS NULL AND group_id IS ?', plan.group_id);
    return nodes.find((n) => !one('SELECT id FROM servers WHERE node_id = ? LIMIT 1', n.id));
};

/**
 * An account takes a plan: paid with credits now (the first period), given by the host, free time (the free plan),
 * or paid elsewhere (an extension: until a time, extended by each payment).
 */
export const subscribe = (user: UserRow, plan: PlanRow, how: { period?: Period, source?: 'credits' | 'host' | 'free' | string, until?: number, ref?: string, nodeId?: number }) => {
    const source = how.source ?? 'credits';
    return tx(() => {
        let period: SubRow['period'];
        let price = 0;
        if (source === 'credits') {
            if (!isPeriod(how.period)) throw new UserError('Pick how often to pay.');
            const prices = parsePrices(plan);
            if (prices[how.period] === undefined) throw new UserError(`The ${plan.name} plan isn't offered ${PERIOD_LABEL[how.period]}.`);
            period = how.period;
            price = prices[how.period]!;
        } else if (source === 'free') {
            period = 'free';
        } else if (source === 'host') {
            period = 'host';
        } else {
            period = 'external';
        }
        let nodeId: number | null = null;
        if (plan.whole && how.nodeId) {
            nodeId = how.nodeId;
        } else if (plan.whole) {
            const node = freeWholeNode(plan);
            if (!node) throw new UserError(`There's no free machine for the ${plan.name} plan right now. Ask the host.`);
            nodeId = node.id;
        }
        const now = Date.now();
        const res = run(`INSERT INTO subscriptions (user_id, plan_id, period, price, paid_until, paid_left, status, source, ref, node_id, ticked_at, created_at)
            VALUES (?, ?, ?, ?, NULL, 0, 'active', ?, ?, ?, ?, ?)`, user.id, plan.id, period, price, source, how.ref ?? null, nodeId, now, now);
        const sub = getSub(Number(res.lastInsertRowid))!;
        if (source === 'credits') {
            const paid = spend(user.id, price, `${plan.name} · ${PERIOD_LABEL[period as Period]}`);
            if (plan.billed === 'running') {
                run('UPDATE subscriptions SET paid_left = ?, last_paid = ?, last_given = ? WHERE id = ?', periodMs(period as Period), paid.paid, paid.given, sub.id);
            } else {
                run('UPDATE subscriptions SET paid_until = ?, last_paid = ?, last_given = ? WHERE id = ?', addPeriod(now, period as Period), paid.paid, paid.given, sub.id);
            }
        } else if (period === 'external') {
            run('UPDATE subscriptions SET paid_until = ? WHERE id = ?', how.until ?? null, sub.id);
        }
        if (nodeId) run('UPDATE nodes SET whole_user_id = ?, whole_since = ? WHERE id = ?', user.id, now, nodeId);
        logActivity({ userId: user.id, event: 'plan:start', details: `${plan.name} (${period})` });
        return getSub(sub.id)!;
    });
};

/** A plan just taken for a new server that then couldn't be made: it's gone, and paid in full back */
export const cancelNewSub = (subId: number) => {
    const sub = getSub(subId);
    if (!sub) return;
    if (one('SELECT id FROM servers WHERE subscription_id = ? LIMIT 1', subId)) return;
    const plan = getPlan(sub.plan_id);
    tx(() => {
        if (sub.last_paid) run('INSERT INTO credits (user_id, amount, kind, what, created_at) VALUES (?, ?, \'paid\', ?, ?)', sub.user_id, sub.last_paid, `${plan?.name ?? 'Plan'} · back (the server couldn't be made)`, Date.now());
        if (sub.last_given) run('INSERT INTO credits (user_id, amount, kind, what, created_at) VALUES (?, ?, \'given\', ?, ?)', sub.user_id, sub.last_given, `${plan?.name ?? 'Plan'} · back (the server couldn't be made)`, Date.now());
        if (sub.node_id) run('UPDATE nodes SET whole_user_id = NULL, whole_since = NULL WHERE id = ?', sub.node_id);
        run('DELETE FROM subscriptions WHERE id = ?', sub.id);
    });
};

/** Plans are in use: accounts (not the host) make servers on a plan */
export const plansInUse = () => !!one('SELECT id FROM plans LIMIT 1');

/** A subscription paid elsewhere (an extension) gets paid until a later time */
export const extendExternal = (sub: SubRow, until: number) => {
    run('UPDATE subscriptions SET paid_until = MAX(COALESCE(paid_until, 0), ?), status = \'active\', unpaid_since = NULL WHERE id = ?', until, sub.id);
};

/**
 * Ends a subscription: its servers are removed, a whole node is given back.
 * refund: give back the unused part of the last payment (changing plans).
 */
export const endSubscription = async (sub: SubRow, why: string) => {
    const { removeHostedServer } = await import('./hostedServers');
    const { removeApp } = await import('./apps');
    for (const app of all<any>('SELECT * FROM apps WHERE subscription_id = ?', sub.id)) {
        await removeApp(app, false, {}).catch((error) => console.warn(`Could not remove ${app.name}: ${(error as Error).message}`));
    }
    for (const server of subServers(sub.id)) {
        try {
            if (server.gm_server_id) await removeHostedServer(server.gm_server_id, {}, true);
            else run('DELETE FROM servers WHERE id = ?', server.id);
        } catch (error) {
            console.warn(`Could not remove ${server.name}: ${(error as Error).message}`);
        }
    }
    tx(() => {
        if (sub.node_id) run('UPDATE nodes SET whole_user_id = NULL, whole_since = NULL WHERE id = ? AND whole_user_id = ?', sub.node_id, sub.user_id);
        run('DELETE FROM subscriptions WHERE id = ?', sub.id);
    });
    logActivity({ userId: sub.user_id, event: 'plan:end', details: why });
};

/** The unused part of what was last paid for a subscription (given back when changing plans) */
const unusedOf = (sub: SubRow) => {
    if (!isPeriod(sub.period) || sub.status !== 'active') return { paid: 0, given: 0 };
    const total = periodMs(sub.period);
    const left = getPlan(sub.plan_id)?.billed === 'running' ? sub.paid_left : Math.max(0, (sub.paid_until ?? 0) - Date.now());
    const frac = Math.min(1, Math.max(0, left / total));
    return { paid: Math.floor(sub.last_paid * frac), given: Math.floor(sub.last_given * frac) };
};

/**
 * Moves a subscription's servers to another plan (or another period): the new one is paid now, the unused part of
 * the old one is given back. The servers must fit in the new plan.
 */
export const changePlan = async (sub: SubRow, plan: PlanRow, period: Period, actorIsHost: boolean) => {
    if (!plan.self_pick && !actorIsHost) throw new UserError('That plan can only be given by the host.');
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', sub.user_id)!;
    const servers = subServers(sub.id);
    const prices = parsePrices(plan);
    if (prices[period] === undefined) throw new UserError(`The ${plan.name} plan isn't offered ${PERIOD_LABEL[period]}.`);
    if (plan.whole !== getPlan(sub.plan_id)!.whole) throw new UserError('Moving between a whole node and a shared one isn\'t possible: make a new server on the other plan.');
    //check before paying: every server fits in the new plan
    const lim = plan.whole ? null : { memory: plan.memory!, disk: plan.disk!, servers: plan.servers! };
    if (lim) {
        if (servers.length > lim.servers) throw new UserError(`The ${plan.name} plan has room for ${lim.servers} server${lim.servers === 1 ? '' : 's'}; this has ${servers.length}.`);
        const disk = servers.reduce((a, s) => a + s.disk, 0);
        if (disk > lim.disk) throw new UserError(`The servers use ${fmtMb(disk)} of storage; ${plan.name} gives ${fmtMb(lim.disk)}. Make them smaller first.`);
        const big = servers.find((s) => s.memory > lim.memory);
        if (big) throw new UserError(`${big.name} has ${fmtMb(big.memory)} of RAM; ${plan.name} gives ${fmtMb(lim.memory)}. Lower it first.`);
    }
    const games = planGames(plan);
    if (games && servers.some((s) => !games.includes(s.game_id))) throw new UserError(`The ${plan.name} plan isn't for the game of one of these servers.`);
    //the unused part of the old plan counts towards the new one
    const back = unusedOf(sub);
    if (balanceOf(user.id).total + back.paid + back.given < prices[period]!) {
        throw new UserError(`Not enough ${creditSettings().name}: ${plan.name} costs ${prices[period]} ${PERIOD_LABEL[period]}.`);
    }
    const oldPlan = getPlan(sub.plan_id);
    if (back.paid > 0) addCredits(sub.user_id, back.paid, 'paid', `Unused part of ${oldPlan?.name ?? 'a plan'}`);
    if (back.given > 0) addCredits(sub.user_id, back.given, 'given', `Unused part of ${oldPlan?.name ?? 'a plan'}`);
    //a whole node: the new plan keeps the node the servers are on
    const next = subscribe(user, plan, { period, source: 'credits', nodeId: sub.node_id ?? undefined });
    tx(() => {
        run('UPDATE servers SET subscription_id = ? WHERE subscription_id = ?', next.id, sub.id);
        run('UPDATE apps SET subscription_id = ? WHERE subscription_id = ?', next.id, sub.id);
        run('DELETE FROM subscriptions WHERE id = ?', sub.id);
    });
    await syncOwnerPerms(next.id);
    const { syncAppLimits } = await import('./apps');
    await syncAppLimits(next.id);
    logActivity({ userId: user.id, event: 'plan:change', details: `${oldPlan?.name} → ${plan.name}` });
    return getSub(next.id)!;
};

//MARK: Locked plans
/**
 * What the owner of a server on a locked plan can do: start, stop and restart, allowlist and bans (and its admins:
 * owners always manage those, within these permissions). Permission names from AdminStore.
 */
export const LOCKED_PERMISSIONS = ['control.server', 'players.whitelist', 'players.ban', 'players.direct_message', 'players.kick', 'players.warn'];
export const isLockedServer = (server: Pick<ServerRow, 'subscription_id'>) => {
    if (!server.subscription_id) return false;
    const sub = getSub(server.subscription_id);
    return !!sub && !!getPlan(sub.plan_id)?.locked;
};

/** Gives the owners (and people it's shared with) of a subscription's servers the permissions its plan allows */
export const syncOwnerPerms = async (subId: number) => {
    const { ownerPermissions } = await import('./accounts');
    const { sharePermsFor } = await import('./shares');
    const sub = getSub(subId);
    if (!sub) return;
    const locked = !!getPlan(sub.plan_id)?.locked;
    const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', sub.user_id);
    if (!owner) return;
    for (const server of subServers(sub.id)) {
        if (!server.gm_server_id) continue;
        const perms = locked ? ownerPermissions().filter((p) => LOCKED_PERMISSIONS.includes(p)) : ownerPermissions();
        const admin = txCore.adminStore.getAdminByName(owner.username);
        if (admin && !admin.permissions?.includes('all_permissions')) {
            await txCore.adminStore.setAdminServerPerms(owner.username, server.gm_server_id, perms).catch(() => { });
        }
        await sharePermsFor(server, perms);
    }
};

//MARK: Paying and running out
const ruleFor = (plan: PlanRow) => plan.on_empty === 'default' ? creditSettings().onEmpty : plan.on_empty;

const stopServers = async (sub: SubRow, why: string) => {
    const { powerHosted } = await import('./hostedServers');
    for (const server of subServers(sub.id)) {
        if (!server.gm_server_id || !RUNNING_STATES.includes(server.state)) continue;
        await powerHosted(server.gm_server_id, 'stop', why).catch((error) => {
            console.warn(`Could not stop ${server.name}: ${(error as Error).message}`);
        });
    }
};

/** Tries to pay the next period of a subscription; returns false when the account can't */
const payNext = (sub: SubRow, plan: PlanRow) => {
    if (!isPeriod(sub.period)) return false;
    const price = parsePrices(plan)[sub.period] ?? sub.price;
    try {
        return tx(() => {
            const paid = spend(sub.user_id, price, `${subLabel(sub, plan)} · ${PERIOD_LABEL[sub.period as Period]}`);
            if (plan.billed === 'running') {
                run('UPDATE subscriptions SET paid_left = paid_left + ?, price = ?, last_paid = ?, last_given = ?, status = \'active\', unpaid_since = NULL WHERE id = ?',
                    periodMs(sub.period as Period), price, paid.paid, paid.given, sub.id);
            } else {
                //a plan that was unpaid for a while starts its new period now
                const from = sub.status === 'unpaid' ? Date.now() : (sub.paid_until ?? Date.now());
                run('UPDATE subscriptions SET paid_until = ?, price = ?, last_paid = ?, last_given = ?, status = \'active\', unpaid_since = NULL WHERE id = ?',
                    addPeriod(from, sub.period as Period), price, paid.paid, paid.given, sub.id);
            }
            return true;
        });
    } catch (error) {
        if (error instanceof UserError) return false;
        throw error;
    }
};

/** A name for what a subscription pays for: its server (or "Plus · 2 servers") */
const subLabel = (sub: SubRow, plan: PlanRow) => {
    const servers = subServers(sub.id);
    if (servers.length === 1) return servers[0].name;
    return servers.length ? `${plan.name} · ${servers.length} servers` : plan.name;
};

/** An account couldn't pay: the plan's rule (or the host's default) */
const cantPay = async (sub: SubRow, plan: PlanRow) => {
    const rule = ruleFor(plan);
    if (sub.status !== 'unpaid') {
        run('UPDATE subscriptions SET status = \'unpaid\', unpaid_since = ? WHERE id = ?', Date.now(), sub.id);
        logActivity({ userId: sub.user_id, event: 'plan:unpaid', details: plan.name });
    }
    if (rule === 'remove' && plan.billed !== 'running') {
        await endSubscription(sub, `${plan.name} couldn't be paid`);
        return;
    }
    await stopServers(sub, `${plan.name} couldn't be paid`);
};

/** When credits come in: plans that weren't paid are paid now (the servers can start again) */
const payUnpaid = (userId: number) => {
    for (const sub of all<SubRow>('SELECT * FROM subscriptions WHERE user_id = ? AND status = \'unpaid\'', userId)) {
        const plan = getPlan(sub.plan_id);
        if (plan && isPeriod(sub.period)) payNext(sub, plan);
    }
};

/**
 * A server of a subscription is about to start: it must be paid (plans billed while running pay their next
 * period now), and a free server must have free time left. Throws with what to do otherwise.
 */
export const checkPaidToStart = (server: ServerRow) => {
    if (!server.subscription_id) return;
    let sub = getSub(server.subscription_id);
    if (!sub) return;
    const plan = getPlan(sub.plan_id)!;
    const name = creditSettings().name;
    if (sub.period === 'free') {
        const left = freeTimeLeft(sub.user_id);
        if (left <= 0) {
            if (freeSettings().whenUp === 'credits' && switchFreeToCredits(sub, plan)) return;
            throw new UserError('The free time is used up. It starts again when the free time resets, or pick a paid plan.');
        }
        return;
    }
    if (sub.period === 'external' && sub.paid_until !== null && sub.paid_until < Date.now()) {
        throw new UserError('This server\'s plan is paid elsewhere and has run out. Renew it there, then start it again.');
    }
    if (!isPeriod(sub.period)) return;
    if (plan.billed === 'running' && sub.paid_left <= 0) {
        if (!payNext(sub, plan)) throw new UserError(`Not enough ${name} to start: ${plan.name} costs ${sub.price} for the next ${sub.period}.`);
        return;
    }
    if (sub.status === 'unpaid') {
        if (!payNext(sub, plan)) throw new UserError(`This server's plan isn't paid. Get more ${name}, then start it again.`);
        sub = getSub(sub.id)!;
    }
};

/** Free time is up and the host lets it go on with credits: the free plan's shortest priced period */
const switchFreeToCredits = (sub: SubRow, plan: PlanRow) => {
    const prices = parsePrices(plan);
    const period = PERIODS.find((p) => prices[p] !== undefined);
    if (!period) return false;
    try {
        tx(() => {
            const paid = spend(sub.user_id, prices[period]!, `${plan.name} · ${PERIOD_LABEL[period]} (free time used up)`);
            run(`UPDATE subscriptions SET period = ?, price = ?, source = 'credits', last_paid = ?, last_given = ?,
                paid_left = ?, paid_until = ? WHERE id = ?`, period, prices[period], paid.paid, paid.given,
            plan.billed === 'running' ? periodMs(period) : 0, plan.billed === 'running' ? null : addPeriod(Date.now(), period), sub.id);
        });
        return true;
    } catch (error) {
        if (error instanceof UserError) return false;
        throw error;
    }
};

//MARK: Free servers
export type FreeSettings = {
    enabled: boolean;
    planId: number | null;
    /** minutes of free time per period */
    minutes: number;
    per: 'day' | 'week' | 'month';
    perAccount: number;
    counts: 'running' | 'exists';
    unused: 'reset' | 'carry';
    /** minutes at most carried over */
    carryMax: number;
    whenUp: 'stop' | 'credits';
    needEmail: boolean;
    needLinked: boolean;
    notPaying: boolean;
    games: number[] | null;
    /** remove a free server not started for this many days (0: never) */
    removeAfterDays: number;
};
const FREE_DEFAULTS: FreeSettings = {
    enabled: false, planId: null, minutes: 120, per: 'day', perAccount: 1, counts: 'running', unused: 'reset', carryMax: 600,
    whenUp: 'stop', needEmail: false, needLinked: true, notPaying: true, games: null, removeAfterDays: 14,
};
export const freeSettings = (): FreeSettings => {
    try {
        return { ...FREE_DEFAULTS, ...JSON.parse(getSetting('free_settings', '{}')) };
    } catch {
        return { ...FREE_DEFAULTS };
    }
};
export const saveFreeSettings = (input: any) => {
    const cur = freeSettings();
    const planId = input?.planId ? Number(input.planId) : null;
    if (planId && !getPlan(planId)) throw new UserError('That plan doesn\'t exist.');
    const next: FreeSettings = {
        enabled: !!(input?.enabled ?? cur.enabled),
        planId,
        minutes: clampInt(input?.minutes ?? cur.minutes, 1, 60 * 24 * 31, 'Free time'),
        per: ['day', 'week', 'month'].includes(input?.per) ? input.per : cur.per,
        perAccount: clampInt(input?.perAccount ?? cur.perAccount, 1, 20, 'Free servers per account'),
        counts: input?.counts === 'exists' ? 'exists' : input?.counts === 'running' ? 'running' : cur.counts,
        unused: input?.unused === 'carry' ? 'carry' : input?.unused === 'reset' ? 'reset' : cur.unused,
        carryMax: clampInt(input?.carryMax ?? cur.carryMax, 0, 60 * 24 * 365, 'Carry over at most'),
        whenUp: input?.whenUp === 'credits' ? 'credits' : input?.whenUp === 'stop' ? 'stop' : cur.whenUp,
        needEmail: !!(input?.needEmail ?? cur.needEmail),
        needLinked: !!(input?.needLinked ?? cur.needLinked),
        notPaying: !!(input?.notPaying ?? cur.notPaying),
        games: Array.isArray(input?.games) ? input.games.map(Number).filter(Number.isInteger) : null,
        removeAfterDays: clampInt(input?.removeAfterDays ?? cur.removeAfterDays, 0, 365, 'Remove after'),
    };
    if (next.enabled) {
        const plan = next.planId ? getPlan(next.planId) : null;
        if (!plan) throw new UserError('Pick the plan free servers use.');
        if (!plan.free) run('UPDATE plans SET free = 1 WHERE id = ?', plan.id);
    }
    setSetting('free_settings', JSON.stringify(next));
    return next;
};

/** The current free period of a time, like 2026-12-09, 2026-W50 or 2026-12 (UTC) */
const periodKey = (per: FreeSettings['per'], ts = Date.now()) => {
    const d = new Date(ts);
    if (per === 'day') return d.toISOString().slice(0, 10);
    if (per === 'month') return d.toISOString().slice(0, 7);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
    return 'W' + monday.toISOString().slice(0, 10);
};
/** When the current free period ends */
export const freeResetAt = (per = freeSettings().per) => {
    const d = new Date();
    if (per === 'day') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    if (per === 'month') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 7);
};

/** The free time row of an account for the current period (a new period starts with fresh time, plus what carried over) */
const freeRow = (userId: number) => {
    const s = freeSettings();
    const key = periodKey(s.per);
    let row = one<{ period_key: string, used: number, carried: number }>('SELECT * FROM free_time WHERE user_id = ?', userId);
    if (!row) {
        run('INSERT INTO free_time (user_id, period_key, used, carried) VALUES (?, ?, 0, 0)', userId, key);
        row = { period_key: key, used: 0, carried: 0 };
    } else if (row.period_key !== key) {
        const allowance = s.minutes * 60_000;
        const unused = Math.max(0, allowance + row.carried - row.used);
        const carried = s.unused === 'carry' ? Math.min(unused, s.carryMax * 60_000) : 0;
        run('UPDATE free_time SET period_key = ?, used = 0, carried = ? WHERE user_id = ?', key, carried, userId);
        row = { period_key: key, used: 0, carried };
    }
    return row;
};
/** Free time left (ms) of an account in this period */
export const freeTimeLeft = (userId: number) => {
    const s = freeSettings();
    const row = freeRow(userId);
    return Math.max(0, s.minutes * 60_000 + row.carried - row.used);
};
export const freeTimeInfo = (userId: number) => {
    const s = freeSettings();
    const row = freeRow(userId);
    return { left: freeTimeLeft(userId), total: s.minutes * 60_000 + row.carried, per: s.per, resetsAt: freeResetAt(s.per), counts: s.counts };
};

/** Can this account get a free server now? null: yes; else why not */
export const freeServerBlocked = (user: UserRow & { email_checked?: number }, gameId?: number) => {
    const s = freeSettings();
    if (!s.enabled) return 'There are no free servers here.';
    const plan = freePlan();
    if (!plan) return 'There are no free servers here.';
    const have = one<{ n: number }>(`SELECT COUNT(*) AS n FROM servers s JOIN subscriptions b ON b.id = s.subscription_id
        WHERE b.user_id = ? AND b.period = 'free'`, user.id)?.n ?? 0;
    if (have >= s.perAccount) return `You have ${have} free server${have === 1 ? '' : 's'}, the most you can have.`;
    //a checked email can't be asked for while gmAdmin can't send the link (the host can still tick it on the account)
    if (s.needEmail && !user.email_checked && emailReady()) return 'Check your email first (Your account).';
    if (s.needLinked) {
        const admin = txCore.adminStore.getAdminByName(user.username);
        if (!admin?.providers?.citizenfx && !admin?.providers?.steam && !admin?.providers?.discord) return 'Link Steam or Discord to your account first (Your account).';
    }
    if (s.notPaying && one('SELECT id FROM subscriptions WHERE user_id = ? AND period NOT IN (\'free\') LIMIT 1', user.id)) {
        return 'Free servers are for accounts that don\'t pay for a plan.';
    }
    if (gameId !== undefined && s.games && !s.games.includes(gameId)) return 'Free servers aren\'t offered for this game.';
    return null;
};

//MARK: Scheduled credits
export type ScheduleRow = { id: number, target: string, amount: number, every: string, next_at: number | null, created_at: number };
/** When a schedule gives next: once (now), every day, every week on a day (0 = Sunday), every month on a date */
const nextRun = (every: string, after: number) => {
    const d = new Date(after);
    const [kind, arg] = every.split(':');
    if (kind === 'once') return null;
    if (kind === 'day') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    if (kind === 'week') {
        const dow = Number(arg);
        const add = ((dow - d.getUTCDay() + 7) % 7) || 7;
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + add);
    }
    if (kind === 'month') {
        const date = Number(arg);
        const thisMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), date);
        return thisMonth > after ? thisMonth : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, date);
    }
    return null;
};
export const saveSchedule = (id: number | null, input: any) => {
    const target = String(input?.target ?? '');
    if (!/^(all|plan:\d+|user:\d+)$/.test(target)) throw new UserError('Pick who gets the credits.');
    const amount = Number(input?.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw new UserError('Give a whole number of credits.');
    const every = String(input?.every ?? '');
    const m = /^(once|day|week:[0-6]|month:([1-9]|1\d|2[0-8]))$/.exec(every);
    if (!m) throw new UserError('Pick when: once, every day, a day of the week, or a date of the month (1 to 28).');
    const next = every === 'once' ? Date.now() : nextRun(every, Date.now() - 1);
    if (id) run('UPDATE credit_schedules SET target = ?, amount = ?, every = ?, next_at = ? WHERE id = ?', target, amount, every, next, id);
    else run('INSERT INTO credit_schedules (target, amount, every, next_at, created_at) VALUES (?, ?, ?, ?, ?)', target, amount, every, next, Date.now());
};
const runSchedules = () => {
    const now = Date.now();
    for (const s of all<ScheduleRow>('SELECT * FROM credit_schedules WHERE next_at IS NOT NULL AND next_at <= ?', now)) {
        let users: { id: number }[] = [];
        if (s.target === 'all') users = all('SELECT id FROM users');
        else if (s.target.startsWith('plan:')) users = all('SELECT DISTINCT user_id AS id FROM subscriptions WHERE plan_id = ?', Number(s.target.slice(5)));
        else users = all('SELECT id FROM users WHERE id = ?', Number(s.target.slice(5)));
        const what = s.every === 'once' ? 'Credits from the host' : s.every === 'day' ? 'Daily credits from the host'
            : s.every.startsWith('week') ? 'Weekly credits from the host' : 'Monthly credits from the host';
        for (const u of users) {
            try {
                addCredits(u.id, s.amount, 'given', what, `schedule:${s.id}:${s.next_at}:${u.id}`);
            } catch (error) {
                console.warn(`Scheduled credits: ${(error as Error).message}`);
            }
        }
        run('UPDATE credit_schedules SET next_at = ? WHERE id = ?', nextRun(s.every, now), s.id);
    }
};

//MARK: The minute tick
let ticking = false;
export const billingTick = async () => {
    if (ticking) return;
    ticking = true;
    try {
        runSchedules();
        const now = Date.now();
        const settings = creditSettings();
        const free = freeSettings();
        for (const sub of all<SubRow>('SELECT * FROM subscriptions')) {
            const plan = getPlan(sub.plan_id);
            if (!plan) continue;
            const elapsed = Math.max(0, now - (sub.ticked_at ?? now));
            run('UPDATE subscriptions SET ticked_at = ? WHERE id = ?', now, sub.id);
            const servers = subServers(sub.id);
            const anyRunning = servers.some((s) => RUNNING_STATES.includes(s.state));
            try {
                if (sub.period === 'free') {
                    //free time: counted while a server runs, or while one exists
                    if (anyRunning || (free.counts === 'exists' && servers.length)) {
                        freeRow(sub.user_id);
                        run('UPDATE free_time SET used = used + ? WHERE user_id = ?', elapsed, sub.user_id);
                    }
                    if (anyRunning && freeTimeLeft(sub.user_id) <= 0) {
                        if (!(free.whenUp === 'credits' && switchFreeToCredits(sub, plan))) await stopServers(sub, 'The free time is used up');
                    }
                    //not started for a long time: removed
                    if (free.removeAfterDays && !anyRunning) {
                        const last = one<{ t: number }>(`SELECT MAX(created_at) AS t FROM activity WHERE server_id IN (${servers.map(() => '?').join(',') || 'NULL'})
                            AND event IN ('server:power.start', 'server:create', 'server:started')`, ...servers.map((s) => s.id))?.t ?? sub.created_at;
                        if (now - Math.max(last, sub.created_at) > free.removeAfterDays * 86_400_000) await endSubscription(sub, 'Free server not started for a long time');
                    }
                    continue;
                }
                if (sub.period === 'host') continue;
                if (sub.period === 'external') {
                    if (sub.paid_until !== null && sub.paid_until < now) {
                        if (sub.status !== 'unpaid') await cantPay(sub, plan);
                        else if (ruleFor(plan) === 'grace' && sub.unpaid_since && now - sub.unpaid_since > settings.graceDays * 86_400_000) {
                            await endSubscription(sub, `${plan.name} ran out (paid elsewhere)`);
                        }
                    }
                    continue;
                }
                //a free plan in paid mode goes back to free time when a new free period has time again
                if (plan.free && free.enabled && plan.billed !== 'running' && (sub.paid_until ?? 0) <= now && freeTimeLeft(sub.user_id) > 0) {
                    run('UPDATE subscriptions SET period = \'free\', price = 0, source = \'free\', paid_until = NULL WHERE id = ?', sub.id);
                    continue;
                }
                if (plan.billed === 'running') {
                    if (!anyRunning) continue;
                    const left = sub.paid_left - elapsed;
                    run('UPDATE subscriptions SET paid_left = ? WHERE id = ?', Math.max(0, left), sub.id);
                    if (left <= 0 && !payNext({ ...sub, paid_left: 0 }, plan)) await cantPay(sub, plan);
                    continue;
                }
                if (sub.status === 'active' && (sub.paid_until ?? 0) <= now) {
                    if (!payNext(sub, plan)) await cantPay(sub, plan);
                } else if (sub.status === 'unpaid') {
                    const rule = ruleFor(plan);
                    if (rule === 'grace' && sub.unpaid_since && now - sub.unpaid_since > settings.graceDays * 86_400_000) {
                        await endSubscription(sub, `${plan.name} wasn't paid within the grace period`);
                    } else if (rule === 'remove') {
                        await endSubscription(sub, `${plan.name} couldn't be paid`);
                    } else if (anyRunning) {
                        await stopServers(sub, `${plan.name} isn't paid`);
                    }
                }
            } catch (error) {
                console.error(`Billing of plan ${sub.id}: ${(error as Error).message}`);
            }
        }
    } finally {
        ticking = false;
    }
};

export const startBilling = () => {
    setInterval(() => { billingTick().catch((e) => console.error(`Billing: ${(e as Error).message}`)); }, 60_000);
};

//MARK: For the account
/** What an account pays for and when, for its Credits & billing page */
export const billingSummary = (user: UserRow & { code?: string | null, email_checked?: number }) => {
    const settings = creditSettings();
    const bal = balanceOf(user.id);
    const now = Date.now();
    const subs = subsOf(user.id).map((sub) => {
        const plan = getPlan(sub.plan_id)!;
        const servers = subServers(sub.id);
        const runningBilled = plan.billed === 'running';
        let next: number | null = null;
        if (isPeriod(sub.period) && !runningBilled) next = sub.paid_until;
        if (sub.period === 'external') next = sub.paid_until;
        return {
            id: sub.id,
            plan: { id: plan.id, name: plan.name, locked: !!plan.locked, free: !!plan.free, shareable: !!plan.shareable },
            period: sub.period,
            price: sub.price,
            billed: plan.billed,
            status: sub.status,
            unpaidSince: sub.unpaid_since,
            //plans billed while running are never removed for not paying: they just can't start
            graceEnds: sub.status === 'unpaid' && ruleFor(plan) === 'grace' && plan.billed !== 'running' && sub.unpaid_since ? sub.unpaid_since + settings.graceDays * 86_400_000 : null,
            rule: plan.billed === 'running' ? 'keep' : ruleFor(plan),
            next,
            paidLeft: runningBilled ? sub.paid_left : null,
            source: sub.source,
            servers: servers.map((s) => ({ id: s.gm_server_id, name: s.name, state: s.state })),
            limits: subLimits(sub),
            used: subUsage(sub.id),
        };
    });
    //how long the credits last at the current plans (plans billed while running: as if they ran all the time)
    let perDay = 0;
    for (const s of subs) {
        if (!isPeriod(s.period)) continue;
        perDay += s.price / (periodMs(s.period) / 86_400_000);
    }
    const lastsDays = perDay > 0 ? Math.floor(bal.total / perDay) : null;
    //renewals coming up that the credits won't cover
    const warnings = subs.filter((s) => s.status === 'unpaid' || (s.next !== null && isPeriod(s.period) && s.billed === 'exists'
        && s.next - now < settings.warnDays * 86_400_000 && s.price > bal.total));
    const freeSub = subs.find((s) => s.period === 'free');
    return {
        credits: bal,
        name: settings.name,
        rates: settings.rates,
        lastsDays,
        subs,
        warnings: warnings.map((w) => w.id),
        free: freeSub ? freeTimeInfo(user.id) : null,
        code: accountCode(user),
        email: /@admins\.gmadmin$/.test(user.email) ? null : user.email,
        history: creditHistory(user.id),
        payWith: howToPayList(),
        onEmpty: { rule: settings.onEmpty, graceDays: settings.graceDays },
    };
};
