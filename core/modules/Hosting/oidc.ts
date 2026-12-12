/**
 * "Sign in with gmAdmin": gmAdmin as an OpenID Connect provider (the proven oidc-provider library, MIT), so other
 * sites the host runs (WordPress and others) sign people in with their gmAdmin account. The first time someone
 * uses it on a site, they see "Sign in to <site>" and continue; after that it goes through by itself.
 * Sites (clients) are added by gmAdmin when it sets a site up; their secrets and gmAdmin's signing key stay here.
 * Claims: name, email, roles (gmAdmin role names) and wp_roles (the WordPress roles those roles give).
 */
import crypto from 'node:crypto';
import type Koa from 'koa';
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting } from './db';
import { hostingConfig } from './config';
import type { UserRow } from './servers';
const console = consoleFactory('Hosting:OIDC');

export const OIDC_PREFIX = '/oidc';
export type OidcClient = { client_id: string, client_secret: string, redirect_uris: string[], post_logout_redirect_uris?: string[], name: string, appId?: string };

//MARK: Sites that sign in with gmAdmin
export const oidcClients = (): OidcClient[] => { try { return JSON.parse(getSetting('oidc_clients', '[]')); } catch { return []; } };
/** Adds (or changes) a site; gives back its client id and secret */
export const saveOidcClient = (c: Omit<OidcClient, 'client_id' | 'client_secret'> & { client_id?: string }) => {
    const list = oidcClients();
    const old = list.find((x) => (c.client_id && x.client_id === c.client_id) || (c.appId && x.appId === c.appId));
    const client: OidcClient = {
        client_id: old?.client_id ?? c.client_id ?? `gm-${crypto.randomBytes(8).toString('hex')}`,
        client_secret: old?.client_secret ?? crypto.randomBytes(24).toString('base64url'),
        redirect_uris: c.redirect_uris, post_logout_redirect_uris: c.post_logout_redirect_uris ?? [], name: c.name, appId: c.appId,
    };
    setSetting('oidc_clients', JSON.stringify([...list.filter((x) => x !== old), client]));
    provider = null;
    return client;
};
export const dropOidcClient = (appId: string) => {
    setSetting('oidc_clients', JSON.stringify(oidcClients().filter((c) => c.appId !== appId)));
    provider = null;
};

//MARK: Storage (oidc-provider's adapter on gmAdmin's database)
const ensureTable = () => run(`CREATE TABLE IF NOT EXISTS oidc_store (
    id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, grant_id TEXT, uid TEXT, user_code TEXT, expires_at INTEGER,
    PRIMARY KEY (kind, id))`);
class DbAdapter {
    constructor(private kind: string) { }
    async upsert(id: string, payload: any, expiresIn: number) {
        run('INSERT OR REPLACE INTO oidc_store (id, kind, payload, grant_id, uid, user_code, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            id, this.kind, JSON.stringify(payload), payload.grantId ?? null, payload.uid ?? null, payload.userCode ?? null, expiresIn ? Date.now() + expiresIn * 1000 : null);
    }
    private get(where: string, v: string) {
        const r = one<{ payload: string, expires_at: number | null }>(`SELECT payload, expires_at FROM oidc_store WHERE kind = ? AND ${where} = ?`, this.kind, v);
        if (!r || (r.expires_at && r.expires_at < Date.now())) return undefined;
        return JSON.parse(r.payload);
    }
    async find(id: string) { return this.get('id', id); }
    async findByUid(uid: string) { return this.get('uid', uid); }
    async findByUserCode(code: string) { return this.get('user_code', code); }
    async consume(id: string) {
        const p = this.get('id', id);
        if (p) run('UPDATE oidc_store SET payload = ? WHERE kind = ? AND id = ?', JSON.stringify({ ...p, consumed: Math.floor(Date.now() / 1000) }), this.kind, id);
    }
    async destroy(id: string) { run('DELETE FROM oidc_store WHERE kind = ? AND id = ?', this.kind, id); }
    async revokeByGrantId(grantId: string) { run('DELETE FROM oidc_store WHERE grant_id = ?', grantId); }
}

//MARK: Keys (made once, kept here, never sent anywhere but as public keys)
const signingKeys = async () => {
    const saved = getSetting('oidc_jwks');
    if (saved) return JSON.parse(saved);
    const { generateKeyPair, exportJWK } = await import('jose');
    const { privateKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), use: 'sig', alg: 'RS256', kid: crypto.randomBytes(8).toString('hex') };
    const jwks = { keys: [jwk] };
    setSetting('oidc_jwks', JSON.stringify(jwks));
    return jwks;
};
const cookieKeys = () => {
    let k = getSetting('oidc_cookie_keys');
    if (!k) {
        k = JSON.stringify([crypto.randomBytes(32).toString('base64url')]);
        setSetting('oidc_cookie_keys', k);
    }
    return JSON.parse(k) as string[];
};

//MARK: Who signs in
const userByUuid = (uuid: string) => one<UserRow>('SELECT * FROM users WHERE uuid = ?', uuid);
/** The email other sites get: the account's own, or a made-up one that can't receive mail (an account without one) */
export const siteEmailOf = (u: UserRow) => {
    const realEmail = u.email && !u.email.endsWith('.gmadmin') ? u.email : null;
    return { email: realEmail ?? `${u.username.toLowerCase()}@users.gmadmin.invalid`, real: !!realEmail };
};
const claimsOf = async (u: UserRow) => {
    const { wpRolesOf } = await import('./roleSync');
    const roles = all<{ name: string }>('SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ? ORDER BY r.sort', u.id).map((r) => r.name);
    const mail = siteEmailOf(u);
    return {
        sub: u.uuid, name: u.username, preferred_username: u.username, nickname: u.username,
        //for payments that find the account by its code (Ko-fi)
        account_code: (await import('./accounts')).accountCode(u as any),
        email: mail.email, email_verified: mail.real && !!(u as any).email_checked,
        roles, wp_roles: wpRolesOf(u.id),
    };
};

let provider: any = null;
let providerFor = '';
/** The provider for the current public address and sites (made again when they change) */
export const oidcProvider = async () => {
    const issuer = `${hostingConfig.peopleUrl()}${OIDC_PREFIX}`;
    const clients = oidcClients();
    const key = issuer + JSON.stringify(clients);
    if (provider && providerFor === key) return provider;
    ensureTable();
    const { default: Provider } = await import('oidc-provider');
    const p = new Provider(issuer, {
        adapter: DbAdapter as any,
        clients: clients.map(({ name: _n, appId: _a, ...c }) => ({ ...c, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_basic' })),
        jwks: await signingKeys(),
        cookies: { keys: cookieKeys() },
        claims: { openid: ['sub'], profile: ['name', 'preferred_username', 'nickname', 'account_code'], email: ['email', 'email_verified'], roles: ['roles', 'wp_roles'] },
        scopes: ['openid', 'offline_access', 'profile', 'email', 'roles'],
        features: { devInteractions: { enabled: false }, rpInitiatedLogout: { enabled: true } },
        pkce: { required: () => false },
        conformIdTokenClaims: false,
        findAccount: async (_ctx: any, id: string) => {
            const u = userByUuid(id);
            if (!u) return undefined;
            return { accountId: id, claims: async () => claimsOf(userByUuid(id) ?? u) };
        },
        interactions: { url: (_ctx: any, interaction: any) => `${OIDC_PREFIX}/interaction/${interaction.uid}` },
        ttl: { AccessToken: 3600, AuthorizationCode: 120, IdToken: 3600, RefreshToken: 14 * 86400, Interaction: 3600, Session: 14 * 86400, Grant: 365 * 86400 },
        renderError: async (ctx: any, out: any) => {
            ctx.type = 'html';
            ctx.body = page('Signing in didn\'t work', `<p>${esc(out.error_description ?? out.error ?? 'Something went wrong.')}</p>`);
        },
    } as any);
    p.proxy = true;
    p.on('server_error', (_ctx: any, err: Error) => console.warn(`OIDC: ${err.message}`));
    provider = p;
    providerFor = key;
    return p;
};

const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]!));
/** A small page in gmAdmin's look (the sign-in screen) */
const page = (title: string, inner: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{margin:0;background:#18181b;color:#fafafa;font-family:Inter,system-ui,sans-serif}.wrap{display:flex;justify-content:center;padding:48px 16px}
.card{background:#27272a;border:1px solid #3f3f46;border-radius:12px;padding:24px;width:min(420px,100%);display:flex;flex-direction:column;gap:14px;box-sizing:border-box}
.logo{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px}.logo span{background:#2563eb;color:#fff;border-radius:7px;padding:3px 7px;font-size:15px}
h1{margin:0;font-size:20px}p{margin:0;font-size:14px;color:#a1a1aa}.who{background:#1f1f23;border:1px solid #3f3f46;border-radius:12px;padding:12px;display:flex;gap:10px;align-items:center}
.av{width:36px;height:36px;border-radius:8px;background:#db2777;display:inline-flex;align-items:center;justify-content:center;font-weight:700}
.row{display:flex;gap:8px;justify-content:flex-end}button,a.btn{display:inline-flex;align-items:center;min-height:40px;padding:0 14px;border-radius:8px;font-size:14px;font-weight:600;border:1px solid #52525b;background:#27272a;color:#fafafa;cursor:pointer;text-decoration:none;font-family:inherit}
.p{background:#2563eb;border-color:#2563eb;color:#fff}.xs{font-size:12px}</style></head><body><div class="wrap"><div class="card"><div class="logo"><span>gm</span>Admin</div>${inner}</div></div></body></html>`;

/** gmAdmin's login of a request (its panel session), as a hosting account */
const loggedIn = async (ctx: any): Promise<UserRow | null> => {
    const { checkRequestAuth } = await import('@modules/WebServer/authLogic');
    const auth = checkRequestAuth({}, ctx.ip, false, ctx.sessTools);
    if (!auth.success) return null;
    const { hostingUserFor } = await import('./accounts');
    const isFull = !!(auth.admin as any).isFullAdmin;
    return hostingUserFor(auth.admin.name, isFull);
};

/**
 * Early (before the body is parsed): the provider's own endpoints under /oidc. The sign-in screen
 * (/oidc/interaction/…) comes later, with gmAdmin's session.
 */
export const oidcEarlyMw: Koa.Middleware = async (ctx, next) => {
    if (!ctx.path.startsWith(`${OIDC_PREFIX}/`) && ctx.path !== '/.well-known/openid-configuration') return next();
    if (ctx.path.startsWith(`${OIDC_PREFIX}/interaction/`)) return next();
    const p = await oidcProvider();
    if (ctx.path === '/.well-known/openid-configuration') {
        ctx.redirect(`${OIDC_PREFIX}/.well-known/openid-configuration`);
        return;
    }
    //the provider's paths are under its issuer (/oidc)
    const orig = ctx.req.url;
    ctx.req.url = ctx.req.url!.slice(OIDC_PREFIX.length) || '/';
    //its own addresses are made from the part that was cut off (the mount path)
    (ctx.req as any).originalUrl = orig;
    try {
        ctx.respond = false;
        await p.callback()(ctx.req, ctx.res);
    } finally {
        ctx.req.url = orig;
    }
};

/** The sign-in screen: needs gmAdmin's session (after the body parser and sessions) */
export const oidcInteractionMw: Koa.Middleware = async (ctx, next) => {
    const m = ctx.path.match(/^\/oidc\/interaction\/([\w-]+)(\/(continue|cancel))?$/);
    if (!m) return next();
    const p = await oidcProvider();
    const orig = ctx.req.url;
    let details: any;
    try {
        details = await p.interactionDetails(ctx.req, ctx.res);
    } catch {
        ctx.type = 'html';
        ctx.body = page('Signing in', '<h1>That sign-in is over</h1><p>Go back to the site and sign in again.</p>');
        return;
    }
    const client = await p.Client.find(details.params.client_id);
    const site = oidcClients().find((c) => c.client_id === details.params.client_id);
    const siteName = site?.name ?? client?.clientId ?? 'the site';
    const host = (() => { try { return new URL(details.params.redirect_uri).host; } catch { return siteName; } })();
    const user = await loggedIn(ctx);
    if (!user) {
        //gmAdmin's login first, then back here
        ctx.redirect(`/login?r=${encodeURIComponent(ctx.path)}`);
        return;
    }
    //an app with players on: someone banned, or not on its allow list, can't sign in to it
    const appRow = site?.appId ? one<any>('SELECT * FROM apps WHERE uuid = ?', site.appId) : undefined;
    if (appRow) {
        const { playerCheck, sawPlayer, addAppHistory } = await import('./appExtras');
        const c = playerCheck(appRow, user);
        if (!c.ok) {
            addAppHistory(appRow, user.username, 'players', `Couldn't sign in (${c.why})`);
            if (m[3] === 'cancel' || ctx.method === 'POST') {
                ctx.respond = false;
                await p.interactionFinished(ctx.req, ctx.res, { error: 'access_denied', error_description: `You can't use ${siteName}: ${c.why}.` }, { mergeWithLastSubmission: false });
                return;
            }
            ctx.type = 'html';
            ctx.body = page(`Can't sign in to ${siteName}`, `<h1>You can't sign in to ${esc(siteName)}</h1><p>${esc(user.username)}: ${esc(c.why)}. Ask its owner.</p>
<form method="post" action="${OIDC_PREFIX}/interaction/${esc(m[1])}/cancel" class="row" style="margin:0"><button type="submit">Back to ${esc(host)}</button></form>`);
            return;
        }
        if (c.why !== 'players are off for this app') sawPlayer(appRow, user, c.why);
    }
    const finish = async () => {
        const grant = details.grantId ? await p.Grant.find(details.grantId) : new p.Grant({ accountId: user.uuid, clientId: details.params.client_id });
        grant.addOIDCScope('openid offline_access profile email roles');
        grant.addOIDCClaims(['name', 'preferred_username', 'nickname', 'email', 'email_verified', 'roles', 'wp_roles']);
        const grantId = await grant.save();
        const result = { login: { accountId: user.uuid, remember: true }, consent: { grantId } };
        ctx.respond = false;
        await p.interactionFinished(ctx.req, ctx.res, result, { mergeWithLastSubmission: false });
    };
    if (m[3] === 'cancel' && ctx.method === 'POST') {
        ctx.respond = false;
        await p.interactionFinished(ctx.req, ctx.res, { error: 'access_denied', error_description: 'Cancelled.' }, { mergeWithLastSubmission: false });
        return;
    }
    //asked only the first time on a site: after that it goes through
    const seen = one('SELECT 1 FROM settings WHERE key = ?', `oidc_seen_${details.params.client_id}_${user.uuid}`);
    if ((m[3] === 'continue' && ctx.method === 'POST') || seen) {
        run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', `oidc_seen_${details.params.client_id}_${user.uuid}`, String(Date.now()));
        if (site?.appId) run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', `wp_linked_${site.appId}_${user.uuid}`, String(Date.now()));
        return finish();
    }
    void orig;
    const roles = all<{ name: string }>('SELECT r.name FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ? ORDER BY r.sort', user.id).map((r) => r.name);
    ctx.type = 'html';
    ctx.body = page(`Sign in to ${siteName}`, `<h1>Sign in to ${esc(siteName)}</h1>
<p>${esc(host)} wants to sign you in with your gmAdmin account. It gets your name, email and roles.</p>
<div class="who"><span class="av">${esc(user.username.slice(0, 2).toUpperCase())}</span><div><b style="font-size:14px">${esc(user.username)}</b><div class="xs" style="color:#a1a1aa">${esc(roles.join(' · '))}</div></div></div>
<form method="post" action="${OIDC_PREFIX}/interaction/${esc(m[1])}/continue" class="row" style="margin:0">
<button type="submit" formaction="${OIDC_PREFIX}/interaction/${esc(m[1])}/cancel">Cancel</button><button type="submit" class="p">Continue</button></form>
<p class="xs">Asked only the first time. Not signed in to gmAdmin: the normal login comes first.</p>`);
};
