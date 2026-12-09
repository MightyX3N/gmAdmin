const modulename = 'WebServer:AuthSetup';
import { AuthedAdmin, PassSessAuthType } from '@modules/WebServer/authLogic';
import { InitializedCtx } from '@modules/WebServer/ctxTypes';
import consoleFactory from '@lib/console';
import consts from '@shared/consts';
import { z } from 'zod';
import { steamLoginEnabled } from './loginMethods';
import { discordApp, discordLoginEnabled } from './discord';
const console = consoleFactory(modulename);

/**
 * GET /auth/setup: whether this gmAdmin still needs its owner account, and for how long it can be made
 */
export const setupInfo = async (ctx: InitializedCtx) => {
    const needed = !txCore.adminStore.hasAdmins();
    const msLeft = txCore.adminStore.setupMsLeft();
    //also how people can log in here (the login page shows only those)
    return ctx.send({ needed, open: needed && msLeft > 0, msLeft, steam: !needed && steamLoginEnabled(), discord: !needed && discordLoginEnabled(), discordLink: !!discordApp() });
};

const bodySchema = z.object({
    username: z.string().trim(),
    password: z.string().min(consts.adminPasswordMinLength).max(consts.adminPasswordMaxLength),
});

/**
 * POST /auth/setup: makes the owner account (name and password), only in the first 15 minutes after the first start
 */
export const setupSave = async (ctx: InitializedCtx) => {
    const parsed = bodySchema.safeParse(ctx.request.body);
    if (!parsed.success) {
        return ctx.send({ error: `The password must be ${consts.adminPasswordMinLength} to ${consts.adminPasswordMaxLength} characters.` });
    }
    const { username, password } = parsed.data;
    if (!consts.regexValidFivemUsername.test(username)) {
        return ctx.send({ error: 'Use 3 to 20 letters, numbers, dots, dashes or underscores for the name.' });
    }
    if (txCore.adminStore.hasAdmins()) return ctx.send({ error: 'master_already_set' });
    if (!txCore.adminStore.setupMsLeft()) {
        return ctx.send({ error: 'The 15 minutes to make the owner account are over. Restart gmAdmin to get another 15 minutes.' });
    }

    try {
        const vaultAdmin = txCore.adminStore.createAdminsFile(username, undefined, undefined, password, true) as any;
        const sessData = {
            type: 'password',
            username,
            csrfToken: txCore.adminStore.genCsrfToken(),
            expiresAt: false,
            password_hash: vaultAdmin.password_hash,
        } satisfies PassSessAuthType;
        ctx.sessTools.set({ auth: sessData });
        const authedAdmin = new AuthedAdmin(vaultAdmin, sessData.csrfToken);
        authedAdmin.logAction('made the owner account');
        console.ok(`Owner account ${username} made in the browser.`);
        return ctx.send(authedAdmin.getAuthData());
    } catch (error) {
        ctx.sessTools.destroy();
        return ctx.send({ error: `Could not make the account: ${(error as Error).message}` });
    }
};
