const modulename = 'WebServer:Account';
import consoleFactory from '@lib/console';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { all, getSetting, one, run } from '@modules/Hosting/db';
import { createApiKey } from '@modules/Hosting/auth';
import { listGames } from '@modules/Hosting/games';
import { gamePublic } from '@modules/Hosting/routes/client';
import { topBarCredits } from '@modules/Hosting/paymenter';
import { billingSystem } from '@modules/Hosting/payments';
import { poolPublicOf } from '@modules/Hosting/pools';
import { emailOf, emailReady } from '@modules/Hosting/email';
import { findHostingUser, hostingEnabled, hostingUserFor, poolPublic, signupAllowed } from '@modules/Hosting/accounts';
import { getUser, updateUser } from '@modules/Hosting/users';
import { UserError } from '@modules/Hosting/servers';
const console = consoleFactory(modulename);

/**
 * GET /gmadmin/account: what this admin can do with hosting (their pool, the games they can make servers of)
 */
export const accountGet = async (ctx: AuthedCtx) => {
    const enabled = hostingEnabled();
    const isFull = ctx.admin.isFullAdmin;
    //where to get help: the host's support for accounts; the host also sees gmAdmin's own
    const support = { contact: getSetting('support_contact') || null, isHost: isFull };
    if (!enabled && !isFull) return ctx.send({ hosting: false, support });
    const user = hostingUserFor(ctx.admin.name, isFull);
    return ctx.send({
        hosting: enabled,
        support,
        signup: signupAllowed(),
        isFullAdmin: isFull,
        pool: poolPublic(user),
        canCreate: isFull || (enabled && !!user.can_create),
        email: emailOf(user),
        emailChecked: !!(user as any).email_checked,
        emailReady: emailReady(),
        //kept by the billing site (Paymenter): none without it
        credits: await topBarCredits(user),
        creditsName: 'credits',
        //who charges prices (none: nothing can be bought, so no Upgrade buttons)
        billing: billingSystem(),
        //its pool in full: tier, time limit, what it pays (Add server shows it)
        myPool: poolPublicOf(user),
        games: listGames(!isFull).map((g) => gamePublic(g)),
        apiKeys: enabled
            ? all<any>(`SELECT id, identifier, description, last_used_at AS lastUsedAt, created_at AS createdAt
                FROM api_keys WHERE user_id = ? AND type = 'client' ORDER BY id DESC`, user.id)
            : [],
    });
};

/**
 * POST /gmadmin/account/api-keys: a key for the client API (their own servers)
 */
export const accountApiKeyAdd = async (ctx: AuthedCtx) => {
    if (!hostingEnabled()) return ctx.send({ error: 'The API is only on when hosting is on.' });
    const user = hostingUserFor(ctx.admin.name, ctx.admin.isFullAdmin);
    const description = String((ctx.request.body as any)?.description ?? '').trim();
    const key = createApiKey(user.id, 'client', description);
    ctx.admin.logAction(`Made an API key${description ? ` (${description})` : ''}.`);
    return ctx.send({ key });
};

/**
 * POST /gmadmin/account/api-keys/:id/delete
 */
export const accountApiKeyDelete = async (ctx: AuthedCtx) => {
    const user = findHostingUser(ctx.admin.name);
    if (user) run(`DELETE FROM api_keys WHERE id = ? AND user_id = ? AND type = 'client'`, Number(ctx.params.id), user.id);
    return ctx.send({ success: true });
};

/**
 * POST /gmadmin/admins/hosting: a full admin sets what an account can use (can create servers, its pool)
 */
export const adminHostingSet = async (ctx: AuthedCtx) => {
    if (!ctx.admin.hostCan('host.accounts')) return ctx.send({ error: 'Your roles don\'t let you change accounts.' });
    const b = (ctx.request.body ?? {}) as any;
    const vault = txCore.adminStore.getAdminByName(String(b.name ?? ''));
    if (!vault) return ctx.send({ error: 'Admin not found.' });
    const isFull = vault.master || vault.permissions?.includes('all_permissions');
    try {
        const user = hostingUserFor(vault.name, !!isFull);
        const { chooseTier, giveClass, listClasses } = await import('@modules/Hosting/pools');
        //its pool: a tier given by the host, its own size (limits), or back to the free pool
        const limits = b.limits;
        await updateUser(getUser(user.id)!, {
            canCreate: b.canCreate !== undefined ? !!b.canCreate : undefined,
            limits: limits ? {
                memory: limits.memory ?? null, disk: limits.disk ?? null, cpu: limits.cpu ?? null, ports: limits.ports ?? null, servers: limits.servers ?? null,
            } : undefined,
        });
        if (!limits && b.tierId) await chooseTier(getUser(user.id)!, Number(b.tierId), { byHost: true });
        if (!limits && b.free) {
            run('DELETE FROM subscriptions WHERE user_id = ?', user.id);
            run('UPDATE users SET pool_kind = NULL WHERE id = ?', user.id);
        }
        //node classes ticked: given by the host (free)
        if (b.classes && typeof b.classes === 'object') {
            const u = getUser(user.id)!;
            for (const c of listClasses()) {
                if (!(String(c.id) in b.classes)) continue;
                const on = !!b.classes[c.id];
                const given = !!one('SELECT 1 FROM class_access WHERE user_id = ? AND group_id = ? AND source = \'host\'', u.id, c.id);
                if (on !== given) giveClass(u, c.id, on);
            }
        }
        ctx.admin.logAction(`Changed the hosting pool of ${vault.name}: ${JSON.stringify({ canCreate: b.canCreate, limits, tierId: b.tierId, classes: b.classes })}`);
        return ctx.send({ success: true });
    } catch (error) {
        if (error instanceof UserError) return ctx.send({ error: error.message });
        console.error(`Failed to change a pool: ${(error as Error).message}`);
        return ctx.send({ error: 'Could not save the pool.' });
    }
};

/**
 * POST /gmadmin/admins/email {name, email, checked}: the host sets an account's email, and can say it's checked
 * (the host knows it's theirs, so no link is needed; also where gmAdmin can't send email)
 */
export const adminEmailSet = async (ctx: AuthedCtx) => {
    if (!ctx.admin.hostCan('host.accounts')) return ctx.send({ error: 'Your roles don\'t let you change accounts.' });
    const b = (ctx.request.body ?? {}) as any;
    const vault = txCore.adminStore.getAdminByName(String(b.name ?? ''));
    if (!vault) return ctx.send({ error: 'Account not found.' });
    const user = findHostingUser(vault.name);
    if (!user) return ctx.send({ error: 'That account has no hosting account.' });
    const email = String(b.email ?? '').trim();
    if (!email) {
        run('UPDATE users SET email = ?, email_checked = 0 WHERE id = ?', `${user.username.toLowerCase()}@admins.gmadmin`, user.id);
        ctx.admin.logAction(`Removed the email of ${vault.name}.`);
        return ctx.send({ success: true });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200 || /@admins\.gmadmin$/i.test(email)) return ctx.send({ error: 'That isn\'t an email address.' });
    if (one('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?', email, user.id)) return ctx.send({ error: 'Another account has that email.' });
    const changed = email.toLowerCase() !== String(user.email).toLowerCase();
    const checked = b.checked === true ? 1 : b.checked === false ? 0 : changed ? 0 : (user as any).email_checked ? 1 : 0;
    run('UPDATE users SET email = ?, email_checked = ? WHERE id = ?', email, checked, user.id);
    ctx.admin.logAction(`Set the email of ${vault.name}${checked ? ' (checked by the host)' : ''}.`);
    return ctx.send({ success: true });
};
