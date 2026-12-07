import Router from '@koa/router';
import { getSetting, one, setSetting } from '../db';
import { checkPassword, createSession, destroySession, loginAllowed, loginFailed, resolveAuth } from '../auth';
import { UserError, type UserRow } from '../servers';
import { createUser, userPublic } from '../users';
import { handle } from './client';
import { hubBuild } from '../config';
import { logActivity } from '../activity';
import { getLocalNodeRow, localNodeAvailable } from '../localNode';

export const authRouter = () => {
    const r = new Router({ prefix: '/api/auth' });

    r.get('/state', handle((ctx) => {
        const auth = resolveAuth(ctx);
        return {
            hubName: getSetting('hub_name', 'gmAdmin Hub'),
            needsSetup: !one('SELECT id FROM users LIMIT 1'),
            allowSignup: getSetting('allow_signup', '0') === '1',
            user: auth?.via === 'session' ? userPublic(auth.user) : null,
            csrf: auth?.via === 'session' ? auth.csrf : null,
            //only host admins see which build runs
            build: auth?.via === 'session' && auth.user.is_admin ? hubBuild : null,
        };
    }));

    //First run: create the host admin
    r.post('/setup', handle(async (ctx) => {
        if (one('SELECT id FROM users LIMIT 1')) throw new UserError('The hub is already set up.');
        const b = (ctx.request.body ?? {}) as any;
        const user = await createUser({ username: b.username, email: b.email, password: b.password, isAdmin: true });
        //the address the admin used is the best guess for the public address (changeable in Settings)
        if (!getSetting('public_url') && !process.env.HUB_PUBLIC_URL) setSetting('public_url', ctx.origin);
        const csrf = createSession(ctx, user.id);
        logActivity({ userId: user.id, event: 'auth:setup', ip: ctx.ip });
        //with Wings next to the hub, the next step is offering this machine as a node
        return { user: userPublic(user), csrf, offerLocalNode: localNodeAvailable() && !getLocalNodeRow() };
    }));

    r.post('/login', handle(async (ctx) => {
        if (!loginAllowed(ctx.ip)) throw new UserError('Too many failed logins. Wait a few minutes and try again.');
        const b = (ctx.request.body ?? {}) as any;
        const name = String(b.username ?? '').trim();
        const user = one<UserRow>('SELECT * FROM users WHERE username = ? OR email = ?', name, name);
        if (!user || !(await checkPassword(String(b.password ?? ''), user.password_hash))) {
            loginFailed(ctx.ip);
            throw new UserError('Wrong username or password.');
        }
        const csrf = createSession(ctx, user.id);
        logActivity({ userId: user.id, event: 'auth:login', ip: ctx.ip });
        return { user: userPublic(user), csrf };
    }));

    r.post('/signup', handle(async (ctx) => {
        if (getSetting('allow_signup', '0') !== '1') throw new UserError('Sign-ups are closed on this hub.');
        if (!loginAllowed(ctx.ip)) throw new UserError('Too many attempts. Wait a few minutes and try again.');
        const b = (ctx.request.body ?? {}) as any;
        const limits = JSON.parse(getSetting('default_limits', '{}'));
        const user = await createUser({ username: b.username, email: b.email, password: b.password, limits });
        loginFailed(ctx.ip); //counts towards the rate limit, against mass sign-ups
        const csrf = createSession(ctx, user.id);
        return { user: userPublic(user), csrf };
    }));

    r.post('/logout', handle((ctx) => {
        destroySession(ctx);
        return { success: true };
    }));
    return r;
};
