const modulename = 'WebServer:AuthProviderCallback';
import consoleFactory from '@lib/console';
import { InitializedCtx } from '@modules/WebServer/ctxTypes';
import { AuthedAdmin, CfxreSessAuthType } from '@modules/WebServer/authLogic';
import { z } from 'zod';
import { ApiOauthCallbackErrorResp, ApiOauthCallbackResp, ReactAuthDataType } from '@shared/authApiTypes';
import { handleOauthCallback } from './oauthMethods';
import { getIdFromOauthNameid } from '@lib/player/idUtils';
import { setSteamPicture } from '@modules/Hosting/steamPictures';
import { hostingUserFor, signupAllowed } from '@modules/Hosting/accounts';
import consts from '@shared/consts';
import crypto from 'node:crypto';
const console = consoleFactory(modulename);

/** An account name from the Steam name: its letters and numbers, and a number after it when it's taken */
const freeUsernameFrom = (steamName: string | undefined, identifier: string) => {
    let base = String(steamName ?? '').normalize('NFKD').replace(/[^\w.-]+/g, '').replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').slice(0, 16);
    if (base.length < 3) base = `steam${identifier.slice(-6)}`;
    for (let n = 1; n < 1000; n++) {
        const name = n === 1 ? base : `${base.slice(0, 16)}${n}`;
        if (consts.regexValidFivemUsername.test(name) && !txCore.adminStore.getAdminByName(name)) return name;
    }
    return `steam${identifier.slice(-10)}`;
};

//Helper functions
const bodySchema = z.object({
    redirectUri: z.string(),
});
export type ApiOauthCallbackReqSchema = z.infer<typeof bodySchema>;

/**
 * Handles the provider login callbacks
 */
export default async function AuthProviderCallback(ctx: InitializedCtx) {
    const schemaRes = bodySchema.safeParse(ctx.request.body);
    if (!schemaRes.success) {
        return ctx.send<ApiOauthCallbackResp>({
            errorTitle: 'Invalid request body',
            errorMessage: schemaRes.error.message,
        });
    }
    const { redirectUri } = schemaRes.data;

    //Handling the callback
    const callbackResp = await handleOauthCallback(ctx, redirectUri);
    if('errorCode' in callbackResp || 'errorTitle' in callbackResp){
        return ctx.send<ApiOauthCallbackErrorResp>(callbackResp);
    }
    const userInfo = callbackResp;

    //Getting identifier
    const fivemIdentifier = getIdFromOauthNameid(userInfo.nameid);
    if(!fivemIdentifier){
        return ctx.send<ApiOauthCallbackResp>({
            errorTitle: 'Invalid nameid identifier.',
            errorMessage: `Could not extract the user identifier from the URL below. Please report this to the gmAdmin developers.\n${userInfo.nameid.toString()}`,
        });
    }

    //Check & Login user
    try {
        let vaultAdmin = txCore.adminStore.getAdminByIdentifiers([fivemIdentifier]);
        let signedUp = false;
        if (!vaultAdmin) {
            //sign up with Steam: when people can make their own account here, this Steam account gets one
            if (!signupAllowed()) {
                ctx.sessTools.destroy();
                return ctx.send<ApiOauthCallbackResp>({
                    errorCode: 'not_admin',
                    errorContext: {
                        identifier: fivemIdentifier,
                        name: userInfo.name,
                        profile: userInfo.profile
                    }
                });
            }
            const name = freeUsernameFrom(userInfo.name, fivemIdentifier);
            //it logs in with Steam; a password can be set later in Your account
            await txCore.adminStore.addAdmin(name, { id: fivemIdentifier.replace(/^steam:/, ''), identifier: fivemIdentifier }, false, crypto.randomBytes(24).toString('base64url'), [], {});
            hostingUserFor(name, false);
            vaultAdmin = txCore.adminStore.getAdminByName(name);
            signedUp = true;
        }

        //Setting session
        const sessData = {
            type: 'cfxre',
            username: vaultAdmin.name,
            csrfToken: txCore.adminStore.genCsrfToken(),
            expiresAt: Date.now() + 86_400_000, //24h,
            identifier: fivemIdentifier,
        } satisfies CfxreSessAuthType;
        ctx.sessTools.set({ auth: sessData });

        //If the user has a picture, save it to the cache
        if (userInfo.picture) {
            txCore.cacheStore.set(`admin:picture:${vaultAdmin.name}`, userInfo.picture);
            setSteamPicture(vaultAdmin.name, userInfo.picture, userInfo.name);
        }

        const authedAdmin = new AuthedAdmin(vaultAdmin, sessData.csrfToken);
        authedAdmin.logAction(signedUp ? `signed up with Steam from ${ctx.ip}` : `logged in from ${ctx.ip} via Steam`);
        txCore.metrics.txRuntime.loginOrigins.count(ctx.txVars.hostType);
        txCore.metrics.txRuntime.loginMethods.count('citizenfx');
        return ctx.send<ReactAuthDataType>(authedAdmin.getAuthData());
    } catch (error) {
        ctx.sessTools.destroy();
        console.verbose.error(`Failed to login: ${(error as Error).message}`);
        return ctx.send<ApiOauthCallbackResp>({
            errorTitle: 'Failed to login:',
            errorMessage: (error as Error).message,
        });
    }
};
