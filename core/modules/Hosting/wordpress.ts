/**
 * WordPress as gmAdmin sets it up (the WordPress recipe's own steps):
 * - gmadmin-signin: "Sign in with gmAdmin" with the OpenID Connect Generic Client plugin (wordpress.org, GPL-2.0+),
 *   installed from wordpress.org, and gmAdmin's own small plugin, which gives it gmAdmin's settings
 * - gmadmin-roles: gmAdmin's roles in step (Host area → Roles: a role's WordPress roles)
 * - gmadmin-accounts: accounts made on the website the normal way get a gmAdmin account (User role)
 * gmAdmin's plugin keeps its settings in a WordPress option (never on a public file). Each site gets its own
 * secret, which signs what gmAdmin and the site send each other; gmAdmin keeps it in its settings.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Koa from 'koa';
import consoleFactory from '@lib/console';
import { txEnv } from '@core/globalData';
import { one, run } from './db';
import { hostingConfig } from './config';
import { oidcClients, saveOidcClient, dropOidcClient, OIDC_PREFIX } from './oidc';
import { dropWpSite, pushAllWp, saveWpSite, wpSites, type WpSite } from './roleSync';
import { logActivity } from './activity';
import type { UserRow } from './servers';
const console = consoleFactory('Hosting:WordPress');

/** What a site's gmAdmin plugin is told (the option gmadmin_settings) */
export type WpPluginSettings = {
    secret: string, site: string, gmadmin: string, issuer: string, issuer_internal: string, client_id: string, client_secret: string,
    managed: string[], signin: boolean, roles: boolean, accounts: boolean,
};

/** The plugin file gmAdmin installs (recipes/files/wordpress/gmadmin.php) */
export const wpPluginSource = () => fs.readFileSync(path.join(txEnv.txaPath, 'recipes', 'files', 'wordpress', 'gmadmin.php'), 'utf8');

/**
 * The settings for one site. home: the site's own address (where people's browsers go); internal: how gmAdmin
 * reaches it; gmadminInternal: how the site reaches gmAdmin (gmadmin.host when they run on the same machine).
 */
export const wpSiteSettings = async (o: {
    appId: string, name: string, home: string, internal: string, gmadminInternal: string, steps: { signin: boolean, roles: boolean, accounts: boolean },
}) => {
    const { managedWpRoles } = await import('./roleSync');
    const old = wpSites().find((s) => s.appId === o.appId);
    const secret = old?.secret ?? crypto.randomBytes(32).toString('base64url');
    const issuer = `${hostingConfig.publicUrl()}${OIDC_PREFIX}`;
    let client = oidcClients().find((c) => c.appId === o.appId);
    if (o.steps.signin) {
        const home = o.home.replace(/\/$/, '');
        //the plugin's callback is admin-ajax.php?action=openid-connect-authorize
        client = saveOidcClient({
            appId: o.appId, name: o.name,
            redirect_uris: [`${home}/wp-admin/admin-ajax.php?action=openid-connect-authorize`],
            post_logout_redirect_uris: [`${home}/`],
        });
    } else if (client) {
        dropOidcClient(o.appId);
        client = undefined;
    }
    const site: WpSite = { appId: o.appId, url: o.internal, secret };
    if (o.steps.roles || o.steps.accounts) saveWpSite(site);
    else dropWpSite(o.appId);
    const settings: WpPluginSettings = {
        secret, site: o.appId, gmadmin: o.gmadminInternal, issuer, issuer_internal: `${o.gmadminInternal}${OIDC_PREFIX}`,
        client_id: client?.client_id ?? '', client_secret: client?.client_secret ?? '',
        managed: managedWpRoles(), signin: o.steps.signin, roles: o.steps.roles, accounts: o.steps.accounts,
    };
    return { settings, site };
};

/** After the plugin is set up: everyone's roles on the site */
export const wpConnected = async (site: WpSite, roles: boolean) => {
    if (roles) await pushAllWp(site).catch((error) => console.warn(`Roles on ${site.url}: ${(error as Error).message}`));
};

/** The app is removed: the site signs in with gmAdmin no longer */
export const forgetWpSite = (appId: string) => {
    if (oidcClients().some((c) => c.appId === appId)) dropOidcClient(appId);
    if (wpSites().some((s) => s.appId === appId)) dropWpSite(appId);
};

//MARK: From the site
const readRaw = (ctx: Koa.Context, max = 64 * 1024) => new Promise<string>((resolve, reject) => {
    let size = 0;
    const parts: Buffer[] = [];
    ctx.req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > max) reject(new Error('too big'));
        else parts.push(c);
    });
    ctx.req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    ctx.req.on('error', reject);
});

/**
 * POST /oidc-sites/account (from a WordPress site with "Accounts made in WordPress come to gmAdmin" on):
 * someone signed up on the website; they get a gmAdmin account (with the roles new accounts get).
 * Signed with the site's secret (X-GmAdmin-Site, X-GmAdmin-Signature).
 */
export const wpSitesMw: Koa.Middleware = async (ctx, next) => {
    if (ctx.path !== '/oidc-sites/account') return next();
    ctx.type = 'json';
    if (ctx.method !== 'POST') {
        ctx.status = 405;
        ctx.body = { error: 'POST only.' };
        return;
    }
    let raw = '';
    try {
        raw = await readRaw(ctx);
    } catch {
        ctx.status = 413;
        ctx.body = { error: 'Too big.' };
        return;
    }
    const site = wpSites().find((s) => s.appId === String(ctx.get('x-gmadmin-site') ?? ''));
    const want = site ? 'sha256=' + crypto.createHmac('sha256', site.secret).update(raw).digest('hex') : '';
    const got = String(ctx.get('x-gmadmin-signature') ?? '');
    if (!site || want.length !== got.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) {
        ctx.status = 401;
        ctx.body = { error: 'Not signed by a site gmAdmin set up.' };
        return;
    }
    let b: any;
    try { b = JSON.parse(raw); } catch { b = null; }
    const username = String(b?.username ?? '').trim();
    const email = String(b?.email ?? '').trim();
    const app = one<{ id: number, name: string, owner_id: number, host_owned: number }>('SELECT id, name, owner_id, host_owned FROM apps WHERE uuid = ?', site.appId);
    if (!app?.host_owned || !username || !email) {
        ctx.status = 400;
        ctx.body = { error: 'Not a site that may make accounts, or no name and email.' };
        return;
    }
    //an account with that email already: the same person (one without an email has a made-up one on sites)
    const fake = /^(.+)@users\.gmadmin\.invalid$/i.exec(email);
    const had = fake ? one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', fake[1]) : one<UserRow>('SELECT * FROM users WHERE email = ? COLLATE NOCASE', email);
    if (fake && !had) {
        ctx.status = 400;
        ctx.body = { error: 'No such gmAdmin account.' };
        return;
    }
    if (had) {
        ctx.body = { uuid: had.uuid, made: false };
        return;
    }
    const { createUser } = await import('./users');
    let name = username.replace(/[^\w.-]/g, '').slice(0, 32) || 'user';
    for (let i = 2; one('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE', name); i++) name = `${username.replace(/[^\w.-]/g, '').slice(0, 28) || 'user'}${i}`;
    try {
        const u = await createUser({ username: name, email } as any);
        run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', `wp_linked_${site.appId}_${u.uuid}`, String(Date.now()));
        logActivity({ userId: u.id, event: 'account.created', details: `Made from a sign-up on ${app.name} (WordPress).` });
        ctx.body = { uuid: u.uuid, made: true };
    } catch (error) {
        ctx.status = 400;
        ctx.body = { error: (error as Error).message };
    }
};
