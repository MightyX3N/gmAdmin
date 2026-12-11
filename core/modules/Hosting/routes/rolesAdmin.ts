import type Router from '@koa/router';
import type Koa from 'koa';
import { one } from '../db';
import { UserError, type UserRow } from '../servers';
import { handle } from './client';
import {
    deleteRole, getRole, giveOwner, giveRole, listRoles, ROLE_COLORS, ROLE_PERMS, rolePublic, saveRole, setRoles, takeRole, userRolesPublic,
} from '../roles';
import { discordGuildRoles, discordRolesSettings, saveDiscordRolesSettings, wpSites } from '../roleSync';

const body = (ctx: Koa.Context) => (ctx.request.body ?? {}) as any;
const userOr404 = (id: unknown) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(id));
    if (!u) throw new UserError('No such account.');
    return u;
};

/**
 * Roles (Host area → Roles) and an account's roles, for the panel (/hosting) and billing systems (/api/application).
 */
export const addRoleRoutes = (r: Router) => {
    r.get('/roles', handle(async () => ({
        roles: listRoles().map(rolePublic),
        perms: ROLE_PERMS.map((p) => ({ id: p.id, group: p.group, label: p.label })),
        colors: ROLE_COLORS,
        discord: { ...discordRolesSettings(), roles: await discordGuildRoles().catch((e) => ({ error: (e as Error).message })) },
        wordpress: wpSites().map((s) => ({ appId: s.appId, url: s.url, name: one<{ name: string }>('SELECT name FROM apps WHERE uuid = ?', s.appId)?.name ?? s.url })),
    })));
    r.post('/roles', handle((ctx) => rolePublic(saveRole(null, body(ctx)))));
    r.put('/roles/discord', handle((ctx) => saveDiscordRolesSettings(body(ctx))));
    r.put('/roles/:id', handle((ctx) => rolePublic(saveRole(Number(ctx.params.id), body(ctx)))));
    r.delete('/roles/:id', handle(async (ctx) => {
        await deleteRole(Number(ctx.params.id));
        return { success: true };
    }));
    /** The owner gives the Owner role to someone else: {to} (a name or an account id) */
    r.post('/roles/owner', handle(async (ctx) => {
        const me = (ctx.state.auth as any)?.user as UserRow | undefined;
        const to = one<UserRow>('SELECT * FROM users WHERE id = ? OR username = ? COLLATE NOCASE', Number(body(ctx).to) || -1, String(body(ctx).to ?? ''));
        if (!me || !to) throw new UserError('No such account.');
        await giveOwner(me.id, to.id);
        return { success: true };
    }));

    //MARK: An account's roles
    const get = (ctx: Koa.Context) => userRolesPublic(userOr404(ctx.params.id).id);
    const put = async (ctx: Koa.Context) => {
        const u = userOr404(ctx.params.id);
        const ids = body(ctx).roleIds ?? body(ctx).roles;
        if (!Array.isArray(ids)) throw new UserError('Give roleIds: [...]');
        //by name too (the API)
        const roleIds = ids.map((x: unknown) => typeof x === 'number' ? x : one<{ id: number }>('SELECT id FROM roles WHERE name = ? COLLATE NOCASE', String(x))?.id ?? -1);
        if (roleIds.includes(-1)) throw new UserError('One of those roles doesn\'t exist.');
        await setRoles(u.id, roleIds, String(body(ctx).source ?? ((ctx.state.auth as any)?.via === 'apikey' ? 'api' : 'host')).slice(0, 20));
        return userRolesPublic(u.id);
    };
    r.get('/accounts/:id/roles', handle(get));
    r.get('/users/:id/roles', handle(get));
    r.put('/accounts/:id/roles', handle(put));
    r.put('/users/:id/roles', handle(put));
    r.post('/users/:id/roles/:roleId', handle(async (ctx) => {
        const u = userOr404(ctx.params.id);
        if (!getRole(Number(ctx.params.roleId))) throw new UserError('No such role.');
        await giveRole(u.id, Number(ctx.params.roleId), 'api');
        return userRolesPublic(u.id);
    }));
    r.delete('/users/:id/roles/:roleId', handle(async (ctx) => {
        const u = userOr404(ctx.params.id);
        await takeRole(u.id, Number(ctx.params.roleId), 'api');
        return userRolesPublic(u.id);
    }));
};

/**
 * The account editor (Host area → Accounts & hosting → an account): everything about one account, by tabs
 */
export const addAccountRoutes = (r: Router) => {
    r.get('/accounts/:id/overview', handle(async (ctx) => {
        const u = userOr404(ctx.params.id);
        const { poolPublicOf, listClasses, classPublic, listTiers, pricing } = await import('../pools');
        const { extraPoolsOf, poolPublic } = await import('../extraPools');
        const { topBarCredits, paymenterState } = await import('../paymenter');
        const { wpSites } = await import('../roleSync');
        const admin = txCore.adminStore.getAdminByName(u.username) as any;
        const steam = admin?.providers?.citizenfx?.identifier as string | undefined;
        const discord = admin?.providers?.discord?.identifier as string | undefined;
        const nodes = new Map((await import('../db')).all<{ id: number, name: string, local: number }>('SELECT id, name, local FROM nodes').map((n) => [n.id, n.local ? 'This machine' : n.name]));
        const { all } = await import('../db');
        const pools = new Map(extraPoolsOf(u.id).map((p) => [p.id, p.kind === 'test' ? 'Test pool' : p.label]));
        const own = [
            ...all<any>('SELECT s.*, g.name AS game FROM servers s LEFT JOIN games g ON g.id = s.game_id WHERE s.owner_id = ?', u.id).map((s) => ({ kind: 'server', id: s.gm_server_id ?? s.uuid, name: s.name, game: s.game ?? 'Game', pool: s.host_owned ? 'Host server' : s.pool_id ? pools.get(s.pool_id) ?? 'Extra pool' : 'Their pool', part: 'Owner', node: nodes.get(s.node_id) })),
            ...all<any>('SELECT * FROM apps WHERE owner_id = ?', u.id).map((a) => ({ kind: 'app', id: a.uuid, name: a.name, game: 'App', pool: a.host_owned ? 'Host server' : a.pool_id ? pools.get(a.pool_id) ?? 'Extra pool' : 'Their pool', part: 'Owner', node: nodes.get(a.node_id) })),
        ];
        //servers of others they can manage (sub-user)
        const subs: any[] = [];
        if (admin?.servers) {
            for (const [id, perms] of Object.entries(admin.servers as Record<string, string[]>)) {
                const s = one<any>('SELECT s.*, g.name AS game, u.username AS owner FROM servers s LEFT JOIN games g ON g.id = s.game_id JOIN users u ON u.id = s.owner_id WHERE s.gm_server_id = ?', id);
                if (s && s.owner_id !== u.id) subs.push({ kind: 'server', id, name: s.name, game: s.game ?? 'Game', pool: `${s.owner}'s`, part: `Sub-user: ${perms.length} permission${perms.length === 1 ? '' : 's'}` });
            }
        }
        for (const a of all<any>('SELECT a.*, u.username AS owner, aa.perms FROM app_admins aa JOIN apps a ON a.id = aa.app_id JOIN users u ON u.id = a.owner_id WHERE aa.username = ? COLLATE NOCASE', u.username)) {
            subs.push({ kind: 'app', id: a.uuid, name: a.name, game: 'App', pool: `${a.owner}'s`, part: 'Sub-user' });
        }
        const lastSeen = one<{ t: number }>('SELECT MAX(created_at) AS t FROM activity WHERE user_id = ?', u.id)?.t ?? null;
        return {
            id: u.id, uuid: u.uuid, username: u.username, email: u.email.endsWith('.gmadmin') ? '' : u.email, emailChecked: !!(u as any).email_checked,
            createdAt: u.created_at, lastSeen, master: !!admin?.master, isSelf: admin?.name?.toLowerCase() === (ctx as any).admin?.name?.toLowerCase(),
            signIn: [admin?.password_hash ? 'a password' : null, discord ? 'Discord' : null, steam ? 'Steam' : null].filter(Boolean),
            roles: userRolesPublic(u.id), allRoles: listRoles().map(rolePublic),
            pool: poolPublicOf(u), pools: extraPoolsOf(u.id).map(poolPublic),
            mode: pricing().mode, tiers: listTiers().map((t) => ({ id: t.id, name: t.name })),
            classes: listClasses().map((c) => classPublic(c, u)),
            //kept by the billing site (Paymenter)
            credits: await topBarCredits(u), billingUrl: paymenterState()?.url ?? null,
            items: [...own, ...subs],
            linked: [
                { where: 'Discord', as: discord ? discord.replace(/^discord:/, '') : null },
                { where: 'Steam', as: steam ? steam.replace(/^(steam|citizenfx|fivem):/, '') : null },
                ...wpSites().map((s) => ({ where: `${one<{ name: string }>('SELECT name FROM apps WHERE uuid = ?', s.appId)?.name ?? s.url} (WordPress)`, as: one('SELECT 1 FROM settings WHERE key = ?', `wp_linked_${s.appId}_${u.uuid}`) ? 'Signed in with gmAdmin' : null })),
            ],
        };
    }));
    /** A new password for an account (its gmAdmin login) */
    r.put('/accounts/:id/password', handle(async (ctx) => {
        const u = userOr404(ctx.params.id);
        const pw = String(body(ctx).password ?? '');
        if (pw.length < 6) throw new UserError('A password has at least 6 characters.');
        await (txCore.adminStore as any).editAdmin(u.username, pw);
        return { success: true };
    }));
    /** Logs an account out of every browser */
    r.post('/accounts/:id/logout', handle((ctx) => {
        const u = userOr404(ctx.params.id);
        const n = txCore.webServer.sessionStore.dropUser(u.username);
        return { success: true, sessions: n };
    }));
    /** Unlinks Discord or Steam from an account's login */
    r.post('/accounts/:id/unlink', handle(async (ctx) => {
        const u = userOr404(ctx.params.id);
        const what = String(body(ctx).what ?? '');
        if (what === 'Discord') await (txCore.adminStore as any).editAdmin(u.username, null, undefined, false);
        else if (what === 'Steam') await (txCore.adminStore as any).editAdmin(u.username, null, false);
        else throw new UserError('Unlink Discord or Steam.');
        return { success: true };
    }));
};
