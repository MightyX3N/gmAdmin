/**
 * Extra pools: more pools next to an account's main pool, each with a label.
 * - A test pool (label TEST) an account asks for: what it asks for, up to what the host allows, for some days, free
 *   or paid per day. The host accepts, declines or changes it, or it goes through by itself up to a size.
 *   One at a time. A server or app moved into it from the main pool keeps its place (and size) in the main pool,
 *   so when the test ends it is simply back in the main pool as it was. What was made in the test pool is deleted
 *   when it ends, unless it was moved to the main pool first.
 * - A pool the host gives (any label, for good or until a date, with its own size and node class).
 * - A pool that was transferred to the account (transfers.ts): it keeps its price, the receiver pays.
 * When an extra pool ends, what is in it is deleted (what kept its place in the main pool goes back there).
 * Accounts are warned a day and an hour before.
 */
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting, tx } from './db';
import { getPoolUsage, UserError, type UserRow } from './servers';
import type { ServerRow, NodeRow } from './wings';
import type { AppRow } from './apps';
import { logActivity } from './activity';
import { effectiveOf } from './roles';
import { emitEvent } from './webhooks';
import { type Period } from './billing';
import { checkFits, classesOf, classOfNode, fmtMb, hasClass, listTiers, poolOf, pricing, tierSize, unitsPrice, withPool, type Size } from './pools';
const console = consoleFactory('Hosting:ExtraPools');

const DAY = 86_400_000;
const HOUR = 3_600_000;
const RUNNING_STATES = ['starting', 'running', 'stopping'];

export type PoolRow = {
    id: number;
    user_id: number;
    /** test (asked for), given (by the host), received (transferred from another account) */
    kind: 'test' | 'given' | 'received';
    label: string;
    memory: number | null;
    disk: number | null;
    cpu: number | null;
    servers: number | null;
    ports: number | null;
    group_id: number | null;
    ends_at: number | null;
    /** credits per period (test pools: per day), paid by the account */
    price: number;
    period: Period | null;
    paid_until: number | null;
    external_id: string | null;
    warned: string;
    created_at: number;
};
export type ItemKind = 'server' | 'app';
type Item = (ServerRow | AppRow) & { kind: ItemKind };

export const getExtraPool = (id: number) => one<PoolRow>('SELECT * FROM pools WHERE id = ?', id);
export const extraPoolsOf = (userId: number) => all<PoolRow>('SELECT * FROM pools WHERE user_id = ? ORDER BY id', userId);
export const testPoolOf = (userId: number) => one<PoolRow>('SELECT * FROM pools WHERE user_id = ? AND kind = \'test\'', userId);
const userOf = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);
const getItem = (kind: ItemKind, id: number): Item | undefined => {
    const row = kind === 'server' ? one<ServerRow>('SELECT * FROM servers WHERE id = ?', id) : one<AppRow>('SELECT * FROM apps WHERE id = ?', id);
    return row ? { ...row, kind } : undefined;
};
const sizeOfPool = (p: PoolRow): Size => ({ memory: p.memory, disk: p.disk, cpu: p.cpu, servers: p.servers, ports: p.ports });
const sizeText = (s: { memory: number | null, disk: number | null, servers: number | null }) =>
    [s.memory !== null ? `${fmtMb(s.memory)} RAM` : null, s.disk !== null ? `${fmtMb(s.disk)} storage` : null,
        s.servers !== null ? (s.servers === 1 ? '1 server or app' : `${s.servers} servers and apps`) : null].filter(Boolean).join(' · ');

export const poolPublic = (p: PoolRow) => {
    const used = getPoolUsage(p.user_id, 0, 0, p.id);
    return {
        id: p.id, kind: p.kind, label: p.label, size: sizeOfPool(p), used,
        classId: p.group_id, className: p.group_id ? one<{ name: string }>('SELECT name FROM node_groups WHERE id = ?', p.group_id)?.name ?? null : null,
        endsAt: p.ends_at, price: p.price, period: p.period, paidUntil: p.paid_until, externalId: p.external_id, createdAt: p.created_at,
        items: [
            ...all<any>('SELECT id, uuid, name, memory, disk, main_memory FROM servers WHERE pool_id = ?', p.id).map((r) => ({ kind: 'server', id: r.uuid, name: r.name, memory: r.memory, disk: r.disk, fromMain: r.main_memory !== null })),
            ...all<any>('SELECT id, uuid, name, memory, disk, main_memory FROM apps WHERE pool_id = ?', p.id).map((r) => ({ kind: 'app', id: r.uuid, name: r.name, memory: r.memory, disk: r.disk, fromMain: r.main_memory !== null })),
        ],
    };
};

/** Checks a size against the most the host allows for a test pool, and turns it into MB */
const parseAsk = (input: any) => {
    const t = pricing().test;
    const n = (v: unknown, what: string) => {
        const x = Number(v);
        if (!Number.isFinite(x) || x < 0) throw new UserError(`${what} must be a number from 0.`);
        return Math.round(x);
    };
    const ask = { memory: n(input?.memory, 'RAM'), disk: n(input?.disk, 'Storage'), cpu: n(input?.cpu ?? 0, 'CPU'), servers: n(input?.servers, 'Servers and apps'), days: n(input?.days, 'How long') };
    if (ask.memory > t.max.memory) throw new UserError(`A test pool can have up to ${fmtMb(t.max.memory)} of RAM.`);
    if (ask.disk > t.max.disk) throw new UserError(`A test pool can have up to ${fmtMb(t.max.disk)} of storage.`);
    if (t.max.cpu && ask.cpu > t.max.cpu) throw new UserError(`A test pool can have up to ${t.max.cpu}% CPU.`);
    if (ask.servers > t.max.servers) throw new UserError(`A test pool can have up to ${t.max.servers} servers and apps.`);
    if (ask.days < 1 || ask.days > t.max.days) throw new UserError(`A test pool lasts from 1 to ${t.max.days} days.`);
    if (ask.memory < 64 || ask.disk < 64 || ask.servers < 1) throw new UserError('Ask for some RAM, storage and at least 1 server or app.');
    return ask;
};
/** What a test pool of a size costs a day */
export const testPrice = (s: { memory: number, disk: number, servers: number }) => {
    const t = pricing().test;
    if (!t.paid) return 0;
    return Math.ceil(s.memory / 1024 * t.perDay.memory + s.disk / 1024 * t.perDay.disk + s.servers * t.perDay.item);
};

//MARK: Asking for a test pool
/** Why an account can't ask for a test pool now (or null) */
export const testBlocked = (user: UserRow) => {
    const t = pricing().test;
    if (!t.on) return 'Test pools aren\'t offered here.';
    if (one('SELECT 1 FROM roles LIMIT 1') && !effectiveOf(user.id).own.test) return 'Your roles don\'t let you ask for a test pool.';
    if (testPoolOf(user.id)) return 'You have a test pool already. One at a time.';
    if (one('SELECT 1 FROM test_requests WHERE user_id = ? AND status = \'waiting\'', user.id)) return 'You asked for one already. Wait for the host, or take it back.';
    const last = one<{ decided_at: number }>('SELECT decided_at FROM test_requests WHERE user_id = ? AND status = \'accepted\' ORDER BY decided_at DESC LIMIT 1', user.id);
    if (last) {
        if (t.againDays === -1) return 'You had your test pool. It can be had once only.';
        const at = last.decided_at + t.againDays * DAY;
        if (Date.now() < at) return `You can ask again on ${new Date(at).toISOString().slice(0, 10)}.`;
    }
    return null;
};

export const askTestPool = async (user: UserRow, input: any) => {
    const blocked = testBlocked(user);
    if (blocked) throw new UserError(blocked);
    const ask = parseAsk(input);
    const price = testPrice(ask);
    //a paid test pool is paid on the billing site (Paymenter), after the host accepts it
    if (price && !(await import('./paymenter')).paymenterOn()) throw new UserError('Test pools cost money here, and nothing can be paid for yet. Ask the host.');
    const res = run('INSERT INTO test_requests (user_id, memory, disk, cpu, servers, days, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        user.id, ask.memory, ask.disk, ask.cpu, ask.servers, ask.days, Date.now());
    const id = Number(res.lastInsertRowid);
    logActivity({ userId: user.id, event: 'pool:test-ask', details: `${sizeText(ask)} · ${ask.days} days` });
    const t = pricing().test;
    const auto = t.auto;
    if (!t.accept || (auto.on && ask.memory <= auto.memory && ask.disk <= auto.disk && ask.days <= auto.days)) {
        await decideTestRequest(id, 'accept', null, { auto: true });
    }
    return testRequestPublic(one<any>('SELECT * FROM test_requests WHERE id = ?', id));
};

export const testRequestPublic = (r: any) => r && ({
    id: r.id, memory: r.memory, disk: r.disk, cpu: r.cpu, servers: r.servers, days: r.days, status: r.status, askedAt: r.asked_at, decidedAt: r.decided_at,
    account: one<{ username: string }>('SELECT username FROM users WHERE id = ?', r.user_id)?.username ?? null,
    price: testPrice(r),
});
export const myTestRequest = (userId: number) => testRequestPublic(one<any>('SELECT * FROM test_requests WHERE user_id = ? AND status = \'waiting\'', userId));
export const waitingTestRequests = () => all<any>('SELECT * FROM test_requests WHERE status = \'waiting\' ORDER BY asked_at').map(testRequestPublic);

export const withdrawTestRequest = (user: UserRow) => {
    run('UPDATE test_requests SET status = \'withdrawn\', decided_at = ? WHERE user_id = ? AND status = \'waiting\'', Date.now(), user.id);
};

/** The host accepts (as asked, or changed) or declines a request */
export const decideTestRequest = async (id: number, decision: 'accept' | 'decline', change: any | null, opts: { auto?: boolean } = {}) => {
    const r = one<any>('SELECT * FROM test_requests WHERE id = ?', id);
    if (!r || r.status !== 'waiting') throw new UserError('That request isn\'t waiting any more.');
    const user = userOf(r.user_id);
    if (!user) throw new UserError('That account is gone.');
    if (decision === 'decline') {
        run('UPDATE test_requests SET status = \'declined\', decided_at = ? WHERE id = ?', Date.now(), id);
        logActivity({ userId: user.id, event: 'pool:test-declined', details: 'The host declined the test pool' });
        return null;
    }
    //changed by the host: any size (the host isn't held to the most accounts can ask for)
    const size = change ? {
        memory: Math.max(64, Math.round(Number(change.memory ?? r.memory))), disk: Math.max(64, Math.round(Number(change.disk ?? r.disk))),
        cpu: Math.max(0, Math.round(Number(change.cpu ?? r.cpu))), servers: Math.max(1, Math.round(Number(change.servers ?? r.servers))),
        days: Math.max(1, Math.round(Number(change.days ?? r.days))),
    } : r;
    if (testPoolOf(user.id)) throw new UserError(`${user.username} has a test pool already.`);
    const price = testPrice(size);
    const now = Date.now();
    if (price) {
        //paid on the billing site: the pool starts when it is paid (testPaid)
        const pm = await import('./paymenter');
        if (!pm.paymenterOn()) throw new UserError('Paid test pools need Paymenter (Host area → Payments).');
        const bill = await pm.pmCall<{ invoice_url: string }>('bill', {
            user: pm.pmUser(user), what: 'test', ref: `test:${id}`, price: price / pm.creditRate(), period: { unit: 'day', count: 1 }, label: `Test pool · ${sizeText(size)}`,
        });
        run('UPDATE test_requests SET status = \'accepted\', decided_at = ?, memory = ?, disk = ?, cpu = ?, servers = ?, days = ? WHERE id = ?',
            now, size.memory, size.disk, size.cpu, size.servers, size.days, id);
        setSetting(`test_invoice_${id}`, bill.invoice_url);
        logActivity({ userId: user.id, event: 'pool:test', details: `Test pool ${opts.auto ? 'given by itself' : 'accepted'}: ${sizeText(size)} · ${size.days} days · pay for it on the billing site to start it` });
        return null;
    }
    const pool = tx(() => {
        const res = run(`INSERT INTO pools (user_id, kind, label, memory, disk, cpu, servers, ports, ends_at, price, period, paid_until, created_at)
            VALUES (?, 'test', 'TEST', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`, user.id, size.memory, size.disk, size.cpu || null, size.servers,
        now + size.days * DAY, price, price ? 'day' : null, price ? now + DAY : null, now);
        const poolId = Number(res.lastInsertRowid);
        run('UPDATE test_requests SET status = \'accepted\', decided_at = ?, pool_id = ?, memory = ?, disk = ?, cpu = ?, servers = ?, days = ? WHERE id = ?',
            now, poolId, size.memory, size.disk, size.cpu, size.servers, size.days, id);
        return getExtraPool(poolId)!;
    });
    logActivity({ userId: user.id, event: 'pool:test', details: `Test pool ${opts.auto ? 'given by itself' : 'accepted'}: ${sizeText(size)} · ${size.days} days` });
    emitEvent('pool.created', { userId: user.uuid, pool: poolPublic(pool) });
    return pool;
};

/** A paid test pool was paid (Paymenter): it starts now, for the days the host accepted; Paymenter renews it daily */
export const testPaid = async (requestId: number, serviceId: string) => {
    const r = one<any>('SELECT * FROM test_requests WHERE id = ?', requestId);
    if (!r) throw new UserError('No such test pool request.');
    if (r.pool_id && getExtraPool(r.pool_id)) return getExtraPool(r.pool_id);
    const user = userOf(r.user_id);
    if (!user) throw new UserError('That account is gone.');
    if (testPoolOf(user.id)) return testPoolOf(user.id);
    const now = Date.now();
    const res = run(`INSERT INTO pools (user_id, kind, label, memory, disk, cpu, servers, ports, ends_at, price, period, paid_until, external_id, created_at)
        VALUES (?, 'test', 'TEST', ?, ?, ?, ?, NULL, ?, 0, NULL, NULL, ?, ?)`, user.id, r.memory, r.disk, r.cpu || null, r.servers, now + r.days * DAY, `paymenter:${serviceId}`, now);
    const pool = getExtraPool(Number(res.lastInsertRowid))!;
    run('UPDATE test_requests SET pool_id = ? WHERE id = ?', pool.id, requestId);
    setSetting(`test_invoice_${requestId}`, '');
    logActivity({ userId: user.id, event: 'pool:test', details: `Test pool paid and started: ${sizeText(r)} · ${r.days} days` });
    emitEvent('pool.created', { userId: user.uuid, pool: poolPublic(pool) });
    return pool;
};
/** A pool that wasn't paid: its servers stop until it is */
export const stopPoolItems = async (pool: PoolRow, why: string) => {
    const { powerHosted } = await import('./hostedServers');
    for (const s of all<ServerRow>('SELECT * FROM servers WHERE pool_id = ?', pool.id)) {
        if (!s.gm_server_id || !RUNNING_STATES.includes(s.state)) continue;
        await powerHosted(s.gm_server_id, 'stop', why).catch((error) => console.warn(`Could not stop ${s.name}: ${(error as Error).message}`));
    }
};
/** Not used: pools the host gives are free (a priced one would be billed like a test pool) */
export const poolPaid = (_poolId: number, _serviceId: string) => { };

//MARK: Pools the host gives
const parseSize = (input: any, base?: PoolRow) => {
    const n = (v: unknown, fallback: number | null, what: string) => {
        if (v === undefined) return fallback;
        if (v === null || v === '') return null;
        const x = Number(v);
        if (!Number.isFinite(x) || x < 0) throw new UserError(`${what} must be a number from 0.`);
        return Math.round(x);
    };
    return {
        memory: n(input?.memory, base?.memory ?? null, 'RAM'), disk: n(input?.disk, base?.disk ?? null, 'Storage'), cpu: n(input?.cpu, base?.cpu ?? null, 'CPU'),
        servers: n(input?.servers, base?.servers ?? null, 'Servers and apps'), ports: n(input?.ports, base?.ports ?? null, 'Ports'),
    };
};
const parseEnd = (input: any, base?: PoolRow) => {
    if (input?.endsAt === undefined && input?.days === undefined) return base?.ends_at ?? null;
    if (input.days !== undefined && input.days !== null && input.days !== '') {
        const d = Number(input.days);
        if (!Number.isFinite(d) || d <= 0) throw new UserError('Give the number of days.');
        return Date.now() + Math.round(d * DAY);
    }
    if (input.endsAt === null || input.endsAt === '') return null;
    const t = typeof input.endsAt === 'number' ? input.endsAt : Date.parse(String(input.endsAt));
    if (!Number.isFinite(t) || t <= Date.now()) throw new UserError('The end must be in the future.');
    return t;
};
const parseLabel = (v: unknown, fallback?: string) => {
    const label = String(v ?? fallback ?? '').trim().slice(0, 40);
    if (!label) throw new UserError('Give the pool a label.');
    return label;
};
const parseClass = (v: unknown, base?: PoolRow) => {
    if (v === undefined) return base?.group_id ?? null;
    if (v === null || v === '') return null;
    const id = Number(v);
    if (!one('SELECT 1 FROM node_groups WHERE id = ?', id)) throw new UserError('No such node class.');
    return id;
};

/** The host gives an account a pool (free for it): for good, until a date or for some days */
export const givePool = (user: UserRow, input: any, by: { userId?: number } = {}) => {
    const size = parseSize(input);
    const label = parseLabel(input?.label);
    const endsAt = parseEnd(input);
    const groupId = parseClass(input?.classId);
    const ext = input?.externalId ? String(input.externalId).slice(0, 200) : null;
    if (ext && one('SELECT 1 FROM pools WHERE external_id = ?', ext)) throw new UserError('A pool with that external id exists already.');
    const res = run(`INSERT INTO pools (user_id, kind, label, memory, disk, cpu, servers, ports, group_id, ends_at, external_id, created_at)
        VALUES (?, 'given', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, user.id, label, size.memory, size.disk, size.cpu, size.servers, size.ports, groupId, endsAt, ext, Date.now());
    const pool = getExtraPool(Number(res.lastInsertRowid))!;
    logActivity({ userId: by.userId ?? user.id, event: 'pool:given', details: `${label} for ${user.username}: ${sizeText(size)}` });
    emitEvent('pool.created', { userId: user.uuid, pool: poolPublic(pool) });
    return pool;
};

/** The host changes an extra pool (it can't get smaller than what is in it) */
export const changePool = (pool: PoolRow, input: any) => {
    const user = userOf(pool.user_id)!;
    const size = parseSize(input, pool);
    checkFits(user, size, 'That size', pool.id);
    const label = input?.label === undefined ? pool.label : parseLabel(input.label);
    const endsAt = parseEnd(input, pool);
    const groupId = parseClass(input?.classId, pool);
    run('UPDATE pools SET label = ?, memory = ?, disk = ?, cpu = ?, servers = ?, ports = ?, group_id = ?, ends_at = ?, warned = \'\' WHERE id = ?',
        label, size.memory, size.disk, size.cpu, size.servers, size.ports, groupId, endsAt, pool.id);
    const next = getExtraPool(pool.id)!;
    emitEvent('pool.changed', { userId: user.uuid, pool: poolPublic(next) });
    return next;
};

/** An account cancels a pool it pays for: it ends at its next payment, not before */
export const cancelPool = (user: UserRow, pool: PoolRow) => {
    if (pool.user_id !== user.id) throw new UserError('That pool isn\'t yours.');
    if (!pool.price || !pool.paid_until) throw new UserError('You don\'t pay for that pool, so there is nothing to cancel.');
    run('UPDATE pools SET ends_at = ? WHERE id = ?', pool.paid_until, pool.id);
    logActivity({ userId: user.id, event: 'pool:cancel', details: `${pool.label} ends ${new Date(pool.paid_until).toISOString().slice(0, 10)}` });
    return getExtraPool(pool.id)!;
};

//MARK: Changing a server's or app's size, deleting it
/** Gives a server or app a new size (pool checks are the caller's) */
export const resizeItem = async (item: Item, size: { memory: number, disk: number, cpu: number }) => {
    if (item.kind === 'server') {
        run('UPDATE servers SET memory = ?, disk = ?, cpu = ? WHERE id = ?', size.memory, size.disk, size.cpu, item.id);
        const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', item.node_id);
        const { wingsRequest } = await import('./wings');
        if (node) await wingsRequest(node, 'POST', `/api/servers/${item.uuid}/sync`, {}).catch(() => { });
    } else {
        run('UPDATE apps SET memory = ?, disk = ?, cpu = ? WHERE id = ?', size.memory, size.disk, size.cpu, item.id);
        const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', item.node_id);
        const { agentRequest } = await import('./agent');
        if (node) await agentRequest(node, 'PUT', `/api/apps/${encodeURIComponent((item as AppRow).agent_id)}/limits`, { memoryMb: size.memory, cpuPercent: size.cpu }).catch(() => { });
    }
};
export const deleteItem = async (item: Item, why: string) => {
    if (item.kind === 'server') {
        const s = item as ServerRow;
        if (s.gm_server_id) {
            const { removeHostedServer } = await import('./hostedServers');
            await removeHostedServer(s.gm_server_id, {}, true);
        } else {
            const { deleteServer } = await import('./servers');
            await deleteServer(s, {}, true);
        }
    } else {
        const { removeApp } = await import('./apps');
        await removeApp(item as AppRow, true, {});
    }
    logActivity({ userId: item.owner_id, event: `${item.kind}:delete`, details: `${item.name}: ${why}` });
};

//MARK: Ending
/** An extra pool ends: what kept its place in the main pool goes back there as it was, the rest is deleted */
export const endPool = async (pool: PoolRow, why: string) => {
    const items: Item[] = [
        ...all<ServerRow>('SELECT * FROM servers WHERE pool_id = ?', pool.id).map((r) => ({ ...r, kind: 'server' as const })),
        ...all<AppRow>('SELECT * FROM apps WHERE pool_id = ?', pool.id).map((r) => ({ ...r, kind: 'app' as const })),
    ];
    for (const item of items) {
        try {
            if (item.main_memory !== null && item.main_memory !== undefined) {
                const table = item.kind === 'server' ? 'servers' : 'apps';
                const back = { memory: item.main_memory, disk: item.main_disk ?? item.disk, cpu: item.main_cpu ?? item.cpu };
                run(`UPDATE ${table} SET pool_id = NULL, main_memory = NULL, main_disk = NULL, main_cpu = NULL WHERE id = ?`, item.id);
                if (back.memory !== item.memory || back.disk !== item.disk || back.cpu !== item.cpu) await resizeItem(item, back);
            } else {
                await deleteItem(item, `${pool.label} ended`);
            }
        } catch (error) {
            console.warn(`Ending pool ${pool.id}: ${item.name}: ${(error as Error).message}`);
        }
    }
    run('DELETE FROM pools WHERE id = ?', pool.id);
    //one paid on the billing site stops renewing there
    if (pool.external_id?.startsWith('paymenter:')) {
        const pm = await import('./paymenter');
        await pm.pmCall('end', { service: Number(pool.external_id.slice(10)) }).catch((error) => console.warn(`Ending pool ${pool.id} in Paymenter: ${(error as Error).message}`));
    }
    const user = userOf(pool.user_id);
    logActivity({ userId: pool.user_id, event: 'pool:ended', details: `${pool.label}: ${why}` });
    emitEvent('pool.ended', { userId: user?.uuid ?? null, pool: { id: pool.id, label: pool.label, kind: pool.kind, externalId: pool.external_id }, why });
};

const warn = async (pool: PoolRow, when: 'day' | 'hour') => {
    run('UPDATE pools SET warned = ? WHERE id = ?', `${pool.warned},${when}`, pool.id);
    const user = userOf(pool.user_id);
    if (!user) return;
    const made = all<{ name: string }>('SELECT name FROM servers WHERE pool_id = ? AND main_memory IS NULL UNION ALL SELECT name FROM apps WHERE pool_id = ? AND main_memory IS NULL', pool.id, pool.id).map((r) => r.name);
    const text = `Your pool "${pool.label}" ends in ${when === 'day' ? 'a day' : 'an hour'}.`
        + (made.length ? ` These are deleted then, unless you move them to another pool first: ${made.join(', ')}.` : '')
        + ' What you moved in from your main pool goes back there as it was.';
    logActivity({ userId: user.id, event: 'pool:warning', details: text });
    const { emailReady, sendMail } = await import('./email');
    if (emailReady() && user.email && !user.email.endsWith('.invalid')) await sendMail(user.email, `Your pool "${pool.label}" ends soon`, text).catch(() => { });
};

/** Every minute: warnings, renewals of paid extra pools, and pools that ended */
export const extraPoolsTick = async () => {
    const now = Date.now();
    for (const pool of all<PoolRow>('SELECT * FROM pools')) {
        try {
            //paid ones are renewed by the billing site (Paymenter): only their end counts here
            const end = pool.ends_at;
            if (!end) continue;
            if (pool.ends_at && end <= now) {
                await endPool(pool, 'its time was up');
                continue;
            }
            if (end - now <= HOUR && !pool.warned.includes('hour')) await warn(pool, 'hour');
            else if (end - now <= DAY && !pool.warned.includes('day')) await warn(pool, 'day');
        } catch (error) {
            console.warn(`Pool ${pool.id}: ${(error as Error).message}`);
        }
    }
};

//MARK: Moving between pools
/** What is needed for a size in the main pool: the nearest tier it fits in, or (per unit) the size and its price */
export const upgradeFor = (user: UserRow, extra: { memory: number, disk: number, items: number, ports: number }) => {
    const used = getPoolUsage(user.id);
    const need = { memory: extra.memory, disk: used.disk + extra.disk, servers: used.items + extra.items, ports: used.ports + extra.ports };
    const p = pricing();
    if (p.mode === 'units') {
        const cur = poolOf(user).limits;
        const size = {
            memory: Math.max(cur.memory ?? 0, need.memory), disk: Math.max(cur.disk ?? 0, need.disk), cpu: cur.cpu ?? p.free.cpu,
            servers: Math.max(cur.servers ?? 0, need.servers), ports: Math.max(cur.ports ?? 0, need.ports),
        };
        if (size.memory > p.max.memory || size.disk > p.max.disk || size.servers > p.max.servers) return null;
        return { kind: 'units' as const, size, price: unitsPrice(size), period: p.period, buyUrl: buyUrlOf('units') };
    }
    const cur = poolOf(user);
    const tiers = listTiers();
    const from = cur.tier ? tiers.findIndex((t) => t.id === cur.tier!.id) + 1 : 0;
    const fit = tiers.slice(from).find((t) => {
        const s = tierSize(t);
        return (s.memory === null || s.memory >= need.memory) && (s.disk === null || s.disk >= need.disk)
            && (s.servers === null || s.servers >= need.servers) && (s.ports === null || s.ports >= need.ports);
    });
    return fit ? { kind: 'tier' as const, tierId: fit.id, name: fit.name, prices: JSON.parse(fit.prices || '{}') as Record<string, number>, buyUrl: buyUrlOf(`tier:${fit.id}`) } : null;
};
/** Where an upgrade is bought (the billing site), or null when nothing can be bought */
const buyUrlOf = (what: string) => {
    try {
        const pm = JSON.parse(getSetting('paymenter', '') || 'null');
        return pm?.on && pm.url ? `${pm.url}/gmadmin/buy?what=${encodeURIComponent(what)}` : null;
    } catch {
        return null;
    }
};

/** Whether an item fits in a pool (as a new item there, at a size) */
const fitsIn = (user: UserRow, poolId: number | null, item: Item, size: { memory: number, disk: number, cpu: number }) => {
    const lim = withPool(user, poolId);
    const used = getPoolUsage(user.id, item.kind === 'server' ? item.id : 0, item.kind === 'app' ? item.id : 0, poolId);
    const running = item.kind === 'app' || RUNNING_STATES.includes((item as ServerRow).state);
    const ports = item.kind === 'server' ? one<{ n: number }>('SELECT COUNT(*) AS n FROM allocations WHERE server_id = ?', item.id)?.n ?? 0 : 0;
    const problems: string[] = [];
    if (lim.limit_servers !== null && used.items + 1 > lim.limit_servers) problems.push('no room for one more server or app');
    if (lim.limit_disk !== null && used.disk + size.disk > lim.limit_disk) problems.push(`${fmtMb(Math.max(0, lim.limit_disk - used.disk))} of storage left`);
    if (lim.limit_ports !== null && used.ports + ports > lim.limit_ports) problems.push('not enough ports left');
    if (lim.limit_memory !== null && (size.memory > lim.limit_memory || (running && used.memory + size.memory > lim.limit_memory))) {
        problems.push(`room for ${fmtMb(Math.max(0, lim.limit_memory - (running ? used.memory : 0)))} of RAM`);
    }
    if (lim.limit_cpu !== null && running && used.cpu + size.cpu > lim.limit_cpu) problems.push('not enough CPU left');
    return { ok: !problems.length, problems, ports };
};

/**
 * Moves a server or app to another of its owner's pools (null: the main pool).
 * - Main → test pool: it keeps its place and size in the main pool.
 * - Back from the test pool to the main pool: at its main size ("as before"), or at the size it has now (keep: true),
 *   which must fit in the main pool. When it doesn't, the answer says the nearest tier (or per-unit size) it fits in.
 * - Anything else: it must fit in the pool it goes to.
 */
export const moveToPool = async (user: UserRow, kind: ItemKind, itemId: number, toPoolId: number | null, opts: { keep?: boolean } = {}) => {
    const item = getItem(kind, itemId);
    if (!item || item.owner_id !== user.id || item.host_owned) throw new UserError('That isn\'t yours.');
    const from = item.pool_id ?? null;
    if (from === toPoolId) throw new UserError('It is in that pool already.');
    const to = toPoolId === null ? null : getExtraPool(toPoolId);
    if (toPoolId !== null && (!to || to.user_id !== user.id)) throw new UserError('That pool isn\'t yours.');
    if ((item as any).move_state === 'moving' || (item as any).move_to) throw new UserError('It is moving to other nodes. Wait until it is done.');
    //its nodes must be ones that pool can use
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', item.node_id)!;
    const nodeClass = classOfNode(node);
    if (to?.group_id) {
        if (nodeClass?.id !== to.group_id) throw new UserError(`That pool is for ${one<{ name: string }>('SELECT name FROM node_groups WHERE id = ?', to.group_id)?.name ?? 'other'} nodes. Move it there first (its Settings → Nodes).`);
    } else if (nodeClass && !hasClass(user, nodeClass.id)) {
        throw new UserError(`It is on ${nodeClass.name} nodes, which you don't have. Move it to nodes you have first.`);
    }
    const table = kind === 'server' ? 'servers' : 'apps';
    const now = { memory: item.memory, disk: item.disk, cpu: item.cpu };
    const fromMain = item.main_memory !== null && item.main_memory !== undefined;

    //into the test pool from the main pool: it keeps its place there
    if (from === null && to?.kind === 'test') {
        const fit = fitsIn(user, to.id, item, now);
        if (!fit.ok) throw new UserError(`It doesn't fit in the test pool: ${fit.problems.join(', ')}.`);
        run(`UPDATE ${table} SET pool_id = ?, main_memory = ?, main_disk = ?, main_cpu = ? WHERE id = ?`, to.id, item.memory, item.disk, item.cpu, item.id);
    } else if (toPoolId === null && fromMain && !opts.keep) {
        //back to its place in the main pool, as it was
        run(`UPDATE ${table} SET pool_id = NULL, main_memory = NULL, main_disk = NULL, main_cpu = NULL WHERE id = ?`, item.id);
        const back = { memory: item.main_memory!, disk: item.main_disk ?? item.disk, cpu: item.main_cpu ?? item.cpu };
        if (back.memory !== item.memory || back.disk !== item.disk || back.cpu !== item.cpu) await resizeItem(item, back);
    } else {
        //anywhere else: it must fit where it goes (a test pool's item keeps no place in the main pool any more)
        const fit = fitsIn(user, toPoolId, { ...item, pool_id: toPoolId, main_memory: null } as Item, now);
        if (!fit.ok) {
            const up = toPoolId === null ? upgradeFor(user, { memory: now.memory, disk: now.disk, items: fromMain ? 0 : 1, ports: fit.ports }) : null;
            const err = new UserError(`It doesn't fit in ${to ? `"${to.label}"` : 'your pool'}: ${fit.problems.join(', ')}.${up ? (up.kind === 'tier' ? ` It fits when your pool is ${up.name}.` : ` It fits when your pool is ${fmtMb(up.size.memory)} RAM and ${fmtMb(up.size.disk)} storage (${up.price} a ${up.period}).`) : ''}`);
            (err as any).upgrade = up;
            throw err;
        }
        run(`UPDATE ${table} SET pool_id = ?, main_memory = NULL, main_disk = NULL, main_cpu = NULL WHERE id = ?`, toPoolId, item.id);
    }
    logActivity({ userId: user.id, event: `${kind}:pool`, details: `${item.name} → ${to ? to.label : 'your pool'}` });
};

/** A server's or app's pool on its Settings page: where it is, and whether it fits in the main pool as it is now */
export const itemPoolInfo = (kind: ItemKind, row: ServerRow | AppRow) => {
    const user = userOf(row.owner_id);
    if (!user || row.host_owned) return null;
    const item = { ...row, kind } as Item;
    const fromMain = row.main_memory !== null && row.main_memory !== undefined;
    const now = { memory: row.memory, disk: row.disk, cpu: row.cpu };
    const fit = row.pool_id ? fitsIn(user, null, { ...item, pool_id: null, main_memory: null } as Item, now) : { ok: true, ports: 0 };
    const lim = withPool(user);
    const used = getPoolUsage(user.id, kind === 'server' ? row.id : 0, kind === 'app' ? row.id : 0);
    return {
        poolId: row.pool_id ?? null, fromMain, mainMemory: row.main_memory ?? null, memory: row.memory,
        fitsMain: fit.ok, upgrade: fit.ok ? null : upgradeFor(user, { memory: row.memory, disk: fromMain ? row.disk - (row.main_disk ?? row.disk) : row.disk, items: fromMain ? 0 : 1, ports: fit.ports }),
        mainRoom: lim.limit_memory === null ? null : Math.max(0, lim.limit_memory - used.memory),
    };
};

/** What an account's pools look like on Credits & billing and Add server */
export const poolsOf = (user: UserRow) => extraPoolsOf(user.id).map(poolPublic);
export const testInfo = (user: UserRow) => {
    const t = pricing().test;
    return {
        on: t.on, max: t.max, paid: t.paid, perDay: t.perDay, blocked: testBlocked(user), waiting: myTestRequest(user.id),
        classes: classesOf(user).map((c) => c.name),
        //accepted, to be paid on the billing site before it starts
        toPay: (() => {
            const r = one<any>('SELECT * FROM test_requests WHERE user_id = ? AND status = \'accepted\' AND pool_id IS NULL ORDER BY id DESC LIMIT 1', user.id);
            const url = r ? getSetting(`test_invoice_${r.id}`) : '';
            return r && url ? { url, memory: r.memory, disk: r.disk, servers: r.servers, days: r.days } : null;
        })(),
    };
};
