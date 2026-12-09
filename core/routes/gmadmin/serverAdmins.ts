const modulename = 'WebServer:ServerAdmins';
import { nanoid } from 'nanoid';
import { serverContext } from '@lib/serverContext';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { GLOBAL_ONLY_PERMS } from '@modules/AdminStore';
import { one } from '@modules/Hosting/db';
import { hostedOf } from '@modules/Hosting/hostedServers';
import { isLockedServer, LOCKED_PERMISSIONS } from '@modules/Hosting/billing';

/** The account that owns the current server (on a node), by name */
const ownerName = () => {
    const id = serverContext.current()?.id;
    const hosted = id ? hostedOf(id) : undefined;
    return hosted ? one<{ username: string }>('SELECT username FROM users WHERE id = ?', hosted.owner_id)?.username ?? null : null;
};

const canManage = (ctx: AuthedCtx) => {
    const owner = ownerName();
    return ctx.admin.testPermission('manage.admins', modulename) || (!!owner && owner.toLowerCase() === ctx.admin.name.toLowerCase());
};

/**
 * GET /gmadmin/server-admins: who can manage the current server, and what each may do on it
 */
export const serverAdminsGet = async (ctx: AuthedCtx) => {
    const serverId = serverContext.current()?.id ?? '';
    const owner = ownerName();
    type Row = { name: string, role: 'Owner' | 'Host' | 'Admin', permissions: string[] | null };
    const list = (txCore.adminStore.getAdminsList() as any[]).flatMap((a): Row[] => {
        const full = a.master || a.permissions?.includes('all_permissions') && !a.servers;
        const isOwner = !!owner && a.name.toLowerCase() === owner.toLowerCase();
        if (isOwner) return [{ name: a.name, role: 'Owner', permissions: null }];
        if (full) return [{ name: a.name, role: 'Host', permissions: null }];
        if (a.servers && serverId in a.servers) return [{ name: a.name, role: 'Admin', permissions: a.servers[serverId] as string[] }];
        return [];
    });
    const hosted = hostedOf(serverId);
    const locked = !!hosted && isLockedServer(hosted) && !ctx.admin.isFullAdmin;
    const permissions = Object.entries(txCore.adminStore.getPermissionsList() as Record<string, string>)
        .filter(([id]) => !GLOBAL_ONLY_PERMS.includes(id) && (!locked || LOCKED_PERMISSIONS.includes(id)))
        .map(([id, label]) => ({ id, label }));
    return ctx.send({ admins: list, permissions, canManage: canManage(ctx), me: ctx.admin.name });
};

/**
 * POST /gmadmin/server-admins { name, permissions }: gives an account these permissions on this server
 * (a new account gets a temporary password); { name, remove: true } takes them away
 */
export const serverAdminsSave = async (ctx: AuthedCtx) => {
    if (!canManage(ctx)) return ctx.send({ error: 'Only the server\'s owner (or admins who can manage admins) can change its admins.' });
    const serverId = serverContext.current()?.id;
    if (!serverId) return ctx.send({ error: 'No server.' });
    const body = ctx.request.body as any;
    const name = String(body?.name ?? '').trim();
    if (!/^[\w.-]{3,20}$/.test(name)) return ctx.send({ error: 'Use 3 to 20 letters, numbers, dots, dashes or underscores for the name.' });
    let known = Object.keys(txCore.adminStore.getPermissionsList() as Record<string, string>).filter((p) => !GLOBAL_ONLY_PERMS.includes(p));
    //a locked plan: owners give only what the plan allows
    const hosted = hostedOf(serverId);
    if (hosted && isLockedServer(hosted) && !ctx.admin.isFullAdmin) known = known.filter((p) => LOCKED_PERMISSIONS.includes(p));
    try {
        const existing = txCore.adminStore.getAdminByName(name) as any;
        if (body?.remove) {
            if (!existing) return ctx.send({ error: 'No such account.' });
            await txCore.adminStore.setAdminServerPerms(name, serverId, null);
            ctx.admin.logAction(`Removed ${name} from the admins of this server.`);
            return ctx.send({ success: true });
        }
        const perms: string[] = Array.isArray(body?.permissions) ? body.permissions.filter((p: unknown) => typeof p === 'string' && known.includes(p)) : [];
        if (existing) {
            if (!existing.servers) return ctx.send({ error: `${existing.name} can already manage every server.` });
            await txCore.adminStore.setAdminServerPerms(name, serverId, perms);
            ctx.admin.logAction(`Changed what ${name} can do on this server.`);
            return ctx.send({ success: true });
        }
        //a new account that only manages this server
        const password = nanoid(12);
        await txCore.adminStore.addAdmin(name, false, false, password, [], { [serverId]: perms });
        ctx.admin.logAction(`Added ${name} as an admin of this server.`);
        return ctx.send({ success: true, password });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};
