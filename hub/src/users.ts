import crypto from 'node:crypto';
import { all, one, run } from './db';
import { hashPassword, validatePassword } from './auth';
import { UserError, getPool, type UserRow } from './servers';
import { emitEvent } from './webhooks';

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
    pool: getPool(u),
});

export type UserInput = {
    username?: string;
    email?: string;
    password?: string;
    isAdmin?: boolean;
    canCreate?: boolean;
    externalId?: string | null;
    limits?: { memory?: number | null, disk?: number | null, cpu?: number | null, ports?: number | null };
};

const checkUsername = (u: unknown) => {
    if (typeof u !== 'string' || !/^[A-Za-z0-9_.-]{3,32}$/.test(u)) {
        throw new UserError('The username needs 3 to 32 letters, numbers, dots, dashes or underscores.');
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
    if (one('SELECT id FROM users WHERE username = ?', username)) throw new UserError('That username is taken.');
    if (one('SELECT id FROM users WHERE email = ?', email)) throw new UserError('That email address already has an account.');
    if (input.externalId && one('SELECT id FROM users WHERE external_id = ?', input.externalId)) throw new UserError('That external id is already used.');
    const l = input.limits ?? {};
    const res = run(`INSERT INTO users (uuid, username, email, password_hash, is_admin, limit_memory, limit_disk, limit_cpu,
        limit_ports, can_create, external_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(), username, email, await hashPassword(password), input.isAdmin ? 1 : 0,
    parseLimit(l.memory, 'RAM'), parseLimit(l.disk, 'storage'), parseLimit(l.cpu, 'CPU'), parseLimit(l.ports, 'ports'),
    input.canCreate === false ? 0 : 1, input.externalId ?? null, Date.now());
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(res.lastInsertRowid))!;
    emitEvent('user.created', userPublic(user));
    return user;
};

export const updateUser = async (user: UserRow, input: UserInput) => {
    const username = input.username !== undefined ? checkUsername(input.username) : user.username;
    const email = input.email !== undefined ? checkEmail(input.email) : user.email;
    if (username.toLowerCase() !== user.username.toLowerCase() && one('SELECT id FROM users WHERE username = ?', username)) {
        throw new UserError('That username is taken.');
    }
    if (email.toLowerCase() !== user.email.toLowerCase() && one('SELECT id FROM users WHERE email = ?', email)) {
        throw new UserError('That email address already has an account.');
    }
    let hash = user.password_hash;
    if (input.password !== undefined && input.password !== '') {
        const problem = validatePassword(input.password);
        if (problem) throw new UserError(problem);
        hash = await hashPassword(input.password);
        //log out everywhere else
        run('DELETE FROM sessions WHERE user_id = ?', user.id);
    }
    const l = input.limits;
    run(`UPDATE users SET username = ?, email = ?, password_hash = ?, is_admin = ?, can_create = ?, external_id = ?,
        limit_memory = ?, limit_disk = ?, limit_cpu = ?, limit_ports = ? WHERE id = ?`,
    username, email, hash,
    input.isAdmin !== undefined ? (input.isAdmin ? 1 : 0) : user.is_admin,
    input.canCreate !== undefined ? (input.canCreate ? 1 : 0) : user.can_create,
    input.externalId !== undefined ? input.externalId : user.external_id,
    l && 'memory' in l ? parseLimit(l.memory, 'RAM') : user.limit_memory,
    l && 'disk' in l ? parseLimit(l.disk, 'storage') : user.limit_disk,
    l && 'cpu' in l ? parseLimit(l.cpu, 'CPU') : user.limit_cpu,
    l && 'ports' in l ? parseLimit(l.ports, 'ports') : user.limit_ports,
    user.id);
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
    run('DELETE FROM users WHERE id = ?', user.id);
    emitEvent('user.deleted', pub);
};

export const listUsers = () => all<UserRow>('SELECT * FROM users ORDER BY username COLLATE NOCASE');
export const getUser = (id: number) => one<UserRow>('SELECT * FROM users WHERE id = ?', id);
