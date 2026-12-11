const modulename = 'WebServer:HostServers';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { hostingUserFor } from '@modules/Hosting/accounts';
import { UserError } from '@modules/Hosting/servers';
import { canHostServers, listHostServers, makeHostOwned } from '@modules/Hosting/hostServers';
const console = consoleFactory(modulename);

const wrap = (fn: (ctx: AuthedCtx) => Promise<unknown> | unknown) => async (ctx: AuthedCtx) => {
    try {
        if (!canHostServers(ctx.admin)) throw new UserError('Only admins with the Host Servers permission can see host servers.');
        const out = await fn(ctx);
        return ctx.send(out ?? { success: true });
    } catch (error) {
        if (!(error instanceof UserError)) console.error((error as Error).message);
        return ctx.send({ error: (error as Error).message });
    }
};

/** GET /gmadmin/host-servers: the host's own servers and apps, and helpers still under an account */
export const hostServersGet = wrap(() => listHostServers());

/** POST /gmadmin/host-servers/adopt {kind, id}: moves a server or app into Host servers */
export const hostServersAdopt = wrap(async (ctx) => {
    const b = (ctx.request.body ?? {}) as any;
    await makeHostOwned(b.kind === 'server' ? 'server' : 'app', String(b.id ?? ''), hostingUserFor(ctx.admin.name, true));
    ctx.admin.logAction(`Moved ${b.kind} ${b.id} to Host servers.`);
    return { success: true };
});
