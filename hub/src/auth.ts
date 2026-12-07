import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type Koa from 'koa';
import { one, run } from './db';
import type { UserRow } from './servers';

/**
 * Logins (cookie sessions with a CSRF token) and API keys.
 * API keys look like gmh_<identifier>_<secret>; "application" keys belong to host admins
 * and can use the admin API, "client" keys act as their user.
 */
export const SESSION_COOKIE = 'gmhub_session';
const SESSION_DAYS = 14;

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);
export const checkPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

export const validatePassword = (pw: unknown) => {
    if (typeof pw !== 'string' || pw.length < 8) return 'The password needs at least 8 characters.';
    if (pw.length > 128) return 'The password is too long.';
    return null;
};

export type AuthState = {
    user: UserRow;
    via: 'session' | 'apikey';
    keyType?: 'application' | 'client';
    csrf?: string;
};

export const createSession = (ctx: Koa.Context, userId: number) => {
    const token = randomToken();
    const csrf = randomToken(18);
    const now = Date.now();
    run('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at, ip) VALUES (?, ?, ?, ?, ?, ?)',
        sha256(token), userId, csrf, now, now + SESSION_DAYS * 86400_000, ctx.ip);
    ctx.cookies.set(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: ctx.secure,
        maxAge: SESSION_DAYS * 86400_000,
        overwrite: true,
    });
    return csrf;
};

export const destroySession = (ctx: Koa.Context) => {
    const token = ctx.cookies.get(SESSION_COOKIE);
    if (token) run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
    ctx.cookies.set(SESSION_COOKIE, '', { maxAge: 0, overwrite: true });
};

/**
 * Finds who is calling: a session cookie, or an API key in the Authorization header
 */
export const resolveAuth = (ctx: Koa.Context): AuthState | null => {
    const header = ctx.get('authorization');
    if (header.startsWith('Bearer gmh_')) {
        const m = header.slice(7).match(/^gmh_([A-Za-z0-9]{16})_([A-Za-z0-9_-]{20,})$/);
        if (!m) return null;
        const key = one<any>('SELECT * FROM api_keys WHERE identifier = ?', m[1]);
        if (!key) return null;
        const given = Buffer.from(sha256(m[2]));
        const stored = Buffer.from(key.token_hash);
        if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) return null;
        const user = one<UserRow>('SELECT * FROM users WHERE id = ?', key.user_id);
        if (!user) return null;
        if (key.type === 'application' && !user.is_admin) return null;
        run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', Date.now(), key.id);
        return { user, via: 'apikey', keyType: key.type };
    }
    const token = ctx.cookies.get(SESSION_COOKIE);
    if (!token) return null;
    const sess = one<any>('SELECT * FROM sessions WHERE token_hash = ?', sha256(token));
    if (!sess || sess.expires_at < Date.now()) return null;
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', sess.user_id);
    if (!user) return null;
    return { user, via: 'session', csrf: sess.csrf };
};

/**
 * Middleware: needs a logged-in user (session with CSRF header for writes, or an API key)
 */
export const requireAuth = (opts: { admin?: boolean, application?: boolean } = {}) => async (ctx: Koa.Context, next: Koa.Next) => {
    const auth = resolveAuth(ctx);
    if (!auth) {
        ctx.status = 401;
        ctx.body = { error: 'Not logged in.' };
        return;
    }
    if (auth.via === 'session' && ctx.method !== 'GET' && ctx.method !== 'HEAD') {
        if (ctx.get('x-csrf-token') !== auth.csrf) {
            ctx.status = 403;
            ctx.body = { error: 'Your session is out of date, please reload the page.' };
            return;
        }
    }
    if (opts.application && !(auth.via === 'apikey' && auth.keyType === 'application')) {
        ctx.status = 403;
        ctx.body = { error: 'This needs an application API key.' };
        return;
    }
    if (opts.admin && !auth.user.is_admin) {
        ctx.status = 403;
        ctx.body = { error: 'Only host admins can do that.' };
        return;
    }
    //client keys can't reach the admin API, application keys can't use the client API as someone else
    if (opts.admin && auth.via === 'apikey' && auth.keyType !== 'application') {
        ctx.status = 403;
        ctx.body = { error: 'This needs an application API key.' };
        return;
    }
    ctx.state.auth = auth;
    await next();
};

export const createApiKey = (userId: number, type: 'application' | 'client', description: string) => {
    const identifier = crypto.randomBytes(12).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 16).padEnd(16, 'x');
    const secret = randomToken(32);
    run('INSERT INTO api_keys (user_id, identifier, token_hash, type, description, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId, identifier, sha256(secret), type, description.slice(0, 120), Date.now());
    return `gmh_${identifier}_${secret}`;
};

//Login rate limit: per IP, 10 failures per 10 minutes
const failures = new Map<string, number[]>();
export const loginAllowed = (ip: string) => {
    const now = Date.now();
    const list = (failures.get(ip) ?? []).filter((t) => now - t < 600_000);
    failures.set(ip, list);
    return list.length < 10;
};
export const loginFailed = (ip: string) => {
    const list = failures.get(ip) ?? [];
    list.push(Date.now());
    failures.set(ip, list);
};
