const modulename = 'WebServer:Admins';
import { userRolesPublic } from '@modules/Hosting/roles';
import consoleFactory from '@lib/console';
import { serverContext } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { GLOBAL_ONLY_PERMS } from '@modules/AdminStore';
import { defaultLimits, findHostingUser, hostingEnabled, poolPublic } from '@modules/Hosting/accounts';
import { balanceOf } from '@modules/Hosting/shop';
import { emailOf, emailReady } from '@modules/Hosting/email';
const console = consoleFactory(modulename);

//Shown with a warning in the panel
const DANGEROUS_PERMS = ['all_permissions', 'manage.admins', 'console.write', 'settings.write', 'server.files.write'];

/**
 * GET /gmadmin/admins: the admins, every permission there is, and the servers they can be given
 */
export const adminsList = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('manage.admins', modulename)) {
        return ctx.send({ error: 'You don\'t have permission to manage admins.' });
    }
    const visibleServers = serverContext.list()
        .filter((srv) => srv.state === 'running' && ctx.admin.canAccessServer(srv.id))
        .map((srv) => ({
            id: srv.id,
            name: serverContext.run(srv, () => txConfig.general.serverName) || (srv.id === 'main' ? 'Main server' : `Server ${srv.id}`),
        }));
    const hosting = hostingEnabled();
    const admins = txCore.adminStore.getAdminsList().map((a: any) => ({
        name: a.name,
        master: !!a.master,
        isSelf: a.name.toLowerCase() === ctx.admin.name.toLowerCase(),
        steamId: a.providers?.citizenfx?.id ?? '',
        discordId: a.providers?.discord?.id ?? '',
        permissions: a.permissions ?? [],
        servers: a.servers ?? null,
        pool: (() => {
            const u = hosting ? findHostingUser(a.name) : undefined;
            return u ? poolPublic(u) : null;
        })(),
        //credits and email (hosting)
        billing: (() => {
            const u = hosting ? findHostingUser(a.name) : undefined;
            if (!u) return null;
            //email: the host can type it and say it's checked (no link needed)
            return {
                userId: u.id, credits: balanceOf(u.id), email: emailOf(u), emailChecked: !!(u as any).email_checked,
                roles: userRolesPublic(u.id),
            };
        })(),
    }));
    const permissions = Object.entries(txCore.adminStore.getPermissionsList() as Record<string, string>).map(([id, label]) => ({
        id,
        label,
        global: GLOBAL_ONLY_PERMS.includes(id),
        dangerous: DANGEROUS_PERMS.includes(id),
        group: id.startsWith('players.') || id.startsWith('menu.') ? 'players' : 'panel',
    }));
    return ctx.send({
        admins,
        permissions,
        servers: visibleServers,
        canEditMaster: ctx.admin.isMaster,
        isFullAdmin: ctx.admin.isFullAdmin,
        myPermissions: ctx.admin.globalPermissions,
        myServers: ctx.admin.isFullAdmin ? null : ctx.admin.serverPermissions ?? null,
        hosting: hosting ? { defaults: defaultLimits(), emailReady: emailReady() } : null,
    });
};
