/**
 * Transfers: a server, an app or a whole pool to another account. The receiver accepts, picks which of its pools on
 * the same node it goes in (a server or app) and can keep the sender as an admin; the sender loses access. Nobody
 * pays for someone else: when it doesn't fit, the receiver makes room or changes its plan first. A pool comes with its
 * plan: it is paid until where it was paid; after that the receiver pays it, or cancels. The host and the API
 * transfer at once, without asking.
 */
import { all, one, run } from './db';
import { UserError, type UserRow } from './servers';
import type { ServerRow } from './wings';
import type { AppRow } from './apps';
import { logActivity } from './activity';
import { emitEvent } from './webhooks';
import { checkRoom, getPool, poolPublic, poolsOfUser, type ItemKind } from './nodePools';

type TransferRow = { id: number, kind: 'server' | 'app' | 'pool', item_id: number, from_user: number, to_user: number, status: string, created_at: number, decided_at: number | null };
const userOf = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);
const findUser = (who: string) => one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', who.trim(), who.trim());
const itemRow = (kind: ItemKind, id: number) => kind === 'server' ? one<ServerRow>('SELECT * FROM servers WHERE id = ?', id) : one<AppRow>('SELECT * FROM apps WHERE id = ?', id);
const itemKey = (kind: ItemKind, row: ServerRow | AppRow) => kind === 'server' ? (row as ServerRow).gm_server_id : `app-${row.uuid}`;
const portsOf = (kind: ItemKind, id: number) => one<{ n: number }>(`SELECT COUNT(*) AS n FROM allocations WHERE ${kind === 'server' ? 'server_id' : 'app_id'} = ?`, id)?.n ?? 0;

/** The receiver's pools a server or app can go in (same node), and whether it fits each */
const intoPools = (to: UserRow, kind: ItemKind, row: ServerRow | AppRow) => poolsOfUser(to.id).filter((p) => p.node_id === row.node_id).map((p) => {
    let fits = true;
    let why = '';
    try {
        checkRoom(p, { memory: 0, disk: row.disk, items: 1 });
        const free = one<{ n: number }>('SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL', p.id)?.n ?? 0;
        if (free < portsOf(kind, row.id)) throw new UserError(`${p.label} has ${free} free port${free === 1 ? '' : 's'}, it needs ${portsOf(kind, row.id)}.`);
        if (p.memory !== null && row.memory > p.memory) throw new UserError(`It needs ${row.memory} MB of memory; ${p.label} has ${p.memory}.`);
    } catch (error) {
        fits = false;
        why = (error as Error).message;
    }
    return { id: p.id, label: p.label, fits, why };
});

export const transferPublic = (t: TransferRow, viewer?: UserRow) => {
    const from = userOf(t.from_user);
    const to = userOf(t.to_user);
    let what: any = null;
    if (t.kind === 'server' || t.kind === 'app') {
        const row = itemRow(t.kind, t.item_id);
        what = row && { name: row.name, memory: row.memory, disk: row.disk, kind: t.kind, id: row.uuid, node: one<any>('SELECT name, local FROM nodes WHERE id = ?', row.node_id),
            game: t.kind === 'server' ? one<{ name: string }>('SELECT name FROM games WHERE id = ?', (row as ServerRow).game_id)?.name : (row as AppRow).kind_name };
        if (row && what.node) what.node = what.node.local ? 'This machine' : what.node.name;
        if (row && to && viewer?.id === to.id) what.into = intoPools(to, t.kind, row);
    } else {
        const p = getPool(t.item_id);
        const sub = p ? one<{ paid_until: number | null, price: number | null, credits: number | null, pay: string }>('SELECT paid_until, price, credits, pay FROM shop_subs WHERE pool_id = ? AND status IN (\'active\', \'failed\') ORDER BY id DESC LIMIT 1', p.id) : undefined;
        what = p && { ...poolPublic(p), name: p.label, paidUntil: sub?.paid_until ?? null, price: sub?.price ?? null, credits: sub?.credits ?? null };
    }
    return { id: t.id, kind: t.kind, from: from?.username ?? '?', to: to?.username ?? '?', what, status: t.status, at: t.created_at };
};
export const transfersOf = (user: UserRow) => ({
    incoming: all<TransferRow>('SELECT * FROM transfers WHERE to_user = ? AND status = \'waiting\' ORDER BY id', user.id).map((t) => transferPublic(t, user)),
    outgoing: all<TransferRow>('SELECT * FROM transfers WHERE from_user = ? AND status = \'waiting\' ORDER BY id', user.id).map((t) => transferPublic(t, user)),
});

/** Sends a server, an app or a pool to another account (the host: done at once) */
export const startTransfer = async (from: UserRow, input: { kind: string, id?: number, to: string, intoPoolId?: number | null, keepAdmin?: boolean }, opts: { byHost?: boolean } = {}) => {
    const to = findUser(String(input.to ?? ''));
    if (!to) throw new UserError('No account has that name or email.');
    if (to.id === from.id) throw new UserError('That is your own account.');
    const kind = input.kind === 'pool' ? 'pool' : input.kind === 'app' ? 'app' : 'server';
    const id = Number(input.id);
    if (kind === 'pool') {
        const p = getPool(id);
        if (!p || p.user_id !== from.id) throw new UserError('That pool isn\'t yours.');
    } else {
        const row = itemRow(kind, id);
        if (!row || row.owner_id !== from.id) throw new UserError('That isn\'t yours.');
    }
    if (one('SELECT id FROM transfers WHERE kind = ? AND item_id = ? AND status = \'waiting\'', kind, id)) throw new UserError('It is already being transferred.');
    const res = run('INSERT INTO transfers (kind, item_id, from_user, to_user, status, created_at) VALUES (?, ?, ?, ?, \'waiting\', ?)', kind, id, from.id, to.id, Date.now());
    const tid = Number(res.lastInsertRowid);
    logActivity({ userId: from.id, event: `${kind}:transfer-start`, details: `to ${to.username}` });
    if (opts.byHost) return acceptTransfer(to, tid, { intoPoolId: input.intoPoolId ?? null, keepAdmin: !!input.keepAdmin, byHost: true });
    return { success: true, id: tid };
};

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

/** Whether a server or app would fit in the receiver's pools (the Transfer dialog says before sending) */
export const checkTransfer = (from: UserRow, kind: ItemKind, itemId: number, who: string) => {
    const to = findUser(who);
    if (!to) return { found: false };
    const row = itemRow(kind, itemId);
    if (!row || row.owner_id !== from.id) throw new UserError('That isn\'t yours.');
    const into = intoPools(to, kind, row);
    return { found: true, username: to.username, pools: into.length, fits: into.some((p) => p.fits), why: into.find((p) => !p.fits)?.why ?? (into.length ? '' : 'They have no pool on that node: they can get one in the shop.') };
};

/** The receiver accepts: into which of its pools, whether to keep the sender as an admin */
export const acceptTransfer = async (to: UserRow, id: number, opts: { intoPoolId?: number | null, keepAdmin?: boolean, byHost?: boolean }) => {
    const t = one<TransferRow>('SELECT * FROM transfers WHERE id = ?', id);
    if (!t || t.to_user !== to.id || t.status !== 'waiting') throw new UserError('That transfer isn\'t waiting for you.');
    const from = userOf(t.from_user);
    if (!from) throw new UserError('The account it came from is gone.');
    const keepAdmin = !!opts.keepAdmin;
    if (t.kind === 'server' || t.kind === 'app') {
        const row = itemRow(t.kind, t.item_id);
        if (!row || row.owner_id !== from.id) throw new UserError('It isn\'t theirs any more.');
        const choices = intoPools(to, t.kind, row);
        const pick = choices.find((p) => p.id === Number(opts.intoPoolId)) ?? choices.find((p) => p.fits);
        if (!pick) throw new UserError(choices.length ? 'Pick one of your pools on its node.' : 'You have no pool on its node. Get one in the shop first.');
        if (!pick.fits) throw new UserError(`It doesn't fit: ${pick.why}`);
        //its ports: as many of the receiver's pool's free ones (the old ones go back to the sender's pool)
        const n = portsOf(t.kind, row.id);
        const col = t.kind === 'server' ? 'server_id' : 'app_id';
        run(`UPDATE allocations SET ${col} = NULL WHERE ${col} = ?`, row.id);
        const free = all<{ id: number }>('SELECT id FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL ORDER BY port LIMIT ?', pick.id, n);
        for (const a of free) run(`UPDATE allocations SET ${col} = ? WHERE id = ?`, row.id, a.id);
        await handOver(t.kind, row, from, to, pick.id, keepAdmin);
        //it gets its new ports (a server through Wings, an app through its agent)
        const { applyPorts } = await import('./portSync');
        await applyPorts(t.kind, row.id).catch(() => { });
        run('UPDATE transfers SET status = \'accepted\', decided_at = ? WHERE id = ?', Date.now(), id);
        logActivity({ userId: to.id, event: `${t.kind}:transfer`, details: `${row.name} from ${from.username}` });
        emitEvent(t.kind === 'server' ? 'server.transferred' : 'app.transferred', { id: row.uuid, name: row.name, from: from.uuid, to: to.uuid });
        return { success: true, portsChanged: n > 0 };
    }
    const p = getPool(t.item_id);
    if (!p || p.user_id !== from.id) throw new UserError('That pool isn\'t theirs any more.');
    run('UPDATE pools SET user_id = ? WHERE id = ?', to.id, p.id);
    //its plan comes with it: paid until where it was, then the receiver's to pay
    run('UPDATE shop_subs SET user_id = ? WHERE pool_id = ? AND status != \'ended\'', to.id, p.id);
    for (const s of all<ServerRow>('SELECT * FROM servers WHERE pool_id = ?', p.id)) await handOver('server', s, from, to, p.id, keepAdmin);
    for (const a of all<AppRow>('SELECT * FROM apps WHERE pool_id = ?', p.id)) await handOver('app', a, from, to, p.id, keepAdmin);
    run('UPDATE transfers SET status = \'accepted\', decided_at = ? WHERE id = ?', Date.now(), id);
    logActivity({ userId: to.id, event: 'pool:transfer', details: `${p.label} from ${from.username}` });
    emitEvent('pool.transferred', { from: from.uuid, to: to.uuid, pool: poolPublic(getPool(p.id)!) });
    return { success: true, poolId: p.id };
};

/** Declined by the receiver, or taken back by the sender */
export const dropTransfer = (user: UserRow, id: number) => {
    const t = one<TransferRow>('SELECT * FROM transfers WHERE id = ?', id);
    if (!t || t.status !== 'waiting' || (t.to_user !== user.id && t.from_user !== user.id)) throw new UserError('That transfer isn\'t waiting.');
    run('UPDATE transfers SET status = ?, decided_at = ? WHERE id = ?', t.to_user === user.id ? 'declined' : 'withdrawn', Date.now(), id);
};
