const modulename = 'WebServer:AuthHub';
import { jwtVerify } from 'jose';
import { AuthedAdmin, PassSessAuthType } from '@modules/WebServer/authLogic';
import { InitializedCtx } from '@modules/WebServer/ctxTypes';
import consoleFactory from '@lib/console';
const console = consoleFactory(modulename);

/**
 * Sign-in from the gmAdmin Hub: the hub sends the person here with a short-lived token signed
 * with this server's hub secret (GMADMIN_HUB_SECRET). Only on servers created by a hub.
 */
const usedTokens = new Map<string, number>();
const sanitizeName = (name: string) => {
    let out = name.replace(/[^\w.-]/g, '').replace(/^[.-]+|[.-]+$/g, '').slice(0, 20).replace(/[.-]+$/, '');
    if (out.length < 3) out = (out + 'hub').slice(0, 20);
    return out;
};

export default async function AuthHubLogin(ctx: InitializedCtx) {
    const secret = process.env.GMADMIN_HUB_SECRET;
    if (!secret) {
        ctx.status = 404;
        return ctx.body = 'Not found';
    }
    const fail = (msg: string) => {
        ctx.status = 403;
        ctx.type = 'text/plain';
        ctx.body = `${msg}\nOpen the panel again from the hub.`;
    };
    const token = typeof ctx.query.token === 'string' ? ctx.query.token : '';
    if (!token) return fail('Missing sign-in token.');
    let claims: Record<string, any>;
    try {
        const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
            algorithms: ['HS256'],
            audience: 'gmadmin-panel',
            maxTokenAge: '2m',
        });
        claims = payload;
    } catch (error) {
        console.warn(`Rejected a hub sign-in from ${ctx.ip}: ${(error as Error).message}`);
        return fail('This sign-in link is not valid or has expired.');
    }
    //Each link works once
    const now = Date.now();
    for (const [jti, exp] of usedTokens) if (exp < now) usedTokens.delete(jti);
    if (!claims.jti || usedTokens.has(claims.jti)) return fail('This sign-in link was already used.');
    usedTokens.set(claims.jti, now + 5 * 60_000);
    if (typeof claims.name !== 'string' || !claims.name) return fail('The sign-in link has no name.');

    try {
        const name = sanitizeName(claims.name);
        const vaultAdmin = await txCore.adminStore.ensureHubAdmin(name);
        const sessData = {
            type: 'password',
            username: vaultAdmin.name,
            password_hash: vaultAdmin.password_hash,
            expiresAt: false,
            csrfToken: txCore.adminStore.genCsrfToken(),
        } satisfies PassSessAuthType;
        ctx.sessTools.set({ auth: sessData });
        const authedAdmin = new AuthedAdmin(vaultAdmin, sessData.csrfToken);
        authedAdmin.logAction(`logged in from ${ctx.ip} through the gmAdmin Hub`);
        return ctx.redirect('/');
    } catch (error) {
        console.error(`Hub sign-in failed: ${(error as Error).message}`);
        return fail('Could not sign you in.');
    }
}
