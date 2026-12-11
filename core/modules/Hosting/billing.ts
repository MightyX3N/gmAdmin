/**
 * Time limits, free servers' settings and the minute tick.
 *
 * - Credits and renewals are kept by Paymenter (paymenter.ts): it tells gmAdmin when something was paid, changed,
 *   not paid or ended. What accounts pay for: one pool each and node classes (pools.ts).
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
import { payUnpaidPool, poolOf } from './pools';
const console = consoleFactory('Hosting:Billing');

export const PERIODS = ['hour', 'day', 'week', 'month', 'year'] as const;
export type Period = typeof PERIODS[number];
export const PERIOD_LABEL: Record<Period, string> = { hour: 'hourly', day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' };
const RUNNING_STATES = ['starting', 'running', 'stopping'];

/** A tier of the upgrade path (the row of per-unit pools has kind 'units') */
export type PlanRow = {
    id: number;
    name: string;
    ports: number | null;
    /** a time limit: minutes per day, week or month */
    time_minutes: number | null;
    time_per: string | null;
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
    /** a pool bought per unit: its size */
    memory: number | null;
    disk: number | null;
    cpu: number | null;
    servers: number | null;
    ports: number | null;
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
    if (amount > 0) payUnpaidPool(userId);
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

//MARK: Plans (the tiers of the upgrade path: see pools.ts)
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
export const getPlan = (id: number) => one<PlanRow>('SELECT * FROM plans WHERE id = ?', id);

//MARK: Locked tiers
/**
 * What the owner of a server on a locked tier can do: start, stop and restart, allowlist and bans (and its admins:
 * owners always manage those, within these permissions). Permission names from AdminStore.
 */
export const LOCKED_PERMISSIONS = ['control.server', 'players.whitelist', 'players.ban', 'players.direct_message', 'players.kick', 'players.warn'];
/** The owner's pool is a locked tier */
export const isLockedOwner = (ownerId: number) => {
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', ownerId);
    if (!user) return false;
    return poolOf(user).locked;
};
export const isLockedServer = (server: Pick<ServerRow, 'owner_id'>) => isLockedOwner(server.owner_id);

//MARK: Time limits and free servers
export type FreeSettings = {
    /** how a tier's time limit counts: while a server runs, or while one exists */
    counts: 'running' | 'exists';
    unused: 'reset' | 'carry';
    /** minutes at most carried over */
    carryMax: number;
    /** the first tier only for accounts with a checked email */
    needEmail: boolean;
    /** remove a server of the first tier not started for this many days (0: never) */
    removeAfterDays: number;
};
const FREE_DEFAULTS: FreeSettings = { counts: 'running', unused: 'reset', carryMax: 600, needEmail: false, removeAfterDays: 14 };
export const freeSettings = (): FreeSettings => {
    try {
        const s = JSON.parse(getSetting('free_settings', '{}'));
        return {
            counts: s.counts === 'exists' ? 'exists' : 'running', unused: s.unused === 'carry' ? 'carry' : 'reset',
            carryMax: Number.isInteger(s.carryMax) ? s.carryMax : FREE_DEFAULTS.carryMax, needEmail: !!s.needEmail,
            removeAfterDays: Number.isInteger(s.removeAfterDays) ? s.removeAfterDays : FREE_DEFAULTS.removeAfterDays,
        };
    } catch {
        return { ...FREE_DEFAULTS };
    }
};
export const saveFreeSettings = (input: any) => {
    const cur = freeSettings();
    const next: FreeSettings = {
        counts: input?.counts === 'exists' ? 'exists' : input?.counts === 'running' ? 'running' : cur.counts,
        unused: input?.unused === 'carry' ? 'carry' : input?.unused === 'reset' ? 'reset' : cur.unused,
        carryMax: clampInt(input?.carryMax ?? cur.carryMax, 0, 60 * 24 * 365, 'Carry over at most'),
        needEmail: !!(input?.needEmail ?? cur.needEmail),
        removeAfterDays: clampInt(input?.removeAfterDays ?? cur.removeAfterDays, 0, 365, 'Remove after'),
    };
    setSetting('free_settings', JSON.stringify(next));
    return next;
};

type TimeLimit = { minutes: number, per: 'day' | 'week' | 'month' };
/** The current period of a time limit, like 2026-12-09, W2026-12-07 or 2026-12 (UTC) */
const periodKey = (per: TimeLimit['per'], ts = Date.now()) => {
    const d = new Date(ts);
    if (per === 'day') return d.toISOString().slice(0, 10);
    if (per === 'month') return d.toISOString().slice(0, 7);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
    return 'W' + monday.toISOString().slice(0, 10);
};
/** When the current period of a time limit ends */
export const freeResetAt = (per: TimeLimit['per']) => {
    const d = new Date();
    if (per === 'day') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    if (per === 'month') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 7);
};
/** The time row of an account for the current period (a new period starts with fresh time, plus what carried over) */
const timeRow = (userId: number, limit: TimeLimit) => {
    const s = freeSettings();
    const key = periodKey(limit.per);
    let row = one<{ period_key: string, used: number, carried: number }>('SELECT * FROM free_time WHERE user_id = ?', userId);
    if (!row) {
        run('INSERT INTO free_time (user_id, period_key, used, carried) VALUES (?, ?, 0, 0)', userId, key);
        row = { period_key: key, used: 0, carried: 0 };
    } else if (row.period_key !== key) {
        const unused = Math.max(0, limit.minutes * 60_000 + row.carried - row.used);
        const carried = s.unused === 'carry' ? Math.min(unused, s.carryMax * 60_000) : 0;
        run('UPDATE free_time SET period_key = ?, used = 0, carried = ? WHERE user_id = ?', key, carried, userId);
        row = { period_key: key, used: 0, carried };
    }
    return row;
};
/** Time left (ms) of an account in this period of its pool's time limit */
export const freeTimeLeftFor = (userId: number, limit: TimeLimit) => {
    const row = timeRow(userId, limit);
    return Math.max(0, limit.minutes * 60_000 + row.carried - row.used);
};
export const freeTimeUse = (userId: number, limit: TimeLimit, ms: number) => {
    timeRow(userId, limit);
    run('UPDATE free_time SET used = used + ? WHERE user_id = ?', ms, userId);
};

/** Can this account make a server on the first tier now? null: yes; else why not */
export const firstTierBlocked = (user: UserRow & { email_checked?: number }) => {
    const s = freeSettings();
    //a checked email can't be asked for while gmAdmin can't send the link (the host can still tick it on the account)
    if (s.needEmail && !user.email_checked && emailReady()) return 'Check your email first (Your account).';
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
        else if (s.target.startsWith('plan:')) users = all<UserRow>('SELECT * FROM users WHERE is_admin = 0').filter((u) => poolOf(u).tier?.id === Number(s.target.slice(5)));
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
        const { poolsTick } = await import('./pools');
        await poolsTick();
        const { extraPoolsTick } = await import('./extraPools');
        await extraPoolsTick();
        await removeIdleFirstTier();
    } finally {
        ticking = false;
    }
};

/** Servers of accounts on the first tier not started for a long time are removed (Free servers) */
const removeIdleFirstTier = async () => {
    const days = freeSettings().removeAfterDays;
    if (!days) return;
    const { poolOf, listTiers } = await import('./pools');
    const first = listTiers()[0];
    if (!first) return;
    const now = Date.now();
    for (const server of all<ServerRow>(`SELECT s.* FROM servers s JOIN users u ON u.id = s.owner_id WHERE u.is_admin = 0 AND s.host_owned = 0 AND s.pool_id IS NULL AND s.state = 'offline' AND s.created_at < ?`, now - days * 86_400_000)) {
        const owner = one<UserRow>('SELECT * FROM users WHERE id = ?', server.owner_id)!;
        const pool = poolOf(owner);
        if (pool.kind !== 'tier' || pool.tier?.id !== first.id) continue;
        const last = one<{ t: number }>(`SELECT MAX(created_at) AS t FROM activity WHERE server_id = ? AND event IN ('server:power.start', 'server:create', 'server:started')`, server.id)?.t ?? server.created_at;
        if (now - last <= days * 86_400_000) continue;
        try {
            const { removeHostedServer } = await import('./hostedServers');
            if (server.gm_server_id) await removeHostedServer(server.gm_server_id, {}, true);
            logActivity({ userId: owner.id, event: 'server:removed-idle', details: `${server.name} wasn't started for ${days} days` });
        } catch (error) {
            console.warn(`Could not remove ${server.name}: ${(error as Error).message}`);
        }
    }
};

export const startBilling = () => {
    setInterval(() => { billingTick().catch((e) => console.error(`Billing: ${(e as Error).message}`)); }, 60_000);
};

//MARK: For the account
/** An account's credits, pool and history, for its Credits & billing page */
export const billingSummary = async (user: UserRow & { code?: string | null, email_checked?: number }) => {
    const { poolPublicOf } = await import('./pools');
    const settings = creditSettings();
    const bal = balanceOf(user.id);
    const pool = poolOf(user);
    const { listClasses } = await import('./pools');
    const sub = pool.sub;
    //what it pays per day (its pool and node classes), and how long the credits last at that
    let perDay = 0;
    if (sub && isPeriod(sub.period) && sub.source === 'credits') perDay += sub.price / (periodMs(sub.period) / 86_400_000);
    const access = all<{ group_id: number, period: string, price: number, paid_until: number | null, source: string }>('SELECT * FROM class_access WHERE user_id = ?', user.id);
    for (const a of access) if (isPeriod(a.period) && a.source === 'credits') perDay += a.price / (periodMs(a.period) / 86_400_000);
    const now = Date.now();
    const renewals = [
        ...(sub && isPeriod(sub.period) && sub.source === 'credits' && sub.paid_until ? [{ what: pool.name, at: sub.paid_until, price: sub.price }] : []),
        ...access.filter((a) => isPeriod(a.period) && a.source === 'credits' && a.paid_until).map((a) => ({
            what: `${listClasses().find((c) => c.id === a.group_id)?.name ?? 'Node class'} nodes`, at: a.paid_until!, price: a.price,
        })),
    ].sort((a, b) => a.at - b.at);
    return {
        credits: bal,
        name: settings.name,
        rates: settings.rates,
        lastsDays: perDay > 0 ? Math.floor(bal.total / perDay) : null,
        pool: poolPublicOf(user),
        renewals,
        unpaid: sub?.status === 'unpaid',
        warn: sub?.status === 'unpaid' || renewals.some((r) => r.at - now < settings.warnDays * 86_400_000 && r.price > bal.total),
        code: accountCode(user),
        email: /@admins\.gmadmin$/.test(user.email) ? null : user.email,
        history: creditHistory(user.id),
        payWith: howToPayList(),
        onEmpty: { rule: settings.onEmpty, graceDays: settings.graceDays },
    };
};
