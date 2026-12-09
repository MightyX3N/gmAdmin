const modulename = 'WebServer:DiscordLogin';
import { randomUUID } from 'node:crypto';
import got from '@lib/got';
import consoleFactory from '@lib/console';
import type { InitializedCtx } from '@modules/WebServer/ctxTypes';
import { AuthedAdmin, normalAuthLogic, type CfxreSessAuthType } from '@modules/WebServer/authLogic';
import { getSetting } from '@modules/Hosting/db';
const console = consoleFactory(modulename);

/** The Discord application the host made (Host area > Settings > Login) */
export const discordApp = () => {
    try {
        const clientId = getSetting('discord_client_id').trim();
        const clientSecret = getSetting('discord_client_secret').trim();
        return clientId && clientSecret ? { clientId, clientSecret } : null;
    } catch {
        return null;
    }
};
/** Logging in with Discord: the host turned it on, and set the Discord application */
export const discordLoginEnabled = () => {
    try {
        return getSetting('login_discord') === '1' && !!discordApp();
    } catch {
        return false;
    }
};

type DiscordState = { state: string, redirectUri: string, linkFor?: string };
const STATE_KEY = 'tmpDiscordState';

/**
 * GET /auth/discord/redirect?origin=&link=1: Discord's page to approve gmAdmin.
 * link=1: links Discord to the account that is logged in (instead of logging in).
 */
export const discordRedirect = async (ctx: InitializedCtx) => {
    const app = discordApp();
    if (!app) return ctx.send({ error: 'Discord isn\'t set up on this gmAdmin.' });
    const origin = String(ctx.query.origin ?? '');
    if (!/^https?:\/\/[^/]+$/.test(origin)) return ctx.send({ error: 'Invalid origin.' });
    const linking = ctx.query.link === '1';
    const auth = normalAuthLogic(ctx.sessTools);
    if (linking && !auth.success) return ctx.send({ error: 'Log in first.' });
    if (!linking && !discordLoginEnabled()) return ctx.send({ error: 'Logging in with Discord is turned off on this gmAdmin.' });

    const data: DiscordState = { state: randomUUID(), redirectUri: `${origin}/login/discord`, linkFor: linking && auth.success ? auth.admin.name : undefined };
    //kept next to the login (when linking) in this browser's session
    ctx.sessTools.set({ ...(ctx.sessTools.get() as any ?? {}), [STATE_KEY]: data });
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', app.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', data.redirectUri);
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', data.state);
    url.searchParams.set('prompt', 'none');
    return ctx.send({ authUrl: url.toString() });
};

/**
 * POST /auth/discord/callback {redirectUri}: the page Discord sent the browser back to.
 * Logs in the account with that Discord, or links it to the account that asked.
 */
export const discordCallback = async (ctx: InitializedCtx) => {
    const fail = (errorTitle: string, errorMessage: string) => ctx.send({ errorTitle, errorMessage });
    const app = discordApp();
    if (!app) return fail('Discord login', 'Discord isn\'t set up on this gmAdmin.');
    const sess = ctx.sessTools.get() as any;
    const saved = sess?.[STATE_KEY] as DiscordState | undefined;
    if (!saved) return fail('Discord login', 'This login link expired. Try again.');
    let back: URL;
    try { back = new URL(String((ctx.request.body as any)?.redirectUri ?? '')); } catch { return fail('Discord login', 'Invalid request.'); }
    const { [STATE_KEY]: _done, ...rest } = sess;
    ctx.sessTools.set(rest);
    if (back.searchParams.get('error')) return fail('Discord login', back.searchParams.get('error_description') || 'Discord didn\'t approve it.');
    if (back.searchParams.get('state') !== saved.state) return fail('Discord login', 'This login link doesn\'t match. Try again.');
    const code = back.searchParams.get('code');
    if (!code) return fail('Discord login', 'Discord sent no code.');

    //the code for a token, the token for who it is
    let user: { id: string, username: string, global_name?: string };
    try {
        const token = await got.post('https://discord.com/api/oauth2/token', {
            form: { client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'authorization_code', code, redirect_uri: saved.redirectUri },
            timeout: { request: 15_000 },
        }).json<{ access_token: string }>();
        user = await got('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${token.access_token}` },
            timeout: { request: 15_000 },
        }).json<any>();
        if (!/^\d{5,25}$/.test(String(user?.id))) throw new Error('Discord gave no user.');
    } catch (error) {
        const status = (error as any)?.response?.statusCode;
        console.warn(`Discord login failed: ${(error as Error).message}`);
        return fail('Discord login', status === 401 || status === 400 ? 'Discord refused the application\'s ID or secret, or the code expired.' : `Couldn't reach Discord: ${(error as Error).message}`);
    }
    const identifier = `discord:${user.id}`;
    const shownName = user.global_name || user.username;

    //linking to the account that asked
    if (saved.linkFor) {
        const auth = normalAuthLogic(ctx.sessTools);
        if (!auth.success || auth.admin.name !== saved.linkFor) return fail('Link Discord', 'Log in again, then link Discord.');
        const other = txCore.adminStore.getAdminByIdentifiers([identifier]);
        if (other && other.name.toLowerCase() !== saved.linkFor.toLowerCase()) return fail('Link Discord', `That Discord (${shownName}) is linked to another account.`);
        await txCore.adminStore.editAdmin(saved.linkFor, null, undefined, { id: user.id, identifier }, undefined, undefined);
        auth.admin.logAction(`linked Discord ${shownName} (${user.id})`);
        return ctx.send({ linked: true, discord: shownName });
    }

    //logging in
    if (!discordLoginEnabled()) return fail('Discord login', 'Logging in with Discord is turned off on this gmAdmin.');
    const vaultAdmin = txCore.adminStore.getAdminByIdentifiers([identifier]);
    if (!vaultAdmin) {
        ctx.sessTools.destroy();
        return fail('No account', `No account here has the Discord ${shownName} linked. Log in another way, then link Discord in Your account.`);
    }
    const sessData = {
        type: 'cfxre',
        username: vaultAdmin.name,
        csrfToken: txCore.adminStore.genCsrfToken(),
        expiresAt: Date.now() + 86_400_000,
        identifier,
    } satisfies CfxreSessAuthType;
    ctx.sessTools.set({ auth: sessData });
    const authedAdmin = new AuthedAdmin(vaultAdmin, sessData.csrfToken);
    authedAdmin.logAction(`logged in from ${ctx.ip} via Discord`);
    return ctx.send(authedAdmin.getAuthData());
};
