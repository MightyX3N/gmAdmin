const modulename = 'WebServer:AuthSignup';
import { AuthedAdmin, PassSessAuthType } from '@modules/WebServer/authLogic';
import { InitializedCtx } from '@modules/WebServer/ctxTypes';
import consoleFactory from '@lib/console';
import consts from '@shared/consts';
import { hostingUserFor, signupAllowed } from '@modules/Hosting/accounts';
import { steamLoginEnabled } from './loginMethods';
const console = consoleFactory(modulename);

/**
 * GET /auth/signup: if people can make their own account here (hosting with sign up on)
 */
export const signupInfo = async (ctx: InitializedCtx) => {
    //Steam: signing up with Steam makes the account from it (providerCallback)
    return ctx.send({ allowed: signupAllowed(), steam: steamLoginEnabled() });
};

/**
 * POST /auth/signup: a new account with no servers yet, that can make servers in the host's default pool
 */
export const signupSave = async (ctx: InitializedCtx) => {
    if (!signupAllowed()) return ctx.send({ error: 'Signing up is not open here.' });
    const body = (ctx.request.body ?? {}) as any;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!consts.regexValidFivemUsername.test(username)) {
        return ctx.send({ error: 'The username needs 3 to 20 letters, numbers and the characters _ . - (starting and ending with a letter or number).' });
    }
    if (password.length < consts.adminPasswordMinLength || password.length > consts.adminPasswordMaxLength) {
        return ctx.send({ error: `The password needs ${consts.adminPasswordMinLength} to ${consts.adminPasswordMaxLength} characters.` });
    }
    if (txCore.adminStore.getAdminByName(username)) return ctx.send({ error: 'That username is taken.' });
    try {
        //no permissions on any server yet: their own servers give them those
        await txCore.adminStore.addAdmin(username, false, false, password, [], {});
        //they chose the password themselves, so it isn't a temporary one
        await txCore.adminStore.editAdmin(username, password);
        hostingUserFor(username, false);
        const vaultAdmin = txCore.adminStore.getAdminByName(username);
        const sessData = {
            type: 'password',
            username: vaultAdmin.name,
            password_hash: vaultAdmin.password_hash,
            expiresAt: false,
            csrfToken: txCore.adminStore.genCsrfToken(),
        } satisfies PassSessAuthType;
        ctx.sessTools.set({ auth: sessData });
        const authedAdmin = new AuthedAdmin(vaultAdmin, sessData.csrfToken);
        authedAdmin.logAction(`signed up from ${ctx.ip}`);
        return ctx.send(authedAdmin.getAuthData());
    } catch (error) {
        console.warn(`Sign up failed for ${username}: ${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
};
