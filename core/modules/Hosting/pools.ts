/**
 * One pool per account: what all its servers and apps share (RAM, storage, CPU, ports, how many).
 *
 * How an account gets its pool (Host area → Pricing):
 * - An upgrade path: tiers the host makes (rows of the plans table, in order). Accounts start on the first tier,
 *   which costs nothing, and upgrade or downgrade with credits. A tier can have a time limit (like 2 hours a day,
 *   counted while a server runs) and can be locked (the owner can only start, stop and restart).
 * - Per unit: a price per GB of RAM, per GB of storage, per CPU core, per server or app and per extra port. Every
 *   account has the free pool; it buys a bigger one, up to the biggest the host allows.
 * - Or the host sets an account's own size (Accounts & hosting), with nothing to pay.
 * What an account pays for its pool is one row of the subscriptions table (paid until, renewed every period).
 *
 * Node classes are node groups with a price: an account that buys a class (or is given it) can move its servers
 * and apps to the nodes of that class. A class without a price is included for everyone.
 */
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting, tx } from './db';
import { getPoolUsage, UserError, type UserRow } from './servers';
import type { NodeRow, ServerRow } from './wings';
import { logActivity } from './activity';
import {
    addCredits, addPeriod, balanceOf, creditSettings, freeSettings, freeTimeLeftFor, freeTimeUse, PERIOD_LABEL, PERIODS, parsePrices, spend,
    type Period, type PlanRow, type SubRow,
} from './billing';
const console = consoleFactory('Hosting:Pools');

const RUNNING_STATES = ['starting', 'running', 'stopping'];
const isPeriod = (p: unknown): p is Period => PERIODS.includes(p as Period);
const periodMs = (period: Period, from = Date.now()) => addPeriod(from, period) - from;
export const fmtMb = (mb: number) => mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const itemsText = (n: number) => n === 1 ? '1 server or app' : `${n} servers and apps`;

export type Size = { memory: number | null, disk: number | null, cpu: number | null, ports: number | null, servers: number | null };

//MARK: Pricing settings
export type Pricing = {
    mode: 'tiers' | 'units';
    /** per unit: credits per period for 1 GB of RAM, 1 GB of storage, 1 CPU core, one server or app, one extra port */
    units: { memory: number, disk: number, cpu: number, server: number, port: number };
    /** the period units are priced for */
    period: Period;
    /** what every account has without paying (MB, MB, %, count) */
    free: { memory: number, disk: number, cpu: number, servers: number, ports: number };
    /** the biggest pool anyone can buy */
    max: { memory: number, disk: number, cpu: number, servers: number, ports: number };
    /** a test pool accounts can ask for (extraPools.ts): a second pool next to theirs, for a while */
    test: {
        on: boolean;
        /** the most they can ask for (MB, MB, %, count, days) */
        max: { memory: number, disk: number, cpu: number, servers: number, days: number };
        /** free, or credits per day it runs: per GB of RAM, per GB of storage, per server or app */
        paid: boolean;
        perDay: { memory: number, disk: number, item: number };
        /** the host looks at requests (off: every request within the most above goes through by itself) */
        accept: boolean;
        /** requests up to this size are given without the host looking at them */
        auto: { on: boolean, memory: number, disk: number, days: number };
        /** when an account can ask again after its last test pool (days; -1: once only) */
        againDays: number;
    };
    /** what a new app starts with when it hasn't run here before (MB) */
    newApp: { memory: number, disk: number };
};
const PRICING_DEFAULTS: Pricing = {
    mode: 'tiers',
    units: { memory: 0, disk: 0, cpu: 0, server: 0, port: 0 },
    period: 'month',
    free: { memory: 1024, disk: 5120, cpu: 100, servers: 1, ports: 1 },
    max: { memory: 32768, disk: 512000, cpu: 800, servers: 20, ports: 20 },
    test: {
        on: false, max: { memory: 8192, disk: 51200, cpu: 400, servers: 4, days: 3 }, accept: true, paid: false, perDay: { memory: 0, disk: 0, item: 0 },
        auto: { on: false, memory: 4096, disk: 20480, days: 1 }, againDays: 30,
    },
    newApp: { memory: 1024, disk: 5120 },
};
export const pricing = (): Pricing => {
    try {
        const s = JSON.parse(getSetting('pricing', '{}'));
        return {
            ...PRICING_DEFAULTS, ...s,
            units: { ...PRICING_DEFAULTS.units, ...s.units },
            free: { ...PRICING_DEFAULTS.free, ...s.free },
            max: { ...PRICING_DEFAULTS.max, ...s.max },
            test: {
                ...PRICING_DEFAULTS.test, ...s.test,
                max: { ...PRICING_DEFAULTS.test.max, ...s.test?.max },
                perDay: { ...PRICING_DEFAULTS.test.perDay, ...s.test?.perDay },
                auto: { ...PRICING_DEFAULTS.test.auto, ...s.test?.auto },
            },
            newApp: { ...PRICING_DEFAULTS.newApp, ...s.newApp },
        };
    } catch {
        return { ...PRICING_DEFAULTS };
    }
};
const wholeNum = (v: unknown, what: string, max = 1e9) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > max) throw new UserError(`${what} must be a whole number from 0.`);
    return n;
};
export const savePricing = (input: any) => {
    const cur = pricing();
    const part = <K extends 'units' | 'free' | 'max'>(key: K, names: Record<string, string>) => {
        const out: any = {};
        for (const [k, label] of Object.entries(names)) out[k] = wholeNum(input?.[key]?.[k] ?? (cur[key] as any)[k], label);
        return out as Pricing[K];
    };
    const next: Pricing = {
        mode: input?.mode === 'units' ? 'units' : input?.mode === 'tiers' ? 'tiers' : cur.mode,
        units: part('units', { memory: 'The price of RAM', disk: 'The price of storage', cpu: 'The price of a CPU core', server: 'The price of a server', port: 'The price of a port' }),
        period: isPeriod(input?.period) ? input.period : cur.period,
        free: part('free', { memory: 'The free RAM', disk: 'The free storage', cpu: 'The free CPU', servers: 'The free servers', ports: 'The free ports' }),
        max: part('max', { memory: 'The biggest RAM', disk: 'The biggest storage', cpu: 'The biggest CPU', servers: 'The most servers', ports: 'The most ports' }),
        test: cur.test,
        newApp: cur.newApp,
    };
    if (input?.test) {
        const t = input.test;
        const num = (v: unknown, fallback: number, what: string, max?: number) => v === undefined ? fallback : wholeNum(v, what, max);
        next.test = {
            on: t.on === undefined ? cur.test.on : !!t.on,
            max: {
                memory: num(t.max?.memory, cur.test.max.memory, 'The most RAM of a test pool'),
                disk: num(t.max?.disk, cur.test.max.disk, 'The most storage of a test pool'),
                cpu: num(t.max?.cpu, cur.test.max.cpu, 'The most CPU of a test pool'),
                servers: num(t.max?.servers, cur.test.max.servers, 'The most servers and apps of a test pool'),
                days: num(t.max?.days, cur.test.max.days, 'How long a test pool can be', 365),
            },
            accept: t.accept === undefined ? cur.test.accept : !!t.accept,
            paid: t.paid === undefined ? cur.test.paid : !!t.paid,
            perDay: {
                memory: num(t.perDay?.memory, cur.test.perDay.memory, 'The price of RAM a day'),
                disk: num(t.perDay?.disk, cur.test.perDay.disk, 'The price of storage a day'),
                item: num(t.perDay?.item, cur.test.perDay.item, 'The price of a server or app a day'),
            },
            auto: {
                on: t.auto?.on === undefined ? cur.test.auto.on : !!t.auto.on,
                memory: num(t.auto?.memory, cur.test.auto.memory, 'The RAM given by itself'),
                disk: num(t.auto?.disk, cur.test.auto.disk, 'The storage given by itself'),
                days: num(t.auto?.days, cur.test.auto.days, 'The days given by itself', 365),
            },
            againDays: t.againDays === undefined ? cur.test.againDays : (Number(t.againDays) === -1 ? -1 : wholeNum(t.againDays, 'Asking again', 3650)),
        };
        if (next.test.max.days < 1) throw new UserError('A test pool lasts at least a day.');
    }
    if (input?.newApp) {
        next.newApp = {
            memory: wholeNum(input.newApp.memory ?? cur.newApp.memory, 'The RAM a new app starts with'),
            disk: wholeNum(input.newApp.disk ?? cur.newApp.disk, 'The storage a new app starts with'),
        };
        if (next.newApp.memory < 64 || next.newApp.disk < 64) throw new UserError('A new app needs at least 64 MB of RAM and of storage.');
    }
    for (const k of ['memory', 'disk', 'cpu', 'servers', 'ports'] as const) {
        if (next.max[k] < next.free[k]) throw new UserError('The biggest pool can\'t be smaller than the free pool.');
    }
    setSetting('pricing', JSON.stringify(next));
    return next;
};

/**
 * The size a new app starts with: what apps of its kind used here at most, with a quarter more (rounded up to 128 MB),
 * else what the host set (Pricing → A new app starts with). Storage: what the host set.
 */
export const appStartSize = (storeId: string) => {
    const p = pricing().newApp;
    const peak = storeId ? one<{ peak_memory: number }>('SELECT peak_memory FROM app_usage WHERE store_id = ? AND peak_memory > 0', storeId)?.peak_memory ?? null : null;
    const memory = peak ? Math.ceil(peak * 1.25 / 128) * 128 : p.memory;
    return { memory, disk: p.disk, measured: peak };
};

//MARK: Tiers
/** The tiers of the upgrade path, first to last (the plans table; the row of "per unit" sizes isn't a tier) */
export const listTiers = () => all<PlanRow>('SELECT * FROM plans WHERE kind != \'units\' ORDER BY sort, id');
export const getTier = (id: number) => one<PlanRow>('SELECT * FROM plans WHERE id = ? AND kind != \'units\'', id);
/** The row subscriptions of per-unit pools point to (made when first needed) */
const unitsPlanId = () => one<{ id: number }>('SELECT id FROM plans WHERE kind = \'units\'')?.id
    ?? Number(run(`INSERT INTO plans (name, kind, prices, public, self_pick, sort, created_at) VALUES ('Per unit', 'units', '{}', 0, 0, -1, ?)`, Date.now()).lastInsertRowid);

/** A pool in words: "4 GB RAM · 20 GB storage · 3 servers" */
export const sizeText = (s: Size) => {
    const out: string[] = [];
    if (s.memory !== null) out.push(`${fmtMb(s.memory)} RAM`);
    if (s.disk !== null) out.push(`${fmtMb(s.disk)} storage`);
    if (s.cpu) out.push(`${+(s.cpu / 100).toFixed(2)} CPU core${s.cpu === 100 ? '' : 's'}`);
    if (s.servers !== null) out.push(plural(s.servers, 'server'));
    if (s.ports !== null) out.push(plural(s.ports, 'port'));
    return out.join(' · ') || 'No limits';
};
export const tierSize = (t: PlanRow): Size => ({ memory: t.memory, disk: t.disk, cpu: t.cpu || null, ports: t.ports ?? null, servers: t.servers });
/** A tier's time limit in words: "2 h a day" */
export const timeText = (t: Pick<PlanRow, 'time_minutes' | 'time_per'>) => {
    if (!t.time_minutes) return null;
    const m = t.time_minutes;
    return `${m % 60 === 0 ? `${m / 60} h` : `${m} min`} a ${t.time_per ?? 'day'}`;
};
export const tierPublic = (t: PlanRow, i = listTiers().findIndex((x) => x.id === t.id)) => ({
    id: t.id,
    name: t.name,
    first: i === 0,
    memory: t.memory, disk: t.disk, cpu: t.cpu, ports: t.ports ?? null, servers: t.servers,
    gives: sizeText(tierSize(t)),
    //the first tier is where accounts start: it costs nothing
    prices: i === 0 ? {} : parsePrices(t),
    time: t.time_minutes ? { minutes: t.time_minutes, per: t.time_per ?? 'day', text: timeText(t) } : null,
    locked: !!t.locked,
    public: !!t.public,
    accounts: i === 0
        ? (one<{ n: number }>('SELECT COUNT(*) AS n FROM users u WHERE u.is_admin = 0 AND COALESCE(u.pool_kind, \'\') != \'own\' AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id)')?.n ?? 0)
        : (one<{ n: number }>('SELECT COUNT(*) AS n FROM subscriptions WHERE plan_id = ?', t.id)?.n ?? 0),
});

const intOrNull = (v: unknown, what: string) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new UserError(`${what} must be a whole number.`);
    return n;
};
export const saveTier = (id: number | null, input: any) => {
    const name = String(input?.name ?? '').trim();
    if (!name || name.length > 48) throw new UserError('Give the tier a name (up to 48 characters).');
    const prices: Partial<Record<Period, number>> = {};
    for (const p of PERIODS) {
        const v = input?.prices?.[p];
        if (v === null || v === undefined || v === '') continue;
        const n = Number(String(v).replace(/[,\s]/g, ''));
        if (!Number.isInteger(n) || n < 0) throw new UserError(`The ${PERIOD_LABEL[p]} price must be a whole number of credits.`);
        prices[p] = n;
    }
    const minutes = input?.time ? intOrNull(input.time.minutes, 'The time limit') : null;
    if (input?.time && !minutes) throw new UserError('Give the time limit in minutes (like 120 for 2 hours).');
    const per = ['day', 'week', 'month'].includes(input?.time?.per) ? input.time.per : 'day';
    const vals = {
        name,
        memory: intOrNull(input?.memory, 'RAM'),
        disk: intOrNull(input?.disk, 'Storage'),
        cpu: intOrNull(input?.cpu, 'CPU'),
        ports: intOrNull(input?.ports, 'Ports'),
        servers: intOrNull(input?.servers, 'Servers and apps'),
        prices: JSON.stringify(prices),
        locked: input?.locked ? 1 : 0,
        public: input?.public === false ? 0 : 1,
        time_minutes: minutes,
        time_per: minutes ? per : null,
    };
    if (vals.memory === null || vals.disk === null || vals.servers === null) throw new UserError('Set the RAM, storage and number of servers and apps of the tier.');
    const cols = Object.keys(vals);
    if (id) {
        if (!getTier(id)) throw new UserError('That tier doesn\'t exist.');
        run(`UPDATE plans SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(vals), id);
        return id;
    }
    const sort = one<{ n: number }>('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM plans')?.n ?? 1;
    return Number(run(`INSERT INTO plans (${cols.join(', ')}, kind, sort, created_at) VALUES (${cols.map(() => '?').join(', ')}, 'both', ?, ?)`,
        ...Object.values(vals), sort, Date.now()).lastInsertRowid);
};
export const deleteTier = (id: number) => {
    const n = one<{ n: number }>('SELECT COUNT(*) AS n FROM subscriptions WHERE plan_id = ?', id)?.n ?? 0;
    if (n) throw new UserError(`${plural(n, 'account')} ${n === 1 ? 'is' : 'are'} on this tier. Move ${n === 1 ? 'it' : 'them'} to another tier first.`);
    run('DELETE FROM plans WHERE id = ?', id);
};
export const moveTier = (id: number, up: boolean) => {
    const list = listTiers();
    const i = list.findIndex((p) => p.id === id);
    const j = i + (up ? -1 : 1);
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((p, n) => run('UPDATE plans SET sort = ? WHERE id = ?', n, p.id));
};

//MARK: An account's pool
export type Pool = {
    /** own: the host set its size; tier: a tier of the upgrade path; units: a size bought per unit (or the free pool);
     * open: no limits (the host's own account, or no pricing set up yet and no size given) */
    kind: 'own' | 'tier' | 'units' | 'open';
    name: string;
    tier: PlanRow | null;
    sub: SubRow | null;
    limits: Size;
    locked: boolean;
    time: { minutes: number, per: 'day' | 'week' | 'month' } | null;
};
export const poolSub = (userId: number) => one<SubRow>('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT 1', userId);
const legacyLimits = (u: UserRow): Size => ({ memory: u.limit_memory, disk: u.limit_disk, cpu: u.limit_cpu, ports: u.limit_ports, servers: (u as any).limit_servers ?? null });
const noLimits: Size = { memory: null, disk: null, cpu: null, ports: null, servers: null };

export const poolOf = (user: UserRow): Pool => {
    const base = { tier: null, sub: null, locked: false, time: null };
    if ((user as any).pool_kind === 'own') return { ...base, kind: 'own', name: 'Its own size', limits: legacyLimits(user) };
    if (user.is_admin) return { ...base, kind: 'open', name: 'No limits', limits: legacyLimits(user) };
    const p = pricing();
    const sub = poolSub(user.id) ?? null;
    if (p.mode === 'units') {
        if (sub && sub.memory !== null) {
            return { ...base, kind: 'units', name: 'Your size', sub, limits: { memory: sub.memory, disk: sub.disk, cpu: sub.cpu || null, ports: sub.ports, servers: sub.servers } };
        }
        const f = p.free;
        return { ...base, kind: 'units', name: 'Free pool', limits: { memory: f.memory, disk: f.disk, cpu: f.cpu || null, ports: f.ports, servers: f.servers } };
    }
    const tiers = listTiers();
    //no tiers yet: the sizes given when the account was made (Accounts & hosting)
    if (!tiers.length) return { ...base, kind: 'open', name: 'Your pool', limits: legacyLimits(user) };
    const tier = (sub && tiers.find((t) => t.id === sub.plan_id)) || tiers[0];
    return {
        kind: 'tier', name: tier.name, tier, sub: sub && sub.plan_id === tier.id ? sub : null, limits: tierSize(tier), locked: !!tier.locked,
        time: tier.time_minutes ? { minutes: tier.time_minutes, per: (tier.time_per as any) ?? 'day' } : null,
    };
};
/** The tier of an account as a list (domains and recipes can be for some tiers) */
export const tierIdsOf = (userId: number) => {
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    const t = user ? poolOf(user).tier : null;
    return t ? [t.id] : [];
};
/**
 * The account with one of its pools as its limits: what the checks in servers.ts and apps read.
 * poolId null: its main pool; otherwise one of its extra pools (extraPools.ts).
 */
export const withPool = <T extends UserRow>(user: T, poolId: number | null = null): T & { limit_servers: number | null } => {
    if (poolId !== null) {
        const p = one<any>('SELECT * FROM pools WHERE id = ? AND user_id = ?', poolId, user.id);
        if (!p) throw new UserError('That pool isn\'t yours, or it has ended.');
        return { ...user, limit_memory: p.memory, limit_disk: p.disk, limit_cpu: p.cpu, limit_ports: p.ports, limit_servers: p.servers };
    }
    const l = poolOf(user).limits;
    return { ...user, limit_memory: l.memory, limit_disk: l.disk, limit_cpu: l.cpu, limit_ports: l.ports, limit_servers: l.servers };
};

/** How many servers and apps one of an account's pools has (main: what is in it and what keeps its place in it) */
export const itemCount = (userId: number, poolId: number | null = null) => getPoolUsage(userId, 0, 0, poolId).items;
/** Refuses one more server or app when the pool has room for no more */
export const checkRoomForOne = (user: UserRow, poolId: number | null = null) => {
    const limit = withPool(user, poolId).limit_servers;
    if (limit === null) return;
    const n = itemCount(user.id, poolId);
    if (n + 1 > limit) {
        throw new UserError(`${poolId === null ? 'Your pool' : 'That pool'} has room for ${itemsText(limit)}, and you have ${n}. ${poolId === null ? 'Upgrade it (Credits & billing), or remove one.' : 'Remove one first.'}`);
    }
};

/** What is in one of an account's pools, each at the size it has there (for "does it still fit") */
export const itemsInPool = (userId: number, poolId: number | null) => {
    const where = poolId === null ? '(pool_id IS NULL OR main_memory IS NOT NULL)' : 'pool_id = ?';
    const mem = poolId === null ? 'CASE WHEN pool_id IS NULL THEN memory ELSE main_memory END' : 'memory';
    const args = poolId === null ? [userId, userId] : [userId, poolId, userId, poolId];
    return all<{ kind: 'server' | 'app', id: number, name: string, memory: number }>(`SELECT 'server' AS kind, id, name, ${mem} AS memory FROM servers WHERE owner_id = ? AND host_owned = 0 AND ${where}
        UNION ALL SELECT 'app' AS kind, id, name, ${mem} AS memory FROM apps WHERE owner_id = ? AND host_owned = 0 AND ${where}`, ...args);
};

/** Whether everything in one of an account's pools fits in a size (for a downgrade or a smaller size) */
export const checkFits = (user: UserRow, size: Size, what: string, poolId: number | null = null) => {
    const used = getPoolUsage(user.id, 0, 0, poolId);
    const n = used.items;
    if (size.servers !== null && n > size.servers) throw new UserError(`${what} has room for ${itemsText(size.servers)}; you have ${n}. Remove some first.`);
    if (size.disk !== null && used.disk > size.disk) throw new UserError(`Your servers and apps use ${fmtMb(used.disk)} of storage; ${what} has ${fmtMb(size.disk)}. Make them smaller first.`);
    if (size.ports !== null && used.ports > size.ports) throw new UserError(`Your servers use ${used.ports} ports; ${what} has ${size.ports}.`);
    const big = itemsInPool(user.id, poolId).find((s) => size.memory !== null && s.memory > size.memory);
    if (big) throw new UserError(`${big.name} has ${fmtMb(big.memory)} of RAM; ${what} has ${fmtMb(size.memory!)}. Lower it first.`);
};

/** The unused part of what was last paid for a pool (given back when it changes) */
const unusedOf = (sub: { period: string, paid_until: number | null, last_paid: number, last_given: number, source: string }) => {
    if (!isPeriod(sub.period) || sub.source !== 'credits') return { paid: 0, given: 0 };
    const frac = Math.min(1, Math.max(0, ((sub.paid_until ?? 0) - Date.now()) / periodMs(sub.period)));
    return { paid: Math.floor(sub.last_paid * frac), given: Math.floor(sub.last_given * frac) };
};
const giveBack = (userId: number, back: { paid: number, given: number }, what: string) => {
    if (back.paid > 0) addCredits(userId, back.paid, 'paid', what);
    if (back.given > 0) addCredits(userId, back.given, 'given', what);
};

/** Owners of servers on a locked tier get fewer permissions: after a tier change, every server gets what it allows */
const syncPerms = async (user: UserRow) => {
    const { ownerPermissions } = await import('./accounts');
    const { sharePermsFor } = await import('./shares');
    const { LOCKED_PERMISSIONS } = await import('./billing');
    const locked = poolOf(user).locked;
    const perms = locked ? ownerPermissions().filter((p) => LOCKED_PERMISSIONS.includes(p)) : ownerPermissions();
    for (const server of all<ServerRow>('SELECT * FROM servers WHERE owner_id = ? AND gm_server_id IS NOT NULL', user.id)) {
        const admin = txCore.adminStore.getAdminByName(user.username);
        if (admin && !admin.permissions?.includes('all_permissions')) {
            await txCore.adminStore.setAdminServerPerms(user.username, server.gm_server_id!, perms).catch(() => { });
        }
        await sharePermsFor(server, perms);
    }
};

/**
 * An account moves to another tier: paid now with credits for a period (what was left of its tier comes back),
 * or given by the host (nothing to pay). The first tier costs nothing. Its servers must fit.
 */
export const chooseTier = async (user: UserRow, tierId: number, how: { period?: Period, byHost?: boolean }) => {
    if (pricing().mode !== 'tiers') throw new UserError('Pools are bought per unit here.');
    const tiers = listTiers();
    const i = tiers.findIndex((t) => t.id === tierId);
    if (i < 0) throw new UserError('No such tier.');
    const tier = tiers[i];
    const cur = poolOf(user);
    if (cur.kind === 'tier' && cur.tier?.id === tier.id && !how.byHost && (user as any).pool_kind !== 'own') throw new UserError(`You are on ${tier.name} already.`);
    checkFits(user, tierSize(tier), tier.name);
    const old = poolSub(user.id);
    const back = old ? unusedOf(old) : { paid: 0, given: 0 };
    let price = 0;
    let period: SubRow['period'] = 'host';
    if (i > 0 && !how.byHost) {
        const prices = parsePrices(tier);
        if (!isPeriod(how.period) || prices[how.period] === undefined) throw new UserError(`Pick how often to pay for ${tier.name}.`);
        period = how.period;
        price = prices[how.period]!;
        if (balanceOf(user.id).total + back.paid + back.given < price) throw new UserError(`Not enough ${creditSettings().name}: ${tier.name} costs ${price} ${PERIOD_LABEL[how.period]}.`);
    }
    tx(() => {
        giveBack(user.id, back, `What was left of ${old ? (one<{ name: string }>('SELECT name FROM plans WHERE id = ?', old.plan_id)?.name ?? 'your pool') : 'your pool'}`);
        run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
        run('UPDATE users SET pool_kind = NULL WHERE id = ?', user.id);
        if (i === 0) return;
        const now = Date.now();
        const res = run(`INSERT INTO subscriptions (user_id, plan_id, period, price, paid_until, status, source, ticked_at, created_at)
            VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`, user.id, tier.id, period, price, isPeriod(period) ? addPeriod(now, period) : null,
        how.byHost ? 'host' : 'credits', now, now);
        if (price) {
            const paid = spend(user.id, price, `${tier.name} · ${PERIOD_LABEL[period as Period]}`);
            run('UPDATE subscriptions SET last_paid = ?, last_given = ? WHERE id = ?', paid.paid, paid.given, Number(res.lastInsertRowid));
        }
    });
    logActivity({ userId: user.id, event: 'pool:tier', details: `${cur.name} → ${tier.name}${how.byHost ? ' (given by the host)' : ''}` });
    await syncPerms(user);
};

/**
 * A tier bought on the billing site (Paymenter): the account is on it while Paymenter says it is paid. The old
 * pool goes (Paymenter worked out what was left of it). ref: the Paymenter service.
 */
export const tierFromBilling = async (user: UserRow, tierId: number, ref: string) => {
    const tier = getTier(tierId);
    if (!tier) throw new UserError('No such tier: save Pricing in gmAdmin again.');
    const now = Date.now();
    tx(() => {
        run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
        run('UPDATE users SET pool_kind = NULL WHERE id = ?', user.id);
        run(`INSERT INTO subscriptions (user_id, plan_id, period, price, paid_until, status, source, ref, ticked_at, created_at)
            VALUES (?, ?, 'external', 0, NULL, 'active', 'paymenter', ?, ?, ?)`, user.id, tier.id, ref, now, now);
    });
    logActivity({ userId: user.id, event: 'pool:tier', details: `${tier.name} (billing site)` });
    await syncPerms(user);
};
/** A size bought on the billing site (per unit): what is missing is the free pool's */
export const unitsFromBilling = async (user: UserRow, size: Record<string, number>, ref: string) => {
    const p = pricing();
    const val = (k: keyof Pricing['free']) => Number.isFinite(size[k]) ? Math.max(p.free[k], Math.min(p.max[k], Math.round(size[k]))) : p.free[k];
    const s = { memory: val('memory'), disk: val('disk'), cpu: val('cpu'), servers: val('servers'), ports: val('ports') };
    const now = Date.now();
    tx(() => {
        run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
        run('UPDATE users SET pool_kind = NULL WHERE id = ?', user.id);
        run(`INSERT INTO subscriptions (user_id, plan_id, period, price, status, source, ref, memory, disk, cpu, servers, ports, ticked_at, created_at)
            VALUES (?, ?, 'external', 0, 'active', 'paymenter', ?, ?, ?, ?, ?, ?, ?, ?)`, user.id, unitsPlanId(), ref, s.memory, s.disk, s.cpu, s.servers, s.ports, now, now);
    });
    logActivity({ userId: user.id, event: 'pool:size', details: `Your pool · ${sizeText({ ...s, cpu: s.cpu || null })} (billing site)` });
    await syncPerms(user);
};
/** What was bought on the billing site ended: back to the first tier (or the free pool) */
export const endBillingSub = async (sub: SubRow, why: string) => fallBack(sub, why);

/** The host gives an account its own size (nothing to pay), from Accounts & hosting */
export const setOwnSize = async (user: UserRow, size: Size) => {
    const old = poolSub(user.id);
    tx(() => {
        if (old) giveBack(user.id, unusedOf(old), 'What was left of your pool (the host set its size)');
        run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
        run(`UPDATE users SET pool_kind = 'own', limit_memory = ?, limit_disk = ?, limit_cpu = ?, limit_ports = ?, limit_servers = ? WHERE id = ?`,
            size.memory, size.disk, size.cpu, size.ports, size.servers, user.id);
    });
    await syncPerms(user);
};

/** What a per-unit size costs per period (only what is above the free pool is paid for) */
export const unitsPrice = (size: { memory: number, disk: number, cpu: number, servers: number, ports: number }) => {
    const p = pricing();
    const over = (k: keyof Pricing['free']) => Math.max(0, size[k] - p.free[k]);
    return Math.ceil(over('memory') / 1024 * p.units.memory + over('disk') / 1024 * p.units.disk + over('cpu') / 100 * p.units.cpu
        + over('servers') * p.units.server + over('ports') * p.units.port);
};

/** An account picks the size of its pool (per unit): the difference for the rest of this period is paid (or given back) now */
export const chooseUnits = async (user: UserRow, input: any) => {
    const p = pricing();
    if (p.mode !== 'units') throw new UserError('Pools are an upgrade path here.');
    const size = {
        memory: wholeNum(input?.memory, 'RAM'), disk: wholeNum(input?.disk, 'Storage'), cpu: wholeNum(input?.cpu ?? p.free.cpu, 'CPU'),
        servers: wholeNum(input?.servers, 'Servers and apps'), ports: wholeNum(input?.ports ?? p.free.ports, 'Ports'),
    };
    for (const k of ['memory', 'disk', 'cpu', 'servers', 'ports'] as const) {
        if (size[k] < p.free[k]) size[k] = p.free[k];
        if (size[k] > p.max[k]) throw new UserError(`That is more than the biggest pool (${sizeText({ ...p.max, cpu: p.max.cpu || null } as Size)}).`);
    }
    checkFits(user, size, 'That size');
    //buying more only while the machines have room for it
    const room = one<{ memory: number, disk: number }>('SELECT COALESCE(SUM(memory), 0) AS memory, COALESCE(SUM(disk), 0) AS disk FROM nodes')!;
    if (size.memory > room.memory || size.disk > room.disk) throw new UserError('The machines here don\'t have room for a pool that big right now.');
    const price = unitsPrice(size);
    const old = poolSub(user.id);
    const name = creditSettings().name;
    const label = `Your pool · ${sizeText({ ...size, cpu: size.cpu || null })}`;
    tx(() => {
        run('UPDATE users SET pool_kind = NULL WHERE id = ?', user.id);
        if (!price) {
            //back to the free pool (or a free size): what was left comes back
            if (old) giveBack(user.id, unusedOf(old), 'What was left of your pool');
            run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
            if (size.memory !== p.free.memory || size.disk !== p.free.disk || size.servers !== p.free.servers || size.cpu !== p.free.cpu || size.ports !== p.free.ports) {
                const now = Date.now();
                run(`INSERT INTO subscriptions (user_id, plan_id, period, price, status, source, memory, disk, cpu, servers, ports, ticked_at, created_at)
                    VALUES (?, ?, 'host', 0, 'active', 'credits', ?, ?, ?, ?, ?, ?, ?)`, user.id, unitsPlanId(), size.memory, size.disk, size.cpu, size.servers, size.ports, now, now);
            }
            return;
        }
        const now = Date.now();
        if (!old || old.source !== 'credits' || !isPeriod(old.period) || old.status !== 'active' || !old.price) {
            if (old) giveBack(user.id, unusedOf(old), 'What was left of your pool');
            if (balanceOf(user.id).total < price) throw new UserError(`Not enough ${name}: that size costs ${price} ${PERIOD_LABEL[p.period]}.`);
            run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
            const paid = spend(user.id, price, label);
            run(`INSERT INTO subscriptions (user_id, plan_id, period, price, paid_until, last_paid, last_given, status, source, memory, disk, cpu, servers, ports, ticked_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'credits', ?, ?, ?, ?, ?, ?, ?)`, user.id, unitsPlanId(), p.period, price, addPeriod(now, p.period),
            paid.paid, paid.given, size.memory, size.disk, size.cpu, size.servers, size.ports, now, now);
            return;
        }
        //the rest of this period at the new price: the difference now
        const frac = Math.min(1, Math.max(0, ((old.paid_until ?? now) - now) / periodMs(old.period as Period)));
        const diff = Math.round((price - old.price) * frac);
        let lastPaid = old.last_paid, lastGiven = old.last_given;
        if (diff > 0) {
            const paid = spend(user.id, diff, `${label} (the rest of this ${old.period})`);
            lastPaid += paid.paid; lastGiven += paid.given;
        } else if (diff < 0) {
            const back = Math.min(-diff, old.last_paid + old.last_given);
            const fromPaid = Math.min(back, old.last_paid);
            giveBack(user.id, { paid: fromPaid, given: back - fromPaid }, 'Your pool is smaller (the rest of this period)');
            lastPaid -= fromPaid; lastGiven -= back - fromPaid;
        }
        run(`UPDATE subscriptions SET price = ?, memory = ?, disk = ?, cpu = ?, servers = ?, ports = ?, last_paid = ?, last_given = ? WHERE id = ?`,
            price, size.memory, size.disk, size.cpu, size.servers, size.ports, Math.max(0, lastPaid), Math.max(0, lastGiven), old.id);
    });
    logActivity({ userId: user.id, event: 'pool:size', details: label });
};

//MARK: Node classes
export type ClassRow = { id: number, name: string, prices: string, description: string, sort: number, created_at: number };
export const listClasses = () => all<ClassRow>('SELECT * FROM node_groups ORDER BY sort, id');
export const getClass = (id: number) => one<ClassRow>('SELECT * FROM node_groups WHERE id = ?', id);
const classIncluded = (c: ClassRow) => !Object.keys(parsePrices(c)).length;
type AccessRow = { id: number, user_id: number, group_id: number, period: string, price: number, paid_until: number | null, last_paid: number, last_given: number, source: string, created_at: number };
const accessOf = (userId: number, groupId: number) => one<AccessRow>('SELECT * FROM class_access WHERE user_id = ? AND group_id = ?', userId, groupId);
/** Whether an account may have servers on a class's nodes */
export const hasClass = (user: Pick<UserRow, 'id' | 'is_admin'>, groupId: number | null) => {
    if (user.is_admin || groupId === null) return true;
    const c = getClass(groupId);
    if (!c || classIncluded(c)) return true;
    return !!accessOf(user.id, groupId);
};
export const classNodes = (groupId: number) => all<NodeRow>('SELECT * FROM nodes WHERE group_id = ? ORDER BY local DESC, name COLLATE NOCASE', groupId);
export const classPublic = (c: ClassRow, user?: UserRow) => {
    const a = user ? accessOf(user.id, c.id) : undefined;
    return {
        id: c.id, name: c.name, description: c.description,
        prices: parsePrices(c), included: classIncluded(c),
        nodes: classNodes(c.id).map((n) => (n.local ? 'This machine' : n.name)),
        has: user ? hasClass(user, c.id) : undefined,
        access: a ? { source: a.source, period: a.period, price: a.price, paidUntil: a.paid_until } : null,
    };
};
export const saveClass = (id: number | null, input: any) => {
    const name = String(input?.name ?? '').trim();
    if (!name || name.length > 40) throw new UserError('Give the node class a name (up to 40 characters).');
    const other = one<{ id: number }>('SELECT id FROM node_groups WHERE name = ? COLLATE NOCASE', name);
    if (other && other.id !== id) throw new UserError('There is a node class with that name already.');
    const prices: Partial<Record<Period, number>> = {};
    for (const p of PERIODS) {
        const v = input?.prices?.[p];
        if (v === null || v === undefined || v === '') continue;
        const n = Number(String(v).replace(/[,\s]/g, ''));
        if (!Number.isInteger(n) || n < 0) throw new UserError(`The ${PERIOD_LABEL[p]} price must be a whole number of credits.`);
        prices[p] = n;
    }
    const description = String(input?.description ?? '').trim().slice(0, 80);
    if (id) {
        if (!getClass(id)) throw new UserError('That node class doesn\'t exist.');
        run('UPDATE node_groups SET name = ?, prices = ?, description = ? WHERE id = ?', name, JSON.stringify(prices), description, id);
        return id;
    }
    const sort = one<{ n: number }>('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM node_groups')?.n ?? 1;
    return Number(run('INSERT INTO node_groups (name, prices, description, sort, created_at) VALUES (?, ?, ?, ?, ?)', name, JSON.stringify(prices), description, sort, Date.now()).lastInsertRowid);
};
export const deleteClass = (id: number) => {
    if ((one<{ c: number }>('SELECT COUNT(*) AS c FROM node_groups')?.c ?? 0) <= 1) throw new UserError('There must be at least one node class.');
    const n = one<{ n: number }>('SELECT COUNT(*) AS n FROM nodes WHERE group_id = ?', id)?.n ?? 0;
    if (n) throw new UserError(`${plural(n, 'node')} ${n === 1 ? 'is' : 'are'} in this class. Put ${n === 1 ? 'it' : 'them'} in another class first (on the node's page).`);
    run('DELETE FROM node_groups WHERE id = ?', id);
};
/** An account buys a class with credits, for a period */
export const buyClass = (user: UserRow, groupId: number, period: Period) => {
    const c = getClass(groupId);
    if (!c) throw new UserError('No such node class.');
    if (hasClass(user, groupId)) throw new UserError(`You have ${c.name} nodes already.`);
    const price = parsePrices(c)[period];
    if (price === undefined) throw new UserError(`${c.name} nodes aren't offered ${PERIOD_LABEL[period]}.`);
    tx(() => {
        const paid = spend(user.id, price, `${c.name} nodes · ${PERIOD_LABEL[period]}`);
        const now = Date.now();
        run(`INSERT INTO class_access (user_id, group_id, period, price, paid_until, last_paid, last_given, source, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'credits', ?)`, user.id, groupId, period, price, addPeriod(now, period), paid.paid, paid.given, now);
    });
    logActivity({ userId: user.id, event: 'pool:class', details: `${c.name} nodes` });
};
/** The host gives (free) or takes a class */
export const giveClass = (user: UserRow, groupId: number, on: boolean) => {
    const c = getClass(groupId);
    if (!c) throw new UserError('No such node class.');
    const a = accessOf(user.id, groupId);
    if (on) {
        if (a) giveBack(user.id, unusedOf(a), `What was left of ${c.name} nodes (now given by the host)`);
        run('DELETE FROM class_access WHERE user_id = ? AND group_id = ?', user.id, groupId);
        run(`INSERT INTO class_access (user_id, group_id, period, price, source, created_at) VALUES (?, ?, 'host', 0, 'host', ?)`, user.id, groupId, Date.now());
    } else if (a) {
        giveBack(user.id, unusedOf(a), `What was left of ${c.name} nodes`);
        run('DELETE FROM class_access WHERE id = ?', a.id);
    }
};
/** The class of a node */
export const classOfNode = (node: Pick<NodeRow, 'group_id'>) => node.group_id ? getClass(node.group_id) ?? null : null;
/** The classes an account has, first to last (the first is where its new servers go) */
export const classesOf = (user: UserRow) => listClasses().filter((c) => hasClass(user, c.id));

//MARK: Starting
/** Refuses to start a server when its pool isn't paid, its time is up, or its class is gone */
export const checkPoolStart = (server: Pick<ServerRow, 'owner_id' | 'node_id'>) => {
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', server.owner_id);
    if (!user || user.is_admin) return;
    const pool = poolOf(user);
    if (pool.sub?.status === 'unpaid') throw new UserError(`Your pool (${pool.name}) isn't paid. Get more ${creditSettings().name}, then start it again.`);
    if (pool.time && freeTimeLeftFor(user.id, pool.time) <= 0) {
        throw new UserError(`The time of ${pool.name} is used up (${timeText({ time_minutes: pool.time.minutes, time_per: pool.time.per })}). It starts again when the time resets, or upgrade your pool.`);
    }
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', server.node_id);
    const c = node ? classOfNode(node) : null;
    if (c && !hasClass(user, c.id)) throw new UserError(`It is on ${c.name} nodes, which you don't have now. Get them again (Credits & billing), or move it.`);
};

//MARK: The minute tick
export const stopAll = async (userId: number, why: string, onlyNodes?: number[]) => {
    const { powerHosted } = await import('./hostedServers');
    for (const s of all<ServerRow>('SELECT * FROM servers WHERE owner_id = ?', userId)) {
        if (!s.gm_server_id || !RUNNING_STATES.includes(s.state)) continue;
        if (onlyNodes && !onlyNodes.includes(s.node_id)) continue;
        await powerHosted(s.gm_server_id, 'stop', why).catch((error) => console.warn(`Could not stop ${s.name}: ${(error as Error).message}`));
    }
};
/** Pays the next period of a pool; false when the account can't */
const renewPool = (sub: SubRow, name: string) => {
    try {
        return tx(() => {
            const paid = spend(sub.user_id, sub.price, `${name} · ${PERIOD_LABEL[sub.period as Period]}`);
            const from = sub.status === 'unpaid' ? Date.now() : (sub.paid_until ?? Date.now());
            run('UPDATE subscriptions SET paid_until = ?, last_paid = ?, last_given = ?, status = \'active\', unpaid_since = NULL WHERE id = ?',
                addPeriod(from, sub.period as Period), paid.paid, paid.given, sub.id);
            return true;
        });
    } catch (error) {
        if (error instanceof UserError) return false;
        throw error;
    }
};
/** Credits came in: a pool that wasn't paid is paid now */
export const payUnpaidPool = (userId: number) => {
    const sub = poolSub(userId);
    if (sub?.status === 'unpaid' && isPeriod(sub.period)) renewPool(sub, subName(sub));
};
const subName = (sub: SubRow) => sub.memory !== null ? 'Your pool' : (one<{ name: string }>('SELECT name FROM plans WHERE id = ?', sub.plan_id)?.name ?? 'Your pool');
/** A pool that can't be paid any more: the account goes back to the first tier (or the free pool) */
const fallBack = async (sub: SubRow, why: string) => {
    run('DELETE FROM subscriptions WHERE id = ?', sub.id);
    logActivity({ userId: sub.user_id, event: 'pool:ended', details: why });
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', sub.user_id);
    if (user) await syncPerms(user);
};

let lastTick = 0;
export const poolsTick = async () => {
    const now = Date.now();
    const elapsed = lastTick ? Math.min(5 * 60_000, now - lastTick) : 0;
    lastTick = now;
    const settings = creditSettings();
    //what accounts pay for their pools
    for (const sub of all<SubRow>('SELECT * FROM subscriptions')) {
        const name = subName(sub);
        try {
            if (sub.period === 'host') continue;
            if (sub.period === 'external') {
                if (sub.paid_until !== null && sub.paid_until < now) await fallBack(sub, `${name} ran out (paid elsewhere)`);
                continue;
            }
            if (!isPeriod(sub.period)) continue;
            if (sub.status === 'active' && (sub.paid_until ?? 0) <= now) {
                if (renewPool(sub, name)) continue;
                run('UPDATE subscriptions SET status = \'unpaid\', unpaid_since = ? WHERE id = ?', now, sub.id);
                logActivity({ userId: sub.user_id, event: 'pool:unpaid', details: name });
                if (settings.onEmpty === 'remove') await fallBack(sub, `${name} couldn't be paid`);
                await stopAll(sub.user_id, `${name} couldn't be paid`);
            } else if (sub.status === 'unpaid' && settings.onEmpty === 'grace' && sub.unpaid_since && now - sub.unpaid_since > settings.graceDays * 86_400_000) {
                await fallBack(sub, `${name} wasn't paid within ${plural(settings.graceDays, 'day')}`);
            }
        } catch (error) {
            console.error(`Pool of account ${sub.user_id}: ${(error as Error).message}`);
        }
    }
    //node classes
    for (const a of all<AccessRow>('SELECT * FROM class_access WHERE source = \'credits\' AND paid_until <= ?', now)) {
        const c = getClass(a.group_id);
        if (!c) continue;
        try {
            const paid = tx(() => {
                try {
                    const p = spend(a.user_id, a.price, `${c.name} nodes · ${PERIOD_LABEL[a.period as Period] ?? a.period}`);
                    run('UPDATE class_access SET paid_until = ?, last_paid = ?, last_given = ? WHERE id = ?', addPeriod(a.paid_until ?? now, a.period as Period), p.paid, p.given, a.id);
                    return true;
                } catch (error) {
                    if (error instanceof UserError) return false;
                    throw error;
                }
            });
            if (!paid) {
                run('DELETE FROM class_access WHERE id = ?', a.id);
                logActivity({ userId: a.user_id, event: 'pool:class-ended', details: `${c.name} nodes couldn't be paid` });
                await stopAll(a.user_id, `${c.name} nodes couldn't be paid`, classNodes(c.id).map((n) => n.id));
            }
        } catch (error) {
            console.error(`Node class of account ${a.user_id}: ${(error as Error).message}`);
        }
    }
    //time limits: counted while a server runs (or exists, when the host chose so)
    if (!elapsed) return;
    const counts = freeSettings().counts;
    const users = all<UserRow>(`SELECT DISTINCT u.* FROM users u JOIN servers s ON s.owner_id = u.id WHERE u.is_admin = 0${counts === 'running' ? ` AND s.state IN ('starting', 'running', 'stopping')` : ''}`);
    for (const user of users) {
        const pool = poolOf(user);
        if (!pool.time) continue;
        freeTimeUse(user.id, pool.time, elapsed);
        if (freeTimeLeftFor(user.id, pool.time) <= 0) await stopAll(user.id, `The time of ${pool.name} is used up`);
    }
};

//MARK: For the panel
/** An account's pool with what it uses, for the panel (Add server, Credits & billing, the host's account editor) */
export const poolPublicOf = (user: UserRow) => {
    const pool = poolOf(user);
    const used = getPoolUsage(user.id);
    const sub = pool.sub;
    return {
        kind: pool.kind,
        name: pool.name,
        tierId: pool.tier?.id ?? null,
        limits: pool.limits,
        used: { ...used, servers: itemCount(user.id) },
        locked: pool.locked,
        time: pool.time ? { ...pool.time, left: freeTimeLeftFor(user.id, pool.time), text: timeText({ time_minutes: pool.time.minutes, time_per: pool.time.per }) } : null,
        paid: sub ? { period: sub.period, price: sub.price, until: sub.paid_until, status: sub.status, source: sub.source, unpaidSince: sub.unpaid_since } : null,
        classes: classesOf(user).map((c) => c.name),
        canCreate: !!user.can_create,
    };
};

/** One time: the folder choices of recipes keep their folders, not the plans removed with the update */
export const initPools = () => {
    if (getSetting('pools_ready') === '1') return;
    try {
        const all_ = JSON.parse(getSetting('recipe_settings') || '{}');
        for (const v of Object.values<any>(all_)) delete v.plans;
        setSetting('recipe_settings', JSON.stringify(all_));
    } catch { }
    setSetting('pools_ready', '1');
};
