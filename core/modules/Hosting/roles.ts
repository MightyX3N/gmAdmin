/**
 * Roles: what people may do. An account can have several roles; together they give everything each role gives.
 * - Owner: everything, can't be removed; one account has it (it changes hands only when the owner gives it away).
 * - Admin: all of the host area, ready-made (the owner can change it).
 * - User: what every new account gets.
 * - The host's own roles ("Moderator", "Supporter"), with the permissions picked for each.
 * A role can have a matching Discord role and WordPress roles: giving it here gives those there (roleSync).
 *
 * Permissions of a role (ROLE_PERMS) are in three groups: parts of the host area, things on every server, and what
 * accounts may do with their own pool. A role with every part of the host area is a full host (all_permissions).
 */
import consoleFactory from '@lib/console';
import { all, one, run, tx } from './db';
import { UserError, type UserRow } from './servers';
import { emitEvent } from './webhooks';
import { logActivity } from './activity';
const console = consoleFactory('Hosting:Roles');

export type RoleRow = {
    id: number, name: string, color: string, perms: string, system: 'owner' | 'admin' | 'user' | null, for_new: number,
    discord_role: string, wp_roles: string, sort: number, created_at: number,
};

/** What a role can give, as the role editor shows it; grants: the permissions it turns into */
export const ROLE_PERMS = [
    { id: 'host.overview', group: 'Host area', label: 'Overview', grants: ['host.overview'] },
    { id: 'host.servers', group: 'Host area', label: 'Host servers', grants: ['host.servers'] },
    { id: 'host.nodes', group: 'Host area', label: 'Nodes', grants: ['host.nodes'] },
    { id: 'host.library', group: 'Host area', label: 'Library and recipes', grants: ['host.library'] },
    { id: 'host.accounts', group: 'Host area', label: 'Accounts', grants: ['host.accounts', 'manage.admins'] },
    { id: 'host.roles', group: 'Host area', label: 'Roles', grants: ['host.roles'] },
    { id: 'host.shop', group: 'Host area', label: 'Shop', grants: ['host.shop'] },
    { id: 'host.pages', group: 'Host area', label: 'Website pages', grants: ['host.pages'] },
    { id: 'host.settings', group: 'Host area', label: 'Settings', grants: ['host.settings', 'txadmin.log.view'] },
    { id: 'srv.console', group: 'Every server', label: 'Console', grants: ['console.view', 'console.write', 'server.log.view'] },
    {
        id: 'srv.players', group: 'Every server', label: 'Players, bans and allowlist',
        grants: ['players.direct_message', 'players.whitelist', 'players.warn', 'players.kick', 'players.ban', 'players.freeze', 'announcement', 'players.remove_ids'],
    },
    { id: 'srv.files', group: 'Every server', label: 'Files', grants: ['server.files.view', 'server.files.write', 'server.cfg.editor'] },
    { id: 'srv.settings', group: 'Every server', label: 'Settings', grants: ['settings.view', 'settings.write', 'commands.resources'] },
    { id: 'srv.power', group: 'Every server', label: 'Start and stop', grants: ['control.server'] },
    { id: 'own.create', group: 'Their own', label: 'Make servers and apps in their pool', grants: [] },
    { id: 'own.test', group: 'Their own', label: 'Ask for a test pool', grants: [] },
    { id: 'own.assistant', group: 'Their own', label: 'Use the Assistant', grants: [] },
] as const;
type PermId = typeof ROLE_PERMS[number]['id'];
const HOST_IDS = ROLE_PERMS.filter((p) => p.group === 'Host area').map((p) => p.id) as string[];
const COLORS = ['grey', 'blue', 'green', 'amber', 'red', 'pink'];

const parse = (s: string) => { try { return JSON.parse(s || '[]'); } catch { return []; } };
export const getRole = (id: number) => one<RoleRow>('SELECT * FROM roles WHERE id = ?', id);
export const listRoles = () => all<RoleRow>('SELECT * FROM roles ORDER BY sort, id');
export const rolesOf = (userId: number) => all<RoleRow & { source: string }>('SELECT r.*, ur.source FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ? ORDER BY r.sort, r.id', userId);
const ownerRole = () => one<RoleRow>('SELECT * FROM roles WHERE system = \'owner\'');

export const rolePublic = (r: RoleRow) => ({
    id: r.id, name: r.name, color: r.color, perms: parse(r.perms) as string[], system: r.system, forNew: !!r.for_new,
    discordRole: r.discord_role || null, wpRoles: parse(r.wp_roles) as string[],
    accounts: one<{ n: number }>('SELECT COUNT(*) AS n FROM user_roles WHERE role_id = ?', r.id)?.n ?? 0,
});

/**
 * What an account's roles give: global (host area parts, or all_permissions when a role has all of it),
 * every (permissions on every server), own (what it may do with its own pool)
 */
export const effectiveOf = (userId: number) => {
    const ids = new Set<string>();
    for (const r of rolesOf(userId)) for (const p of parse(r.perms) as string[]) ids.add(p);
    const fullHost = ids.has('all_permissions') || HOST_IDS.every((h) => ids.has(h));
    const global = new Set<string>();
    const every = new Set<string>();
    for (const p of ROLE_PERMS) {
        if (!ids.has(p.id)) continue;
        for (const g of p.grants) (p.group === 'Every server' ? every : global).add(g);
    }
    if (fullHost) global.add('all_permissions');
    return { ids, fullHost, global: [...global], every: [...every], own: { create: ids.has('own.create'), test: ids.has('own.test'), assistant: ids.has('own.assistant') } };
};
/** The same for an admin of the panel, by name (accounts are panel admins with the same name) */
export const effectiveOfName = (name: string) => {
    const u = one<{ id: number }>('SELECT id FROM users WHERE username = ? COLLATE NOCASE', name);
    return u ? effectiveOf(u.id) : null;
};

/** Makes the first roles: Owner (the main admin), Admin (other hosts), User (everyone else, and new accounts) */
export const initRoles = () => {
    //Pricing and Payments became the Shop: roles that had either get the Shop
    for (const r of all<{ id: number, perms: string }>('SELECT id, perms FROM roles WHERE perms LIKE \'%host.pricing%\' OR perms LIKE \'%host.credits%\'')) {
        const perms: string[] = JSON.parse(r.perms || '[]');
        run('UPDATE roles SET perms = ? WHERE id = ?', JSON.stringify([...new Set(perms.map((p) => (p === 'host.pricing' || p === 'host.credits' ? 'host.shop' : p)))]), r.id);
    }
    if (one('SELECT 1 FROM roles LIMIT 1')) return;
    const now = Date.now();
    tx(() => {
        const ins = (name: string, color: string, perms: string[], system: string, forNew: number, sort: number) =>
            Number(run('INSERT INTO roles (name, color, perms, system, for_new, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', name, color, JSON.stringify(perms), system, forNew, sort, now).lastInsertRowid);
        const owner = ins('Owner', 'amber', ['all_permissions'], 'owner', 0, 1);
        const admin = ins('Admin', 'red', HOST_IDS, 'admin', 0, 2);
        const user = ins('User', 'grey', ['own.create', 'own.test', 'own.assistant'], 'user', 1, 99);
        const master = (txCore?.adminStore?.getRawAdminsList?.() as any[] | undefined)?.find((a) => a.master)?.name;
        for (const u of all<UserRow>('SELECT * FROM users')) {
            const role = u.is_admin ? (master && u.username.toLowerCase() === String(master).toLowerCase() ? owner : admin) : user;
            run('INSERT OR IGNORE INTO user_roles (user_id, role_id, source, created_at) VALUES (?, ?, \'host\', ?)', u.id, role, now);
        }
        //no main admin found: the first host is the owner
        if (!one('SELECT 1 FROM user_roles WHERE role_id = ?', owner)) {
            const first = one<{ id: number }>('SELECT id FROM users WHERE is_admin = 1 ORDER BY id');
            if (first) {
                run('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', first.id, admin);
                run('INSERT OR IGNORE INTO user_roles (user_id, role_id, source, created_at) VALUES (?, ?, \'host\', ?)', first.id, owner, now);
            }
        }
    });
    console.log('Made the first roles: Owner, Admin and User.');
};

//MARK: Changing roles
const parsePerms = (v: unknown) => {
    const known = ROLE_PERMS.map((p) => p.id) as string[];
    const list = Array.isArray(v) ? v.map(String).filter((p) => known.includes(p) || p === 'all_permissions') : [];
    return [...new Set(list)];
};
export const saveRole = (id: number | null, input: any) => {
    const cur = id ? getRole(id) : undefined;
    if (id && !cur) throw new UserError('No such role.');
    if (cur?.system === 'owner') throw new UserError('The Owner role has everything and can\'t be changed.');
    const name = String(input?.name ?? cur?.name ?? '').trim().slice(0, 32);
    if (!name) throw new UserError('Give the role a name.');
    const clash = one<{ id: number }>('SELECT id FROM roles WHERE name = ? COLLATE NOCASE', name);
    if (clash && clash.id !== id) throw new UserError('A role with that name exists already.');
    const color = COLORS.includes(input?.color) ? input.color : cur?.color ?? 'grey';
    const perms = input?.perms !== undefined ? parsePerms(input.perms) : parse(cur?.perms ?? '[]');
    const forNew = input?.forNew !== undefined ? (input.forNew ? 1 : 0) : cur?.for_new ?? 0;
    const discord = input?.discordRole !== undefined ? String(input.discordRole ?? '').replace(/\D/g, '').slice(0, 30) : cur?.discord_role ?? '';
    const wp = input?.wpRoles !== undefined ? (Array.isArray(input.wpRoles) ? input.wpRoles.map((x: unknown) => String(x).replace(/[^a-z0-9_-]/gi, '').slice(0, 40)).filter(Boolean) : []) : parse(cur?.wp_roles ?? '[]');
    if (cur) {
        run('UPDATE roles SET name = ?, color = ?, perms = ?, for_new = ?, discord_role = ?, wp_roles = ? WHERE id = ?', name, color, JSON.stringify(perms), forNew, discord, JSON.stringify(wp), cur.id);
    } else {
        const sort = (one<{ m: number }>('SELECT MAX(sort) AS m FROM roles WHERE system IS NULL OR system != \'user\'')?.m ?? 10) + 1;
        id = Number(run('INSERT INTO roles (name, color, perms, for_new, discord_role, wp_roles, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            name, color, JSON.stringify(perms), forNew, discord, JSON.stringify(wp), sort, Date.now()).lastInsertRowid);
    }
    //everyone with it gets what it gives now
    const role = getRole(id!)!;
    for (const u of all<{ user_id: number }>('SELECT user_id FROM user_roles WHERE role_id = ?', role.id)) void applyRoles(u.user_id);
    return role;
};
export const deleteRole = async (id: number) => {
    const r = getRole(id);
    if (!r) throw new UserError('No such role.');
    if (r.system) throw new UserError(`${r.name} can't be deleted; it is one of gmAdmin's own roles.`);
    const users = all<{ user_id: number }>('SELECT user_id FROM user_roles WHERE role_id = ?', id).map((u) => u.user_id);
    for (const u of users) await takeRole(u, id, 'host');
    run('DELETE FROM roles WHERE id = ?', id);
};

/** Gives an account a role (source: host, kofi, api, discord…) */
export const giveRole = async (userId: number, roleId: number, source = 'host') => {
    const r = getRole(roleId);
    if (!r) throw new UserError('No such role.');
    if (r.system === 'owner') throw new UserError('The Owner role can only be given away by the owner.');
    if (one('SELECT 1 FROM user_roles WHERE user_id = ? AND role_id = ?', userId, roleId)) return false;
    run('INSERT INTO user_roles (user_id, role_id, source, created_at) VALUES (?, ?, ?, ?)', userId, roleId, source, Date.now());
    await applyRoles(userId);
    changed(userId, r, 'given', source);
    return true;
};
export const takeRole = async (userId: number, roleId: number, source = 'host') => {
    const r = getRole(roleId);
    if (!r) throw new UserError('No such role.');
    if (r.system === 'owner') throw new UserError('The owner keeps the Owner role. They can give it to someone else.');
    const res = run('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', userId, roleId);
    if (!res.changes) return false;
    await applyRoles(userId);
    changed(userId, r, 'taken', source);
    return true;
};
/** Exactly these roles (the Owner role stays where it is) */
export const setRoles = async (userId: number, roleIds: number[], source = 'host') => {
    const want = new Set(roleIds.map(Number));
    for (const r of rolesOf(userId)) if (!want.has(r.id) && r.system !== 'owner') await takeRole(userId, r.id, source);
    for (const id of want) {
        if (getRole(id)?.system === 'owner') continue;
        await giveRole(userId, id, source);
    }
};
/** The owner gives the Owner role to another account (they become Admin) */
export const giveOwner = async (fromUserId: number, toUserId: number) => {
    const owner = ownerRole()!;
    if (!one('SELECT 1 FROM user_roles WHERE user_id = ? AND role_id = ?', fromUserId, owner.id)) throw new UserError('Only the owner can give the Owner role away.');
    const to = one<UserRow>('SELECT * FROM users WHERE id = ?', toUserId);
    if (!to) throw new UserError('No such account.');
    const admin = one<RoleRow>('SELECT * FROM roles WHERE system = \'admin\'');
    run('UPDATE user_roles SET user_id = ? WHERE user_id = ? AND role_id = ?', toUserId, fromUserId, owner.id);
    if (admin) run('INSERT OR IGNORE INTO user_roles (user_id, role_id, source, created_at) VALUES (?, ?, \'host\', ?)', fromUserId, admin.id, Date.now());
    //gmAdmin's main admin goes with it
    const from = one<UserRow>('SELECT * FROM users WHERE id = ?', fromUserId)!;
    const store = txCore.adminStore as any;
    const list = store.admins as any[] | undefined;
    if (list) {
        for (const a of list) {
            if (a.name.toLowerCase() === from.username.toLowerCase()) a.master = false;
            if (a.name.toLowerCase() === to.username.toLowerCase()) a.master = true;
        }
        await store.writeAdminsFile();
    }
    await applyRoles(fromUserId);
    await applyRoles(toUserId);
    logActivity({ userId: toUserId, event: 'role:owner', details: `${from.username} gave the Owner role to ${to.username}` });
};

/** A new account's first roles, written at once (hosts: Admin; everyone else: the roles marked "Given to new accounts") */
export const startRoles = (userId: number, isAdmin: boolean) => {
    if (!one('SELECT 1 FROM roles LIMIT 1') || one('SELECT 1 FROM user_roles WHERE user_id = ?', userId)) return;
    const rows = isAdmin ? all<RoleRow>('SELECT * FROM roles WHERE system = \'admin\'') : all<RoleRow>('SELECT * FROM roles WHERE for_new = 1');
    for (const r of rows) run('INSERT OR IGNORE INTO user_roles (user_id, role_id, source, created_at) VALUES (?, ?, \'new\', ?)', userId, r.id, Date.now());
};

/** New accounts get the roles marked "Given to new accounts" */
export const giveNewAccountRoles = async (userId: number) => {
    for (const r of all<RoleRow>('SELECT * FROM roles WHERE for_new = 1')) {
        run('INSERT OR IGNORE INTO user_roles (user_id, role_id, source, created_at) VALUES (?, ?, \'new\', ?)', userId, r.id, Date.now());
    }
    await applyRoles(userId);
};

/**
 * What an account may do follows its roles: its gmAdmin login (a full host, or an account with its own servers),
 * whether it can make servers. Permissions on every server and parts of the host area are read when it logs in
 * (AuthedAdmin) from effectiveOf.
 */
export const applyRoles = async (userId: number) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!u) return;
    const eff = effectiveOf(userId);
    run('UPDATE users SET is_admin = ?, can_create = ? WHERE id = ?', eff.fullHost ? 1 : 0, eff.fullHost || eff.own.create ? 1 : 0, userId);
    const admin = txCore.adminStore.getAdminByName(u.username) as any;
    if (!admin) return;
    const isFull = admin.permissions?.includes('all_permissions') && !admin.servers;
    try {
        if (eff.fullHost && !isFull) {
            await txCore.adminStore.editAdmin(u.username, null, undefined, undefined, ['all_permissions'], null);
        } else if (!eff.fullHost) {
            //an account: its own servers (the servers map), and the parts of the host area its roles give
            const perms = eff.global.filter((p) => p !== 'all_permissions');
            await txCore.adminStore.editAdmin(u.username, null, undefined, undefined, perms, isFull ? await ownServersMap(userId) : undefined);
        }
    } catch (error) {
        console.warn(`Roles of ${u.username}: ${(error as Error).message}`);
    }
};
/** An account's own servers, with the owner's permissions (when a host becomes an account again) */
const ownServersMap = async (userId: number) => {
    const { ownerPermissions } = await import('./accounts');
    const out: Record<string, string[]> = {};
    for (const s of all<{ gm_server_id: string }>('SELECT gm_server_id FROM servers WHERE owner_id = ? AND gm_server_id IS NOT NULL', userId)) out[s.gm_server_id] = ownerPermissions();
    return out;
};

/** Tells Discord, WordPress and webhooks about a role given or taken */
const changed = (userId: number, role: RoleRow, how: 'given' | 'taken', source: string) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    if (!u) return;
    logActivity({ userId, event: 'role:change', details: `${role.name} ${how}${source !== 'host' ? ` (${source})` : ''}` });
    emitEvent('role.changed', { user: { id: u.id, uuid: u.uuid, username: u.username, email: u.email }, role: { id: role.id, name: role.name }, change: how, roles: rolesOf(userId).map((r) => r.name) });
    import('./roleSync').then((m) => m.syncRole(u, role, how)).catch((error) => console.warn(`Role sync: ${(error as Error).message}`));
};

/** Roles for the account editor and the API */
export const userRolesPublic = (userId: number) => rolesOf(userId).map((r) => ({ id: r.id, name: r.name, color: r.color, system: r.system, source: r.source }));
export { COLORS as ROLE_COLORS };
export type { PermId };

/** The part of the host area a /hosting request belongs to (null: only full hosts) */
const HOST_PATHS: [RegExp, string[]][] = [
    [/^\/hosting\/overview/, ['host.overview']],
    [/^\/hosting\/(nodes|node-groups|node-joins|local-node)(\/|$)/, ['host.nodes', 'host.overview']],
    [/^\/hosting\/(games|recipes|shared-folders|storage)(\/|$)/, ['host.library']],
    [/^\/hosting\/(accounts|users|api-keys|test-requests|pools)(\/|$)/, ['host.accounts']],
    [/^\/hosting\/roles(\/|$)/, ['host.roles']],
    [/^\/hosting\/shop(\/|$)/, ['host.shop']],
    [/^\/hosting\/(pages|site)(\/|$)/, ['host.pages']],
    [/^\/hosting\/(settings|domains|default-ways|updates|extensions)(\/|$)/, ['host.settings']],
];
export const hostPermsForPath = (path: string) => HOST_PATHS.find(([re]) => re.test(path))?.[1] ?? null;
