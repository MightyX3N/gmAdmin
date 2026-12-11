/**
 * Roles in step elsewhere: a role given in gmAdmin gives its Discord role (the host's Discord server, through a bot
 * the host adds) and its WordPress roles (on WordPress host servers set up with "Roles in step"), and taking it takes
 * them away. The Discord bot token is kept like a password: it is never sent back to the panel.
 */
import crypto from 'node:crypto';
import consoleFactory from '@lib/console';
import { all, getSetting, one, setSetting } from './db';
import { UserError, type UserRow } from './servers';
import type { RoleRow } from './roles';
const console = consoleFactory('Hosting:RoleSync');

const DISCORD = 'https://discord.com/api/v10';

//MARK: Discord
export const discordRolesSettings = () => ({ guildId: getSetting('roles_discord_guild'), tokenSet: !!getSetting('roles_discord_token') });
export const saveDiscordRolesSettings = (input: any) => {
    if (input?.guildId !== undefined) {
        const g = String(input.guildId ?? '').replace(/\D/g, '');
        if (g && g.length < 15) throw new UserError('The Discord server ID is a long number (Server Settings → Widget, or right click → Copy Server ID).');
        setSetting('roles_discord_guild', g);
    }
    if (input?.token !== undefined && input.token !== null) setSetting('roles_discord_token', String(input.token).trim().slice(0, 200));
    return discordRolesSettings();
};
const discordCall = async (method: string, path: string) => {
    const token = getSetting('roles_discord_token');
    if (!token) throw new UserError('Add the Discord bot for roles first (Host area → Roles).');
    const res = await fetch(DISCORD + path, { method, headers: { Authorization: `Bot ${token}`, 'X-Audit-Log-Reason': 'gmAdmin roles' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok && res.status !== 204) {
        const t = await res.text().catch(() => '');
        throw new UserError(`Discord said ${res.status}${t ? `: ${t.slice(0, 200)}` : ''}`);
    }
    return res.status === 204 ? null : res.json();
};
/** The roles of the host's Discord server, for the role editor */
export const discordGuildRoles = async () => {
    const guild = getSetting('roles_discord_guild');
    if (!guild || !getSetting('roles_discord_token')) return null;
    const roles = await discordCall('GET', `/guilds/${guild}/roles`) as { id: string, name: string, managed: boolean, position: number }[];
    return roles.filter((r) => r.name !== '@everyone' && !r.managed).sort((a, b) => b.position - a.position).map((r) => ({ id: r.id, name: r.name }));
};
/** The Discord user an account is linked to (its gmAdmin login's Discord) */
const discordIdOf = (u: UserRow) => {
    const admin = txCore.adminStore.getAdminByName(u.username) as any;
    const ident = admin?.providers?.discord?.identifier as string | undefined;
    return ident?.startsWith('discord:') ? ident.slice(8) : null;
};

//MARK: WordPress
export type WpSite = { appId: string, url: string, secret: string };
export const wpSites = (): WpSite[] => { try { return JSON.parse(getSetting('wp_sites', '[]')); } catch { return []; } };
export const saveWpSite = (site: WpSite) => setSetting('wp_sites', JSON.stringify([...wpSites().filter((s) => s.appId !== site.appId), site]));
export const dropWpSite = (appId: string) => setSetting('wp_sites', JSON.stringify(wpSites().filter((s) => s.appId !== appId)));
/** The WordPress roles an account has from its gmAdmin roles */
export const wpRolesOf = (userId: number) => {
    const out = new Set<string>();
    for (const r of all<{ wp_roles: string }>('SELECT r.wp_roles FROM roles r JOIN user_roles ur ON ur.role_id = r.id WHERE ur.user_id = ?', userId)) {
        try { for (const x of JSON.parse(r.wp_roles || '[]')) out.add(String(x)); } catch { }
    }
    return [...out];
};
/** Tells a WordPress site (gmAdmin's plugin there) an account's roles now; signed with the site's secret */
const pushWp = async (site: WpSite, u: UserRow) => {
    const { siteEmailOf } = await import('./oidc');
    const body = JSON.stringify({ user: { uuid: u.uuid, username: u.username, email: siteEmailOf(u).email }, roles: wpRolesOf(u.id), managed: managedWpRoles() });
    const sig = 'sha256=' + crypto.createHmac('sha256', site.secret).update(body).digest('hex');
    const res = await fetch(`${site.url.replace(/\/$/, '')}/?rest_route=/gmadmin/v1/roles`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GmAdmin-Signature': sig }, body, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`WordPress said ${res.status}`);
};
/** Every WordPress role some gmAdmin role gives: only these are given or taken on the site (others stay as they are) */
export const managedWpRoles = () => {
    const out = new Set<string>();
    for (const r of all<{ wp_roles: string }>('SELECT wp_roles FROM roles')) {
        try { for (const x of JSON.parse(r.wp_roles || '[]')) out.add(String(x)); } catch { }
    }
    return [...out];
};

/** A role was given or taken: Discord and WordPress follow */
export const syncRole = async (u: UserRow, role: RoleRow, how: 'given' | 'taken') => {
    const guild = getSetting('roles_discord_guild');
    const did = discordIdOf(u);
    if (role.discord_role && guild && did) {
        await discordCall(how === 'given' ? 'PUT' : 'DELETE', `/guilds/${guild}/members/${did}/roles/${role.discord_role}`)
            .catch((error) => console.warn(`Discord role for ${u.username}: ${(error as Error).message}`));
    }
    for (const site of wpSites()) await pushWp(site, u).catch((error) => console.warn(`WordPress roles for ${u.username} (${site.url}): ${(error as Error).message}`));
};
/** Everyone's roles again on one WordPress site (when it is connected) */
export const pushAllWp = async (site: WpSite) => {
    for (const u of all<UserRow>('SELECT u.* FROM users u WHERE EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id)')) {
        await pushWp(site, u).catch(() => { });
    }
};
export const userByUuid = (uuid: string) => one<UserRow>('SELECT * FROM users WHERE uuid = ?', uuid);
