import crypto from 'node:crypto';
import { all, one, run } from './db';
import { validatePassword } from './auth';
import consts from '@shared/consts';
import { UserError, type UserRow } from './servers';
import { emitEvent } from './webhooks';
import { poolPublic, poolsOfUser } from './nodePools';
import { balanceOf } from './shop';

const parseLimit = (v: unknown, name: string): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new UserError(`Invalid ${name} limit.`);
    return n;
};

export const userPublic = (u: UserRow) => ({
    id: u.id,
    uuid: u.uuid,
    username: u.username,
    email: u.email,
    isAdmin: !!u.is_admin,
    canCreate: !!u.can_create,
    externalId: u.external_id,
    createdAt: u.created_at,
    pools: poolsOfUser(u.id).map(poolPublic),
    credits: balanceOf(u.id),
    roles: all<{ name: string }>('SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ? ORDER BY r.sort, r.id', u.id).map((r) => r.name),
});

export type UserInput = {
    username?: string;
    email?: string;
    password?: string;
    isAdmin?: boolean;
    canCreate?: boolean;
    externalId?: string | null;
    /** its own pool size (set by the host: nothing to pay) */
    limits?: { memory?: number | null, disk?: number | null, cpu?: number | null, ports?: number | null, servers?: number | null };
};

//the same names gmAdmin's login takes: every hosting account is a gmAdmin account
const checkUsername = (u: unknown) => {
    if (typeof u !== 'string' || !consts.regexValidFivemUsername.test(u)) {
        throw new UserError('The username needs 3 to 20 letters, numbers and the characters _ . - (starting and ending with a letter or number).');
    }
    return u;
};
const checkEmail = (e: unknown) => {
    if (typeof e !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200) throw new UserError('Invalid email address.');
    return e;
};

export const createUser = async (input: UserInput) => {
    const username = checkUsername(input.username);
    const email = checkEmail(input.email);
    //no password = a random one; the user (or the shop) sets one later
    const password = input.password ?? crypto.randomBytes(24).toString('base64url');
    const pwProblem = validatePassword(password);
    if (pwProblem) throw new UserError(pwProblem);
    if (one('SELECT id FROM users WHERE username = ?', username) || txCore.adminStore.getAdminByName(username)) {
        throw new UserError('That username is taken.');
    }
    if (one('SELECT id FROM users WHERE email = ?', email)) throw new UserError('That email address already has an account.');
    if (input.externalId && one('SELECT id FROM users WHERE external_id = ?', input.externalId)) throw new UserError('That external id is already used.');
    const l = input.limits ?? {};
    const res = run(`INSERT INTO users (uuid, username, email, password_hash, is_admin, limit_memory, limit_disk, limit_cpu,
        limit_ports, can_create, external_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(), username, email, '!', input.isAdmin ? 1 : 0,
    parseLimit(l.memory, 'RAM'), parseLimit(l.disk, 'storage'), parseLimit(l.cpu, 'CPU'), parseLimit(l.ports, 'ports'),
    input.canCreate === false ? 0 : 1, input.externalId ?? null, Date.now());
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(res.lastInsertRowid))!;
    const { startRoles } = await import('./roles');
    startRoles(user.id, !!input.isAdmin);
    //their gmAdmin login: host admins get everything, others only the servers they make (or are given)
    try {
        await txCore.adminStore.addAdmin(username, false, false, password, input.isAdmin ? ['all_permissions'] : [], input.isAdmin ? undefined : {});
        //a password given here is theirs to use, not a temporary one
        if (input.password) await txCore.adminStore.editAdmin(username, password);
    } catch (error) {
        run('DELETE FROM users WHERE id = ?', user.id);
        throw new UserError(`Could not make the gmAdmin login: ${(error as Error).message}`);
    }
    emitEvent('user.created', userPublic(user));
    return user;
};

export const updateUser = async (user: UserRow, input: UserInput) => {
    if (input.username !== undefined && input.username.toLowerCase() !== user.username.toLowerCase()) {
        throw new UserError('Usernames can\'t be changed (it is their gmAdmin login).');
    }
    const username = user.username;
    const email = input.email !== undefined ? checkEmail(input.email) : user.email;
    if (username.toLowerCase() !== user.username.toLowerCase() && one('SELECT id FROM users WHERE username = ?', username)) {
        throw new UserError('That username is taken.');
    }
    if (email.toLowerCase() !== user.email.toLowerCase() && one('SELECT id FROM users WHERE email = ?', email)) {
        throw new UserError('That email address already has an account.');
    }
    const hash = user.password_hash;
    if (input.password !== undefined && input.password !== '') {
        const problem = validatePassword(input.password);
        if (problem) throw new UserError(problem);
        //their gmAdmin login
        if (txCore.adminStore.getAdminByName(username)) await txCore.adminStore.editAdmin(username, input.password);
    }
    if (input.isAdmin !== undefined && !!input.isAdmin !== !!user.is_admin && txCore.adminStore.getAdminByName(username)) {
        await txCore.adminStore.editAdmin(username, null, undefined, undefined, input.isAdmin ? ['all_permissions'] : [], input.isAdmin ? null : {});
    }
    const l = input.limits;
    run(`UPDATE users SET username = ?, email = ?, password_hash = ?, is_admin = ?, can_create = ?, external_id = ?,
        limit_memory = ?, limit_disk = ?, limit_cpu = ?, limit_ports = ?, limit_servers = ?, pool_kind = ? WHERE id = ?`,
    username, email, hash,
    input.isAdmin !== undefined ? (input.isAdmin ? 1 : 0) : user.is_admin,
    input.canCreate !== undefined ? (input.canCreate ? 1 : 0) : user.can_create,
    input.externalId !== undefined ? input.externalId : user.external_id,
    l && 'memory' in l ? parseLimit(l.memory, 'RAM') : user.limit_memory,
    l && 'disk' in l ? parseLimit(l.disk, 'storage') : user.limit_disk,
    l && 'cpu' in l ? parseLimit(l.cpu, 'CPU') : user.limit_cpu,
    l && 'ports' in l ? parseLimit(l.ports, 'ports') : user.limit_ports,
    l && 'servers' in l ? parseLimit(l.servers, 'servers') : (user as any).limit_servers ?? null,
    l ? 'own' : (user as any).pool_kind ?? null,
    user.id);
    if (l) run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
    const updated = one<UserRow>('SELECT * FROM users WHERE id = ?', user.id)!;
    emitEvent('user.updated', userPublic(updated));
    return updated;
};

export const deleteUser = (user: UserRow) => {
    const count = one<any>('SELECT COUNT(*) AS n FROM servers WHERE owner_id = ?', user.id).n;
    if (count) throw new UserError(`Delete or move this account's ${count} server(s) first.`);
    if (user.is_admin && one<any>('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1').n <= 1) {
        throw new UserError('You can\'t delete the last host admin.');
    }
    const pub = userPublic(user);
    const vault = txCore.adminStore.getAdminByName(user.username);
    if (vault?.master) throw new UserError('That is the master account, it can\'t be deleted.');
    run('DELETE FROM users WHERE id = ?', user.id);
    if (vault) txCore.adminStore.deleteAdmin(user.username).catch(() => { });
    emitEvent('user.deleted', pub);
};

export const listUsers = () => all<UserRow>('SELECT * FROM users ORDER BY username COLLATE NOCASE');
export const getUser = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);
