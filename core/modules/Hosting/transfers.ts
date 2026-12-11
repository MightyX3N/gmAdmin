/**
 * Transfers: a server, an app or a whole pool (main or extra) to another account.
 * The receiver accepts (and from then on pays for it); it can tick "Keep them as an admin". The old owner loses access.
 * A server or app that doesn't fit in the receiver's pool: the sender picks "I pay the upgrade" (the receiver's pool
 * goes up to the tier it fits in, paid by the sender for this period) or "They decide" (accepting upgrades it, paid by
 * the receiver). Giving away a main pool: it arrives as an extra pool, and the sender gets a new main pool on the first
 * tier, empty. The host and the API transfer at once, without asking.
 */
import { all, one, run, tx } from './db';
import { getPoolUsage, UserError, type UserRow } from './servers';
import type { ServerRow } from './wings';
import type { AppRow } from './apps';
import { logActivity } from './activity';
import { emitEvent } from './webhooks';
import { addPeriod, parsePrices, PERIODS, type Period } from './billing';
import { listTiers, poolOf, poolSub, withPool } from './pools';
import { getExtraPool, poolPublic, upgradeFor, type ItemKind, type PoolRow } from './extraPools';

type TransferRow = {
    id: number, kind: 'server' | 'app' | 'pool' | 'main', item_id: number, from_user: number, to_user: number,
    upgrade: 'sender' | 'receiver' | null, tier_id: number | null, paid: number, period: string | null, status: string, created_at: number, decided_at: number | null,
};
const userOf = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);
const findUser = (who: string) => one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', who.trim(), who.trim());
const itemRow = (kind: ItemKind, id: number) => kind === 'server' ? one<ServerRow>('SELECT * FROM servers WHERE id = ?', id) : one<AppRow>('SELECT * FROM apps WHERE id = ?', id);
const itemKey = (kind: ItemKind, row: ServerRow | AppRow) => kind === 'server' ? (row as ServerRow).gm_server_id : `app-${row.uuid}`;
/** The price of a tier for a month (else its shortest period) */
const tierPrice = (tierId: number) => {
    const t = listTiers().find((x) => x.id === tierId);
    if (!t) return null;
    const prices = parsePrices(t);
    const period = (prices.month !== undefined ? 'month' : PERIODS.find((p) => prices[p] !== undefined)) as Period | undefined;
    return period ? { period, price: prices[period]!, name: t.name } : { period: null, price: 0, name: t.name };
};

/** Whether a server or app fits in the receiver's main pool, and what upgrade it needs if not */
const fitInMain = (to: UserRow, kind: ItemKind, row: ServerRow | AppRow) => {
    const lim = withPool(to);
    const used = getPoolUsage(to.id);
    const ports = kind === 'server' ? one<{ n: number }>('SELECT COUNT(*) AS n FROM allocations WHERE server_id = ?', row.id)?.n ?? 0 : 0;
    const fits = (lim.limit_servers === null || used.items + 1 <= lim.limit_servers)
        && (lim.limit_disk === null || used.disk + row.disk <= lim.limit_disk)
        && (lim.limit_ports === null || used.ports + ports <= lim.limit_ports)
        && (lim.limit_memory === null || row.memory <= lim.limit_memory);
    return { fits, upgrade: fits ? null : upgradeFor(to, { memory: row.memory, disk: row.disk, items: 1, ports }) };
};

export const transferPublic = (t: TransferRow) => {
    const from = userOf(t.from_user);
    const to = userOf(t.to_user);
    let what: any = null;
    if (t.kind === 'server' || t.kind === 'app') {
        const row = itemRow(t.kind, t.item_id);
        what = row && { name: row.name, memory: row.memory, disk: row.disk, kind: t.kind, id: row.uuid };
    } else if (t.kind === 'pool') {
        const p = getExtraPool(t.item_id);
        what = p && { ...poolPublic(p), name: p.label };
    } else {
        const owner = userOf(t.item_id);
        if (owner) {
            const pool = poolOf(owner);
            const sub = poolSub(owner.id);
            what = { name: pool.name, size: pool.limits, items: getPoolUsage(owner.id).items, price: sub?.price ?? 0, period: sub?.period ?? null, paidUntil: sub?.paid_until ?? null };
        }
    }
    const fit = (t.kind === 'server' || t.kind === 'app') && to ? (() => {
        const row = itemRow(t.kind as ItemKind, t.item_id);
        return row ? fitInMain(to, t.kind as ItemKind, row) : null;
    })() : null;
    return {
        id: t.id, kind: t.kind, what, from: from?.username ?? null, fromHost: !!from?.is_admin, to: to?.username ?? null, upgrade: t.upgrade, paid: t.paid,
        tier: t.tier_id ? tierPrice(t.tier_id) : null, fits: fit?.fits ?? true, needs: fit?.upgrade ?? null, status: t.status, createdAt: t.created_at,
    };
};
export const transfersOf = (user: UserRow) => ({
    incoming: all<TransferRow>('SELECT * FROM transfers WHERE to_user = ? AND status = \'waiting\' ORDER BY id', user.id).map(transferPublic),
    outgoing: all<TransferRow>('SELECT * FROM transfers WHERE from_user = ? AND status = \'waiting\' ORDER BY id', user.id).map(transferPublic),
});

/**
 * Starts a transfer. what: { kind: 'server' | 'app', id } (its row id), { kind: 'pool', id } (an extra pool) or { kind: 'main' }.
 * byHost: the host or the API: done at once, no accepting.
 */
export const startTransfer = async (from: UserRow, input: { kind: string, id?: number, to: string, upgrade?: string, intoPoolId?: number | null, keepAdmin?: boolean }, opts: { byHost?: boolean } = {}) => {
    const to = findUser(String(input.to ?? ''));
    if (!to) throw new UserError('No account with that name or email.');
    if (to.id === from.id) throw new UserError('That is you.');
    const kind = input.kind as TransferRow['kind'];
    let itemId: number;
    let upgrade: TransferRow['upgrade'] = null;
    let tierId: number | null = null;
    let paid = 0;
    let period: string | null = null;
    if (kind === 'server' || kind === 'app') {
        const row = itemRow(kind, Number(input.id));
        if (!row || row.owner_id !== from.id || row.host_owned) throw new UserError('That isn\'t yours.');
        if (one('SELECT 1 FROM transfers WHERE kind = ? AND item_id = ? AND status = \'waiting\'', kind, row.id)) throw new UserError('It is being transferred already.');
        itemId = row.id;
        const fit = fitInMain(to, kind, row);
        if (!fit.fits && !opts.byHost && (input.intoPoolId === undefined || input.intoPoolId === null)) {
            if (!fit.upgrade) throw new UserError(`It doesn't fit in ${to.username}'s pool, and no tier is big enough for it.`);
            if (input.upgrade !== 'sender' && input.upgrade !== 'receiver') {
                const err = new UserError(`It doesn't fit in ${to.username}'s pool. Pick who pays the upgrade.`);
                (err as any).needs = fit.upgrade;
                throw err;
            }
            upgrade = input.upgrade;
            if (fit.upgrade.kind === 'tier') {
                tierId = fit.upgrade.tierId;
                const p = tierPrice(tierId);
                if (upgrade === 'sender' && p?.period) {
                    //paid with the sender's credits on the billing site
                    const pm = await import('./paymenter');
                    if (!pm.paymenterOn()) throw new UserError('Nothing can be paid for here: they upgrade, or the host gives them a bigger pool.');
                    if ((await pm.topBarCredits(from) ?? 0) < p.price) throw new UserError(`Not enough credits: the upgrade costs ${p.price}.`);
                    paid = p.price;
                    period = p.period;
                }
            } else if (upgrade === 'sender') {
                throw new UserError('Here pools are bought per unit, so they pick their size when they accept.');
            }
        }
    } else if (kind === 'pool') {
        const p = getExtraPool(Number(input.id));
        if (!p || p.user_id !== from.id) throw new UserError('That pool isn\'t yours.');
        itemId = p.id;
    } else if (kind === 'main') {
        itemId = from.id;
    } else {
        throw new UserError('Transfer a server, an app or a pool.');
    }
    if (one('SELECT 1 FROM transfers WHERE kind = ? AND item_id = ? AND status = \'waiting\'', kind, itemId)) throw new UserError('It is being transferred already.');
    if (paid) await (await import('./paymenter')).chargeCredits(from, paid, `Upgrade for ${to.username} (a transfer)`);
    const res = tx(() => {
        return run('INSERT INTO transfers (kind, item_id, from_user, to_user, upgrade, tier_id, paid, period, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            kind, itemId, from.id, to.id, upgrade, tierId, paid, period, Date.now());
    });
    const id = Number(res.lastInsertRowid);
    logActivity({ userId: from.id, event: 'transfer:start', details: `To ${to.username}` });
    if (opts.byHost) return acceptTransfer(to, id, { intoPoolId: input.intoPoolId ?? null, keepAdmin: !!input.keepAdmin, byHost: true });
    return transferPublic(one<TransferRow>('SELECT * FROM transfers WHERE id = ?', id)!);
};

/** Gives a server or app a new owner: permissions, shares, its folders on the machine */
const handOver = async (kind: ItemKind, row: ServerRow | AppRow, from: UserRow, to: UserRow, poolId: number | null, keepAdmin: boolean) => {
    const table = kind === 'server' ? 'servers' : 'apps';
    run(`UPDATE ${table} SET owner_id = ?, pool_id = ?, main_memory = NULL, main_disk = NULL, main_cpu = NULL WHERE id = ?`, to.id, poolId, row.id);
    const key = itemKey(kind, row);
    //no one the old owner shared it with keeps it
    for (const s of all<{ id: number, servers: string }>('SELECT id, servers FROM shares WHERE owner_id = ?', from.id)) {
        const list = (JSON.parse(s.servers || '[]') as string[]).filter((x) => x !== key);
        run('UPDATE shares SET servers = ? WHERE id = ?', JSON.stringify(list), s.id);
    }
    if (kind === 'server' && key) {
        const { ownerPermissions } = await import('./accounts');
        await txCore.adminStore.setAdminServerPerms(from.username, key, null).catch(() => { });
        if (txCore.adminStore.getAdminByName(to.username)) await txCore.adminStore.setAdminServerPerms(to.username, key, ownerPermissions()).catch(() => { });
    }
    if (kind === 'app') {
        //its own folders on the machine move to the new owner's
        const { agentRequest } = await import('./agent');
        const node = one<any>('SELECT * FROM nodes WHERE id = ?', row.node_id);
        if (node) await agentRequest(node, 'PUT', `/api/apps/${encodeURIComponent((row as AppRow).agent_id)}/account`, { account: to.is_admin ? '' : to.uuid }, 120_000).catch(() => { });
    }
    if (keepAdmin && key) {
        const now = Date.now();
        const share = one<{ id: number }>('SELECT id FROM shares WHERE owner_id = ? AND user_id = ?', to.id, from.id);
        if (!share) run('INSERT INTO shares (owner_id, user_id, perms, servers, status, created_at) VALUES (?, ?, ?, ?, \'accepted\', ?)', to.id, from.id, '["manage"]', '[]', now);
        const { addServerToShare } = await import('./shares');
        await addServerToShare(to.id, from.id, key);
    }
};

/** Whether a server or app would fit in someone's main pool (the Transfer dialog asks before sending) */
export const checkTransfer = (from: UserRow, kind: ItemKind, itemId: number, who: string) => {
    const to = findUser(who);
    if (!to) return { found: false };
    const row = itemRow(kind, itemId);
    if (!row || row.owner_id !== from.id) throw new UserError('That isn\'t yours.');
    const fit = fitInMain(to, kind, row);
    const up = fit.upgrade;
    return { found: true, username: to.username, fits: fit.fits, needs: up, price: up?.kind === 'tier' ? tierPrice(up.tierId) : null, left: { memory: withPool(to).limit_memory } };
};

/** The receiver accepts: into which of its pools, whether to keep the sender as an admin */
export const acceptTransfer = async (to: UserRow, id: number, opts: { intoPoolId?: number | null, keepAdmin?: boolean, period?: string, byHost?: boolean }) => {
    const t = one<TransferRow>('SELECT * FROM transfers WHERE id = ?', id);
    if (!t || t.to_user !== to.id || t.status !== 'waiting') throw new UserError('That transfer isn\'t waiting for you.');
    const from = userOf(t.from_user);
    if (!from) throw new UserError('The account it came from is gone.');
    const keepAdmin = !!opts.keepAdmin;
    if (t.kind === 'server' || t.kind === 'app') {
        const row = itemRow(t.kind, t.item_id);
        if (!row || row.owner_id !== from.id) throw new UserError('It isn\'t theirs any more.');
        const poolId = opts.intoPoolId ?? null;
        if (poolId !== null) {
            const p = getExtraPool(poolId);
            if (!p || p.user_id !== to.id) throw new UserError('That pool isn\'t yours.');
            const lim = withPool(to, poolId);
            const used = getPoolUsage(to.id, 0, 0, poolId);
            if ((lim.limit_servers !== null && used.items + 1 > lim.limit_servers) || (lim.limit_disk !== null && used.disk + row.disk > lim.limit_disk)
                || (lim.limit_memory !== null && row.memory > lim.limit_memory)) throw new UserError(`It doesn't fit in "${p.label}".`);
        } else {
            const fit = fitInMain(to, t.kind, row);
            if (!fit.fits) {
                const up = fit.upgrade;
                if (!up) throw new UserError('It doesn\'t fit in your pool, and no tier is big enough for it.');
                if (up.kind === 'tier') {
                    const { chooseTier } = await import('./pools');
                    if (t.upgrade === 'sender' && t.tier_id === up.tierId && t.paid) {
                        //paid by the sender for this period: theirs on the billing site until then, then theirs to pay
                        const pm = await import('./paymenter');
                        const r = await pm.pmCall<{ service: number }>('adopt', { user: pm.pmUser(to), what: `tier:${up.tierId}`, period: t.period, until: new Date(addPeriod(Date.now(), t.period as Period)).toISOString() });
                        const { tierFromBilling } = await import('./pools');
                        await tierFromBilling(to, up.tierId, String(r.service));
                    } else if (opts.byHost) {
                        await chooseTier(to, up.tierId, { byHost: true });
                    } else {
                        throw new UserError(`It doesn't fit in your pool: upgrade to ${listTiers().find((x) => x.id === up.tierId)?.name ?? 'a bigger tier'} first (Credits & billing), then accept it.`);
                    }
                } else if (opts.byHost) {
                    const { setOwnSize } = await import('./pools');
                    await setOwnSize(to, { ...up.size, cpu: up.size.cpu || null } as any);
                } else {
                    throw new UserError('It doesn\'t fit in your pool: make your pool bigger first (Credits & billing), then accept it.');
                }
            }
        }
        await handOver(t.kind, row, from, to, poolId, keepAdmin);
        run('UPDATE transfers SET status = \'accepted\', decided_at = ? WHERE id = ?', Date.now(), id);
        logActivity({ userId: to.id, event: `${t.kind}:transfer`, details: `${row.name} from ${from.username}` });
        emitEvent(t.kind === 'server' ? 'server.transferred' : 'app.transferred', { id: row.uuid, name: row.name, from: from.uuid, to: to.uuid });
        return { success: true };
    }
    if (t.kind === 'pool') {
        const p = getExtraPool(t.item_id);
        if (!p || p.user_id !== from.id) throw new UserError('That pool isn\'t theirs any more.');
        //what kept its place in the sender's main pool goes back there first
        for (const table of ['servers', 'apps']) {
            for (const r of all<any>(`SELECT * FROM ${table} WHERE pool_id = ? AND main_memory IS NOT NULL`, p.id)) {
                const { moveToPool } = await import('./extraPools');
                await moveToPool(from, table === 'servers' ? 'server' : 'app', r.id, null).catch(() => { });
            }
        }
        run('UPDATE pools SET user_id = ?, kind = CASE WHEN kind = \'test\' THEN \'received\' ELSE kind END WHERE id = ?', to.id, p.id);
        for (const s of all<ServerRow>('SELECT * FROM servers WHERE pool_id = ?', p.id)) await handOver('server', s, from, to, p.id, keepAdmin);
        for (const a of all<AppRow>('SELECT * FROM apps WHERE pool_id = ?', p.id)) await handOver('app', a, from, to, p.id, keepAdmin);
        run('UPDATE transfers SET status = \'accepted\', decided_at = ? WHERE id = ?', Date.now(), id);
        logActivity({ userId: to.id, event: 'pool:transfer', details: `${p.label} from ${from.username}` });
        emitEvent('pool.transferred', { from: from.uuid, to: to.uuid, pool: poolPublic(getExtraPool(p.id)!) });
        return { success: true, poolId: p.id };
    }
    //a main pool: it arrives as an extra pool (its price and paid-until come with it), the sender gets a new first-tier pool
    const pool = poolOf(from);
    const sub = poolSub(from.id);
    for (const p of all<PoolRow>('SELECT * FROM pools WHERE user_id = ?', from.id)) {
        for (const table of ['servers', 'apps']) {
            for (const r of all<any>(`SELECT * FROM ${table} WHERE pool_id = ? AND main_memory IS NOT NULL`, p.id)) {
                const { moveToPool } = await import('./extraPools');
                await moveToPool(from, table === 'servers' ? 'server' : 'app', r.id, null).catch(() => { });
            }
        }
    }
    const l = pool.limits;
    //one paid on the billing site: the sender stops paying for it, and it runs for the rest of that month for them
    let endsAt: number | null = null;
    if (sub?.source === 'paymenter' && sub.ref) {
        const pm = await import('./paymenter');
        await pm.pmCall('end', { service: Number(sub.ref) }).catch(() => { });
        endsAt = addPeriod(Date.now(), 'month');
    }
    const res = run(`INSERT INTO pools (user_id, kind, label, memory, disk, cpu, servers, ports, ends_at, price, period, paid_until, created_at)
        VALUES (?, 'received', ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?)`, to.id, pool.name === 'Your pool' ? `From ${from.username}` : pool.name,
    l.memory, l.disk, l.cpu, l.servers, l.ports, endsAt, Date.now());
    const newId = Number(res.lastInsertRowid);
    for (const s of all<ServerRow>('SELECT * FROM servers WHERE owner_id = ? AND pool_id IS NULL AND host_owned = 0', from.id)) await handOver('server', s, from, to, newId, keepAdmin);
    for (const a of all<AppRow>('SELECT * FROM apps WHERE owner_id = ? AND pool_id IS NULL AND host_owned = 0', from.id)) await handOver('app', a, from, to, newId, keepAdmin);
    run('DELETE FROM subscriptions WHERE user_id = ?', from.id);
    run('UPDATE users SET pool_kind = NULL WHERE id = ?', from.id);
    run('UPDATE transfers SET status = \'accepted\', decided_at = ? WHERE id = ?', Date.now(), id);
    logActivity({ userId: to.id, event: 'pool:transfer', details: `${pool.name} from ${from.username}` });
    logActivity({ userId: from.id, event: 'pool:transfer', details: `Gave your pool to ${to.username}; you have a new one on the first tier` });
    emitEvent('pool.transferred', { from: from.uuid, to: to.uuid, pool: poolPublic(getExtraPool(newId)!) });
    return { success: true, poolId: newId };
};

/** Declined by the receiver, or taken back by the sender: what the sender paid comes back */
export const dropTransfer = (user: UserRow, id: number) => {
    const t = one<TransferRow>('SELECT * FROM transfers WHERE id = ?', id);
    if (!t || t.status !== 'waiting' || (t.to_user !== user.id && t.from_user !== user.id)) throw new UserError('That transfer isn\'t waiting.');
    run('UPDATE transfers SET status = ?, decided_at = ? WHERE id = ?', t.to_user === user.id ? 'declined' : 'withdrawn', Date.now(), id);
    //what the sender paid comes back (on the billing site)
    if (t.paid) {
        const from = one<UserRow>('SELECT * FROM users WHERE id = ?', t.from_user);
        if (from) void import('./paymenter').then((pm) => pm.giveCredits(from, t.paid, 'A transfer that didn\'t happen')).catch(() => { });
    }
};

