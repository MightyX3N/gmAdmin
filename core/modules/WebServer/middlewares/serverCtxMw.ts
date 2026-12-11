import type { Next } from 'koa';
import { MAIN_SERVER_ID, serverContext } from '@lib/serverContext';
import type { CtxWithVars } from '../ctxTypes';
import { isServerlessPath } from './authMws';
import { historyScope } from '@modules/Hosting/serverHistory';

/**
 * Which game server a request is about: the X-GmAdmin-Server header (the panel sends it with every
 * request) or ?server= (for links opened directly, like downloads). Without either: the main server.
 * Everything the request does then runs for that server (txCore, txConfig, its folder).
 */
export const pickServerId = (header: unknown, query: unknown) => {
    const raw = typeof header === 'string' && header ? header : typeof query === 'string' && query ? query : MAIN_SERVER_ID;
    return raw.trim();
};

/** Host-wide actions (gmAdmin's extensions, removing a server, the host area) that aren't one server's history */
const NOT_SERVER_HISTORY = [/^\/hosting\//, /^\/gmadmin\/plugins(\/|$)/, /^\/gmadmin\/servers\//];
/** Pages passed on to an app whose own addresses use ?server= for something else (Adminer: the database server) */
const OWN_QUERY = /^\/gmadmin\/apps\/[^/]+\/database\//;

export default async function serverCtxMw(ctx: CtxWithVars, next: Next) {
    //requests from a game server say which one they are by their token
    const gameToken = ctx.get('x-txadmin-token') || (ctx.request as any).body?.txAdminToken;
    const byToken = serverContext.byGameToken(gameToken);
    //panel requests send a header; links opened directly (downloads) fall back to the panel's last server cookie
    const query = OWN_QUERY.test(ctx.path) ? undefined : ctx.query.server;
    const explicit = ctx.get('x-gmadmin-server') || query;
    let id = byToken?.id ?? pickServerId(ctx.get('x-gmadmin-server'), query ?? ctx.cookies.get('gmadmin_server'));
    let server = byToken ?? serverContext.get(id);
    //only the cookie named it (opening the panel) and that server is gone: the main server, the panel moves on from there
    if (!byToken && !explicit && (!server || server.state !== 'running')) {
        id = MAIN_SERVER_ID;
        server = serverContext.get(id);
    }
    if (!server || server.state !== 'running') {
        ctx.status = 404;
        ctx.set('X-GmAdmin-Unknown-Server', '1');
        ctx.body = { error: `Unknown server '${id}'. It may have been removed.` };
        return;
    }
    ctx.state.serverId = server.id;
    //account and host pages: still for this server's modules, but not its History
    if (isServerlessPath(ctx.path) || NOT_SERVER_HISTORY.some((re) => re.test(ctx.path))) return serverContext.run(server, () => historyScope.run(false, () => next()));
    return serverContext.run(server, () => next());
}
