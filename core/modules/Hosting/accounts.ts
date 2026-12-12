import { startRoles } from './roles';
import crypto from 'node:crypto';
import { getSetting, one, run } from './db';
import type { UserRow } from './servers';
import { poolPublic as onePool, poolsOfUser } from './nodePools';
import { GLOBAL_ONLY_PERMS } from '@modules/AdminStore';

/**
 * Hosting: other people get accounts on this gmAdmin with their own servers, in a pool of RAM, storage and ports.
 * Off by default: then only full admins make servers, for themselves.
 */
export const hostingEnabled = () => getSetting('hosting_enabled', '0') === '1';
export const signupAllowed = () => hostingEnabled() && getSetting('allow_signup', '0') === '1';

type Limits = { memory?: number | null, disk?: number | null, cpu?: number | null, ports?: number | null };
export const defaultLimits = (): Limits => {
    try {
        return JSON.parse(getSetting('default_limits', '{}')) ?? {};
    } catch {
        return {};
    }
};
const limitOrNull = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * The hosting account (owner of servers, resource pool) of a gmAdmin admin, made on first use.
 * gmAdmin's own login is what counts; this row only carries the hosting data.
 * New accounts of admins who aren't full admins start with the host's default pool.
 */
export const hostingUserFor = (adminName: string, isAdmin: boolean): UserRow => {
    let user = one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', adminName);
    if (!user) {
        const l = isAdmin ? {} : defaultLimits();
        run(`INSERT INTO users (uuid, username, email, password_hash, is_admin, can_create, limit_memory, limit_disk, limit_cpu, limit_ports, created_at)
            VALUES (?, ?, ?, '!', ?, 1, ?, ?, ?, ?, ?)`, crypto.randomUUID(), adminName, `${adminName.toLowerCase()}@admins.gmadmin`,
        isAdmin ? 1 : 0, limitOrNull(l.memory), limitOrNull(l.disk), limitOrNull(l.cpu), limitOrNull(l.ports), Date.now());
        user = one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', adminName)!;
        startRoles(user.id, isAdmin);
    } else if (!!user.is_admin !== isAdmin) {
        run('UPDATE users SET is_admin = ? WHERE id = ?', isAdmin ? 1 : 0, user.id);
        user = { ...user, is_admin: isAdmin ? 1 : 0 };
    }
    return user;
};

/** The hosting account of an admin if it exists (doesn't make one) */
export const findHostingUser = (adminName: string) => one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', adminName);

/** What a server's owner can do on it: every permission that is about one server */
export const ownerPermissions = () => Object.keys(txCore.adminStore.getPermissionsList() as Record<string, string>)
    .filter((p) => !GLOBAL_ONLY_PERMS.includes(p));

/** The pool of an account, for the panel */
/** An account's pools (one per node it has room on), and whether it may make servers and apps */
export const poolPublic = (user: UserRow) => ({
    canCreate: !!user.can_create,
    pools: poolsOfUser(user.id).map(onePool),
});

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
