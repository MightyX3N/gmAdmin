import { useApi } from '@/pages/hosting/api';

export type Role = { id: number, name: string, color: string, perms: string[], system: 'owner' | 'admin' | 'user' | null, forNew: boolean, discordRole: string | null, wpRoles: string[], accounts: number };
export type RolesResp = {
    roles: Role[], perms: { id: string, group: string, label: string }[], colors: string[],
    discord: { guildId: string, tokenSet: boolean, roles: { id: string, name: string }[] | { error: string } | null },
    wordpress: { appId: string, url: string, name: string }[],
};
export const useRoles = () => useApi<RolesResp>('/hosting/roles');

export const ROLE_TONES: Record<string, string> = {
    grey: 'bg-zinc-700 text-zinc-200', blue: 'bg-blue-900 text-blue-200', green: 'bg-green-900 text-green-200',
    amber: 'bg-amber-950 text-amber-300', red: 'bg-red-900 text-red-200', pink: 'bg-pink-900 text-pink-200',
};
export const COLOR_NAME: Record<string, string> = { grey: 'Grey', blue: 'Blue', green: 'Green', amber: 'Amber', red: 'Red', pink: 'Pink' };
export function RoleTag({ name, color }: { name: string, color: string }) {
    return <span className={`inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full whitespace-nowrap ${ROLE_TONES[color] ?? ROLE_TONES.grey}`}>{name}</span>;
}
/** "Host area, all of it", "Players, bans and consoles on every server"… */
export const givesText = (r: Role, perms: RolesResp['perms']) => {
    if (r.system === 'owner') return 'Everything. Can\'t be removed.';
    const has = new Set(r.perms);
    const host = perms.filter((p) => p.group === 'Host area');
    const parts: string[] = [];
    if (host.every((p) => has.has(p.id)) || has.has('all_permissions')) parts.push('Host area, all of it');
    else {
        const h = host.filter((p) => has.has(p.id)).map((p) => p.label);
        if (h.length) parts.push(`Host area: ${h.join(', ')}`);
    }
    const every = perms.filter((p) => p.group === 'Every server' && has.has(p.id)).map((p) => p.label.toLowerCase());
    if (every.length) parts.push(`${every.join(', ').replace(/^./, (c) => c.toUpperCase())} on every server`);
    const own = perms.filter((p) => p.group === 'Their own' && has.has(p.id)).map((p) => p.label.toLowerCase());
    if (r.forNew) parts.push('Every new account');
    else if (own.length && !parts.length) parts.push(own.join(', ').replace(/^./, (c) => c.toUpperCase()));
    return parts.join(' · ') || 'Nothing yet';
};
