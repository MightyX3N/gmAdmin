/**
 * Sharing with others: an account invites other accounts to use what its plans give it.
 * - manage: like an admin on the picked servers (the same permissions the owner has there)
 * - create: make new servers from the owner's plans (the owner stays the owner and pays)
 * - delete: remove the owner's servers
 * - billing: see the owner's credits and billing
 * - invite: invite others to the owner's things
 * Per-server helpers (a moderator on one server) are still added on that server's Admins page.
 */
import { all, one, run } from './db';
import { UserError, type UserRow } from './servers';
import type { ServerRow } from './wings';
import { logActivity } from './activity';

export const SHARE_PERMS = ['manage', 'create', 'delete', 'billing', 'invite'] as const;
export type SharePerm = typeof SHARE_PERMS[number];
export type ShareRow = { id: number, owner_id: number, user_id: number, perms: string, servers: string, status: 'pending' | 'accepted', created_at: number };

const parse = (s: string) => {
    try { return JSON.parse(s) as any[]; } catch { return []; }
};
const userById = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);

/** Servers an owner can share: those not on a plan that doesn't allow it */
const shareableServers = (ownerId: number) => all<ServerRow & { shareable: number | null }>(`SELECT s.*, p.shareable FROM servers s
    LEFT JOIN subscriptions b ON b.id = s.subscription_id LEFT JOIN plans p ON p.id = b.plan_id
    WHERE s.owner_id = ? AND s.gm_server_id IS NOT NULL ORDER BY s.name`, ownerId)
    .filter((s) => s.shareable === null || !!s.shareable);

export const sharePublic = (row: ShareRow) => {
    const owner = userById(row.owner_id);
    const user = userById(row.user_id);
    const ids = parse(row.servers) as string[];
    const names = ids.map((id) => id.startsWith('app-')
        ? one<{ name: string }>('SELECT name FROM apps WHERE uuid = ?', id.slice(4))?.name
        : one<{ name: string }>('SELECT name FROM servers WHERE gm_server_id = ?', id)?.name).filter(Boolean);
    return {
        id: row.id,
        owner: owner?.username ?? '?',
        user: user?.username ?? '?',
        perms: parse(row.perms) as SharePerm[],
        servers: ids,
        serverNames: names as string[],
        status: row.status,
        createdAt: row.created_at,
    };
};

/** What this account shares and what's shared with it */
/** Apps an owner can share (as app-<id>) */
const shareableApps = (ownerId: number) => all<{ uuid: string, name: string, shareable: number | null }>(`SELECT a.uuid, a.name, p.shareable FROM apps a
    LEFT JOIN subscriptions b ON b.id = a.subscription_id LEFT JOIN plans p ON p.id = b.plan_id WHERE a.owner_id = ? ORDER BY a.name`, ownerId)
    .filter((a) => a.shareable === null || !!a.shareable);

export const sharesOf = (user: UserRow, forOwnerId?: number) => ({
    mine: all<ShareRow>('SELECT * FROM shares WHERE owner_id = ? ORDER BY id', user.id).map(sharePublic),
    withMe: all<ShareRow>('SELECT * FROM shares WHERE user_id = ? ORDER BY id', user.id).map(sharePublic),
    //the servers that can be picked: this account's, or those of an owner that lets it invite others
    servers: ((owner) => [
        ...shareableServers(owner).map((s) => ({ id: s.gm_server_id!, name: s.name })),
        ...shareableApps(owner).map((a) => ({ id: `app-${a.uuid}`, name: a.name })),
    ])(forOwnerId && forOwnerId !== user.id && shareAllows(forOwnerId, user.id, 'invite') ? forOwnerId : user.id),
    //accounts that let this one invite others to their things
    canInviteFor: all<ShareRow>('SELECT * FROM shares WHERE user_id = ? AND status = \'accepted\'', user.id)
        .filter((r) => parse(r.perms).includes('invite')).map((r) => ({ ownerId: r.owner_id, owner: userById(r.owner_id)?.username ?? '?' })),
});

/** The accepted share of an owner with a user, if it gives this permission */
export const shareAllows = (ownerId: number, userId: number, perm: SharePerm) => {
    const row = one<ShareRow>('SELECT * FROM shares WHERE owner_id = ? AND user_id = ? AND status = \'accepted\'', ownerId, userId);
    return !!row && parse(row.perms).includes(perm);
};
/** The owner shares this server (or app: app-<id>) with the account to use and manage */
export const shareAllowsServer = (ownerId: number, userId: number, serverId: string) => {
    const row = one<ShareRow>('SELECT * FROM shares WHERE owner_id = ? AND user_id = ? AND status = \'accepted\'', ownerId, userId);
    return !!row && parse(row.perms).includes('manage') && (parse(row.servers) as string[]).includes(serverId);
};

/** Owners whose plans this account can make servers on */
export const ownersSharingCreate = (userId: number) => all<ShareRow>('SELECT * FROM shares WHERE user_id = ? AND status = \'accepted\'', userId)
    .filter((r) => parse(r.perms).includes('create'))
    .map((r) => userById(r.owner_id)!)
    .filter(Boolean);

const findAccount = (nameOrEmail: string) => {
    const v = nameOrEmail.trim();
    return one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR (email = ? COLLATE NOCASE AND email NOT LIKE \'%@admins.gmadmin\')', v, v);
};

const cleanPerms = (perms: unknown) => {
    const list = Array.isArray(perms) ? perms.filter((p): p is SharePerm => SHARE_PERMS.includes(p)) : [];
    if (!list.length) throw new UserError('Pick at least one thing they can do.');
    return [...new Set(list)];
};
const cleanServers = (ownerId: number, servers: unknown, perms: SharePerm[]) => {
    const allowed = new Set<string | null>([...shareableServers(ownerId).map((s) => s.gm_server_id), ...shareableApps(ownerId).map((a) => `app-${a.uuid}`)]);
    const list = Array.isArray(servers) ? servers.map(String).filter((s) => allowed.has(s)) : [];
    if (perms.includes('manage') && !list.length) throw new UserError('Pick which servers they can use and manage.');
    return list;
};

/**
 * Invites an account to the owner's things. by: who invites (the owner, or someone the owner lets invite;
 * they can't give more than they have themselves).
 */
export const invite = (ownerId: number, by: UserRow, input: { who: string, perms: unknown, servers: unknown }) => {
    const owner = userById(ownerId);
    if (!owner) throw new UserError('No such account.');
    let perms = cleanPerms(input.perms);
    if (by.id !== ownerId) {
        const mine = one<ShareRow>('SELECT * FROM shares WHERE owner_id = ? AND user_id = ? AND status = \'accepted\'', ownerId, by.id);
        const have = mine ? parse(mine.perms) as SharePerm[] : [];
        if (!have.includes('invite')) throw new UserError(`${owner.username} doesn't let you invite others.`);
        perms = perms.filter((p) => have.includes(p));
        if (!perms.length) throw new UserError('You can only give what you have yourself.');
    }
    const user = findAccount(String(input.who ?? ''));
    if (!user) throw new UserError('There\'s no account with that name or email.');
    if (user.id === ownerId) throw new UserError('That\'s the owner\'s own account.');
    const servers = cleanServers(ownerId, input.servers, perms);
    if (one('SELECT id FROM shares WHERE owner_id = ? AND user_id = ?', ownerId, user.id)) {
        throw new UserError(`${user.username} is already invited. Edit that invite instead.`);
    }
    run('INSERT INTO shares (owner_id, user_id, perms, servers, status, created_at) VALUES (?, ?, ?, ?, \'pending\', ?)',
        ownerId, user.id, JSON.stringify(perms), JSON.stringify(servers), Date.now());
    logActivity({ userId: by.id, event: 'share:invite', details: `${user.username} to ${owner.username}'s servers` });
};

export const getShare = (id: number) => one<ShareRow>('SELECT * FROM shares WHERE id = ?', id);

/** Can this account change or remove a share: its owner, or the invited account (to leave) */
export const assertShareOwner = (row: ShareRow | undefined, user: UserRow) => {
    if (!row) throw new UserError('No such invite.');
    if (row.owner_id !== user.id) throw new UserError('Only the owner can change this invite.');
    return row;
};

export const editShare = async (row: ShareRow, input: { perms: unknown, servers: unknown }) => {
    const before = parse(row.servers) as string[];
    const perms = cleanPerms(input.perms);
    const servers = cleanServers(row.owner_id, input.servers, perms);
    run('UPDATE shares SET perms = ?, servers = ? WHERE id = ?', JSON.stringify(perms), JSON.stringify(servers), row.id);
    if (row.status === 'accepted') await applyShare(getShare(row.id)!, before);
};

export const acceptShare = async (row: ShareRow | undefined, user: UserRow) => {
    if (!row || row.user_id !== user.id) throw new UserError('No such invite.');
    run('UPDATE shares SET status = \'accepted\' WHERE id = ?', row.id);
    await applyShare(getShare(row.id)!, []);
    logActivity({ userId: user.id, event: 'share:accept', details: userById(row.owner_id)?.username });
};

/** Removes a share (the owner takes it back, or the invited account leaves or declines) */
export const removeShare = async (row: ShareRow | undefined, user: UserRow) => {
    if (!row || (row.owner_id !== user.id && row.user_id !== user.id)) throw new UserError('No such invite.');
    run('DELETE FROM shares WHERE id = ?', row.id);
    if (row.status === 'accepted') await takeAway(row, parse(row.servers));
};

/** The permissions the owner has on a server (what "manage" gives) */
const ownerPermsOn = async (server: ServerRow) => {
    const { ownerPermissions } = await import('./accounts');
    const { isLockedServer, LOCKED_PERMISSIONS } = await import('./billing');
    return isLockedServer(server) ? ownerPermissions().filter((p) => LOCKED_PERMISSIONS.includes(p)) : ownerPermissions();
};

const setPerms = async (username: string, serverId: string, perms: string[] | null) => {
    const admin = txCore.adminStore.getAdminByName(username);
    //hosts already have everything everywhere
    if (!admin || (admin.permissions?.includes('all_permissions') && !admin.servers)) return;
    await txCore.adminStore.setAdminServerPerms(username, serverId, perms).catch(() => { });
};

/** Gives the invited account its permissions on the shared servers (and takes them off servers no longer shared) */
const applyShare = async (row: ShareRow, before: string[]) => {
    const user = userById(row.user_id);
    if (!user) return;
    const perms = parse(row.perms) as SharePerm[];
    const servers = perms.includes('manage') ? parse(row.servers) as string[] : [];
    for (const id of servers) {
        if (id.startsWith('app-')) continue; //apps check shares themselves
        const server = one<ServerRow>('SELECT * FROM servers WHERE gm_server_id = ?', id);
        if (server) await setPerms(user.username, id, await ownerPermsOn(server));
    }
    for (const id of before.filter((b) => !servers.includes(b) && !b.startsWith('app-'))) await setPerms(user.username, id, null);
};
const takeAway = async (row: ShareRow, servers: string[]) => {
    const user = userById(row.user_id);
    if (!user) return;
    for (const id of servers) if (!id.startsWith('app-')) await setPerms(user.username, id, null);
};

/** A server's plan changed (locked or not): everyone it's shared with gets the owner's permissions there again */
export const sharePermsFor = async (server: ServerRow, perms: string[]) => {
    if (!server.gm_server_id) return;
    for (const row of all<ShareRow>('SELECT * FROM shares WHERE owner_id = ? AND status = \'accepted\'', server.owner_id)) {
        if (!parse(row.perms).includes('manage') || !parse(row.servers).includes(server.gm_server_id)) continue;
        const user = userById(row.user_id);
        if (user) await setPerms(user.username, server.gm_server_id, perms);
    }
};

/** A new server made by someone the owner shares "create" with: they get to manage it too */
export const addServerToShare = async (ownerId: number, userId: number, gmServerId: string) => {
    const row = one<ShareRow>('SELECT * FROM shares WHERE owner_id = ? AND user_id = ?', ownerId, userId);
    if (!row) return;
    const servers = [...new Set([...(parse(row.servers) as string[]), gmServerId])];
    const perms = [...new Set([...(parse(row.perms) as SharePerm[]), 'manage'])];
    run('UPDATE shares SET servers = ?, perms = ? WHERE id = ?', JSON.stringify(servers), JSON.stringify(perms), row.id);
    await applyShare(getShare(row.id)!, []);
};
