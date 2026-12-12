const modulename = 'WebServer:AuthMws';
import consoleFactory from '@lib/console';
import { rememberHostCurrency } from '@modules/Hosting/currency';
import { checkRequestAuth } from "../authLogic";
import { ApiAuthErrorResp, ApiToastResp, GenericApiErrorResp } from "@shared/genericApiTypes";
import { InitializedCtx } from '../ctxTypes';
import { txHostConfig } from '@core/globalData';
import { serverContext } from '@lib/serverContext';
import type { AuthedAdmin } from '../authLogic';

/**
 * Routes that are not about one server, so admins with access to some servers only can always use them
 * (the list of servers, their own account, managing admins, the system log)
 */
const SERVERLESS_PATHS = [
    /^\/auth\//,
    /^\/gmadmin\/servers(\/add)?$/,
    /^\/gmadmin\/account(\/|$)/,
    /^\/gmadmin\/admins(\/hosting)?$/,
    /^\/gmadmin\/welcome$/,
    /^\/gmadmin\/recipes$/,
    /^\/gmadmin\/(billing|plans|shares|assistant|agent|pools|pool-recipes|shop|transfers|host-servers|roles|icon|prefs)(\/|$)/,
    /^\/gmadmin\/(apps|store|folders|nas|sharing|import|app-backups|app-files|ready-apps|own-apps|shared-folders)(\/|$)/,
    /^\/(legacy\/)?adminManager(\/|$)/,
    /^\/systemLog\//,
];
/** A request that isn't about the server the panel looks at */
export const isServerlessPath = (path: string) => SERVERLESS_PATHS.some((re) => re.test(path));
const lacksServerAccess = (admin: AuthedAdmin, path: string) => {
    if (admin.canAccessServer(serverContext.current()?.id)) return false;
    return !SERVERLESS_PATHS.some((re) => re.test(path));
};
const NO_ACCESS_MSG = 'You don\'t have access to this server.';
const console = consoleFactory(modulename);

const webLogoutPage = `<style>
body {
    margin: 0;
}
.notice {
    font-family: sans-serif;
    font-size: 1.5em;
    text-align: center;
    background-color: #222326;
    color: #F7F7F8;
    padding: 2em;
    border: 1px solid #333539;
    border-radius: 0.5em;
}
.notice a {
    color: #F00A53;
}
</style>
    <p class="notice">
        User logged out. <br>
        Redirecting to <a href="/login#expired" target="_parent">login page</a>...
    </p>
<script>
    // Notify parent window that auth failed
    window.parent.postMessage({ type: 'logoutNotice' });
    // If parent redirect didn't work, redirect here
    setTimeout(function() {
        window.parent.location.href = '/login#expired';
    }, 2000);
</script>`;


/**
 * For the hosting provider routes
 */
export const hostAuthMw = async (ctx: InitializedCtx, next: Function) => {
    const docs = 'https://github.com/MightyX3N/gmAdmin/blob/main/docs/env-config.md';

    //Token disabled
    if (txHostConfig.hostApiToken === 'disabled') {
        return await next();
    }

    //Token undefined
    if (!txHostConfig.hostApiToken) {
        return ctx.send({
            error: 'token not configured',
            desc: 'need to configure the TXHOST_API_TOKEN environment variable to be able to use the status endpoint',
            docs,
        });
    }

    //Token available
    let tokenProvided: string | undefined;
    const headerToken = ctx.headers['x-txadmin-envtoken'];
    if (typeof headerToken === 'string' && headerToken) {
        tokenProvided = headerToken;
    }
    const paramsToken = ctx.query.envtoken;
    if (typeof paramsToken === 'string' && paramsToken) {
        tokenProvided = paramsToken;
    }
    if (headerToken && paramsToken) {
        return ctx.send({
            error: 'token conflict',
            desc: 'cannot use both header and query token',
            docs,
        });
    }
    if (!tokenProvided) {
        return ctx.send({
            error: 'token missing',
            desc: 'a token needs to be provided in the header or query string',
            docs,
        });
    }
    if (tokenProvided !== txHostConfig.hostApiToken) {
        return ctx.send({
            error: 'invalid token',
            desc: 'the token provided does not match the TXHOST_API_TOKEN environment variable',
            docs,
        });
    }

    return await next();
};


/**
 * Intercom auth middleware
 * This does not set ctx.admin and does not use session/cookies whatsoever.
 * FIXME: add isLocalAddress check?
 */
export const intercomAuthMw = async (ctx: InitializedCtx, next: Function) => {
    if (
        typeof ctx.request.body?.txAdminToken !== 'string'
        || ctx.request.body.txAdminToken !== txCore.webServer.luaComToken
    ) {
        return ctx.send({ error: 'invalid token' });
    }

    await next();
};

/**
 * Used for the legacy web interface.
 */
export const webAuthMw = async (ctx: InitializedCtx, next: Function) => {
    //Check auth
    const authResult = checkRequestAuth(
        ctx.request.headers,
        ctx.ip,
        ctx.txVars.isLocalRequest,
        ctx.sessTools
    );
    if (!authResult.success) {
        ctx.sessTools.destroy();
        if (authResult.rejectReason) {
            console.verbose.warn(`Invalid session auth: ${authResult.rejectReason}`);
        }
        return ctx.send(webLogoutPage);
    }
    if (lacksServerAccess(authResult.admin, ctx.path)) {
        ctx.status = 403;
        return ctx.send(`<p style="font-family:sans-serif;padding:2em">${NO_ACCESS_MSG}</p>`);
    }

    if (lacksServerAccess(authResult.admin, ctx.path)) {
        return sendTypedResp({ type: 'error', msg: NO_ACCESS_MSG, error: NO_ACCESS_MSG, noServerAccess: true } as any);
    }

    //Adding the admin to the context
    ctx.admin = authResult.admin;
    await next();
};

/**
 * API Authentication Middleware 
 */
export const apiAuthMw = async (ctx: InitializedCtx, next: Function) => {
    const sendTypedResp = (data: ApiAuthErrorResp | (ApiToastResp & GenericApiErrorResp)) => ctx.send(data);

    //Check auth
    const authResult = checkRequestAuth(
        ctx.request.headers,
        ctx.ip,
        ctx.txVars.isLocalRequest,
        ctx.sessTools
    );
    if (!authResult.success) {
        ctx.sessTools.destroy();
        if (authResult.rejectReason && (authResult.rejectReason !== 'nui_admin_not_found' || console.isVerbose)) {
            console.verbose.warn(`Invalid session auth: ${authResult.rejectReason}`);
        }
        return sendTypedResp({
            logout: true,
            reason: authResult.rejectReason ?? 'no session'
        });
    }

    //For web routes, we need to check the CSRF token
    //For nui routes, we need to check the luaComToken, which is already done in nuiAuthLogic above
    if (ctx.txVars.isWebInterface) {
        const sessToken = authResult.admin?.csrfToken; //it should exist for nui because of authLogic
        const headerToken = ctx.headers['x-txadmin-csrftoken'];
        if (!sessToken || !headerToken || sessToken !== headerToken) {
            console.verbose.warn(`Invalid CSRF token: ${ctx.path}`);
            const msg = (headerToken)
                ? 'Error: Invalid CSRF token, please refresh the page or try to login again.'
                : 'Error: Missing HTTP header \'x-txadmin-csrftoken\'. This likely means your files are not updated or you are using some reverse proxy that is removing this header from the HTTP request.';

            //Doing ApiAuthErrorResp & GenericApiErrorResp to maintain compatibility with all routes
            //"error" is used by diagnostic, masterActions, playerlist, whitelist and possibly more
            return sendTypedResp({
                type: 'error',
                msg: msg,
                error: msg
            });
        }
    }

    if (lacksServerAccess(authResult.admin, ctx.path)) {
        return sendTypedResp({ type: 'error', msg: NO_ACCESS_MSG, error: NO_ACCESS_MSG, noServerAccess: true } as any);
    }

    //Adding the admin to the context
    ctx.admin = authResult.admin;
    //the host's browser says which country they are in: the starting currency (until they pick one)
    if (authResult.admin.isFullAdmin) rememberHostCurrency(ctx.get('accept-language'));
    await next();
};
