const modulename = 'WebServer:SteamLink';
import { randomUUID } from 'node:crypto';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { getIdFromOauthNameid } from '@lib/player/idUtils';
import { handleOauthCallback } from './oauthMethods';
import { setSteamPicture, steamNameOf, steamPictureOf } from '@modules/Hosting/steamPictures';
const console = consoleFactory(modulename);

/**
 * Your account > Steam: link the account to a Steam account by signing in through Steam once (then it can log in
 * with Steam, its picture comes from Steam, and in-game admin knows its Steam ID), or unlink it.
 */

/** GET /auth/steam: the linked Steam account */
export const steamLinkInfo = async (ctx: AuthedCtx) => {
    const admin = txCore.adminStore.getAdminByName(ctx.admin.name) as any;
    const identifier: string | undefined = admin?.providers?.citizenfx?.identifier;
    return ctx.send({
        linked: identifier ? identifier.replace(/^steam:/, '') : null,
        picture: steamPictureOf(ctx.admin.name, identifier) ?? null,
        name: identifier ? steamNameOf(ctx.admin.name) ?? null : null,
    });
};

/** POST /auth/steam/link { origin }: where to send the browser to sign in through Steam */
export const steamLinkStart = async (ctx: AuthedCtx) => {
    const origin = String((ctx.request.body as any)?.origin ?? '');
    if (!/^https?:\/\/[^/]+$/.test(origin)) return ctx.send({ error: 'Invalid origin.' });
    const callbackUrl = `${origin}/account/steam`;
    const kern = randomUUID();
    //keep the login: the browser comes back logged in
    const current = ctx.sessTools.get() ?? {};
    ctx.sessTools.set({ ...(current as any), tmpOauthLoginStateKern: kern, tmpOauthLoginCallbackUri: callbackUrl });
    return ctx.send({ authUrl: txCore.adminStore.providers.citizenfx.getAuthURL(callbackUrl, kern) });
};

/** POST /auth/steam/link/callback { redirectUri }: Steam sent the browser back */
export const steamLinkCallback = async (ctx: AuthedCtx) => {
    const redirectUri = String((ctx.request.body as any)?.redirectUri ?? '');
    const info = await handleOauthCallback(ctx as any, redirectUri);
    //done with the one-time values (the login stays)
    const current = { ...(ctx.sessTools.get() ?? {}) } as any;
    delete current.tmpOauthLoginStateKern;
    delete current.tmpOauthLoginCallbackUri;
    ctx.sessTools.set(current);
    if ('errorCode' in info || 'errorTitle' in info) {
        return ctx.send({ error: (info as any).errorMessage ?? 'Steam didn\'t confirm the sign-in. Try again.' });
    }
    const identifier = getIdFromOauthNameid(info.nameid);
    if (!identifier) return ctx.send({ error: 'Steam sent an ID gmAdmin doesn\'t understand.' });
    const other = txCore.adminStore.getAdminByIdentifiers([identifier]) as any;
    if (other && other.name.toLowerCase() !== ctx.admin.name.toLowerCase()) {
        return ctx.send({ error: `That Steam account is already linked to another gmAdmin account (${other.name}).` });
    }
    try {
        await txCore.adminStore.editAdmin(ctx.admin.name, null, { id: identifier.replace(/^steam:/, ''), identifier }, undefined, undefined, undefined);
    } catch (error) {
        console.error(`Could not link Steam: ${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
    setSteamPicture(ctx.admin.name, info.picture, info.name);
    ctx.admin.logAction(`Linked their Steam account (${identifier}).`);
    return ctx.send({ success: true, name: info.name, linked: identifier.replace(/^steam:/, '') });
};

/** POST /auth/steam/unlink */
export const steamUnlink = async (ctx: AuthedCtx) => {
    await txCore.adminStore.editAdmin(ctx.admin.name, null, false, undefined, undefined, undefined);
    setSteamPicture(ctx.admin.name, undefined);
    ctx.admin.logAction('Unlinked their Steam account.');
    return ctx.send({ success: true });
};
