const modulename = 'WebServer:Admins';
import consoleFactory from '@lib/console';
import { serverContext } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { GLOBAL_ONLY_PERMS } from '@modules/AdminStore';
import { defaultLimits, findHostingUser, hostingEnabled, poolPublic } from '@modules/Hosting/accounts';
import { balanceOf, creditSettings, getPlan, PERIOD_LABEL, subLimits, subsOf, subUsage } from '@modules/Hosting/billing';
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
        //credits and plans (hosting)
        billing: (() => {
            const u = hosting ? findHostingUser(a.name) : undefined;
            if (!u) return null;
            const settings = creditSettings();
            const subs = subsOf(u.id).map((s) => {
                const plan = getPlan(s.plan_id);
                const period = s.period === 'free' ? 'free' : s.period === 'host' ? 'from the host' : s.period === 'external' ? 'paid elsewhere' : PERIOD_LABEL[s.period];
                const graceLeft = s.status === 'unpaid' && s.unpaid_since ? Math.max(0, Math.ceil((s.unpaid_since + settings.graceDays * 86_400_000 - Date.now()) / 86_400_000)) : null;
                const lim = plan ? subLimits(s) : { servers: null };
                return {
                    id: s.id, name: plan?.name ?? '?', period, unpaid: s.status === 'unpaid', graceLeft,
                    //for the host's account editor: its servers and how long it runs
                    servers: subUsage(s.id).servers, serversMax: lim.servers, paidUntil: s.paid_until ?? null,
                };
            });
            //email: the host can type it and say it's checked (no link needed)
            return { userId: u.id, credits: balanceOf(u.id).total, subs, email: emailOf(u), emailChecked: !!(u as any).email_checked };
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
