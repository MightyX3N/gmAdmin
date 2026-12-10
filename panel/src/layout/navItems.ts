import {
    ActivityIcon, BanIcon, BookOpenIcon, CpuIcon, FolderIcon, LockIcon, Gamepad2Icon, GlobeIcon, HistoryIcon, HomeIcon, PlugIcon,
    PuzzleIcon, SettingsIcon, ShieldIcon, ClockIcon, SquareCheckIcon, TerminalIcon, UsersIcon, TagIcon, CircleDollarSignIcon, GiftIcon, SparklesIcon, type LucideIcon,
} from 'lucide-react';

export type NavItem = {
    href: string;
    label: string;
    icon: LucideIcon;
    /** other paths that show this item as the current one */
    also?: string[];
    /** shown only to admins with this permission (or all permissions) */
    perm?: string;
    /** shown only to the host (admins with all permissions) */
    hostOnly?: boolean;
};

/** The pages of one game server, in the order of the side menu */
export const serverNavItems = (opts: { workshop: boolean, contentLabel: string | null, contentHref: string | null }): NavItem[] => {
    const items: NavItem[] = [
        { href: '/server', label: 'Dashboard', icon: HomeIcon, also: ['/'] },
        { href: '/server/console', label: 'Console', icon: TerminalIcon, perm: 'console.view' },
        { href: '/server/players', label: 'Players', icon: UsersIcon },
        { href: '/server/allowlist', label: 'Allowlist', icon: SquareCheckIcon },
        { href: '/server/bans', label: 'Bans', icon: BanIcon },
        { href: '/server/history', label: 'History', icon: HistoryIcon },
        { href: '/server/admins', label: 'Admins', icon: ShieldIcon },
        { href: '/server/address', label: 'Address', icon: GlobeIcon },
        { href: '/server/files', label: 'Files', icon: FolderIcon },
    ];
    if (opts.workshop) items.push({ href: '/server/workshop', label: 'Workshop & addons', icon: PuzzleIcon, also: ['/server/addons'] });
    if (opts.contentHref && opts.contentLabel) items.push({ href: opts.contentHref, label: opts.contentLabel, icon: PuzzleIcon });
    items.push({ href: '/server/settings', label: 'Settings', icon: SettingsIcon, also: ['/server/node', '/server/cfg-editor', '/server/server-log', '/settings'] });
    return items;
};

/** The pages of one app (/app/:id/...), in the order of the side menu; perm: the app permission it needs */
export const appNavItems = (id: string, perms: string[], isHost: boolean): NavItem[] => {
    const base = `/app/${id}`;
    const items: (NavItem & { appPerm?: string })[] = [
        { href: base, label: 'Dashboard', icon: HomeIcon },
        { href: `${base}/logs`, label: 'Logs', icon: TerminalIcon, appPerm: 'app.logs' },
        { href: `${base}/files`, label: 'Files', icon: FolderIcon, appPerm: 'app.files' },
        { href: `${base}/address`, label: 'Address', icon: GlobeIcon, appPerm: 'app.settings' },
        { href: `${base}/backups`, label: 'Backups & updates', icon: ClockIcon, appPerm: 'app.backups' },
        { href: `${base}/admins`, label: 'Admins', icon: ShieldIcon },
        { href: `${base}/settings`, label: 'Settings', icon: SettingsIcon, appPerm: 'app.settings' },
    ];
    return items.filter((i) => isHost || !i.appPerm || perms.includes(i.appPerm));
};

/** The host area: everything about the machines, games and accounts */
export const hostNavItems: NavItem[] = [
    { href: '/host', label: 'Overview', icon: ActivityIcon },
    { href: '/host/nodes', label: 'Nodes', icon: CpuIcon, also: ['/nodes'] },
    { href: '/host/library', label: 'Library', icon: Gamepad2Icon, also: ['/games', '/host/apps', '/host/import'] },
    { href: '/host/recipes', label: 'Recipes', icon: BookOpenIcon },
    { href: '/host/accounts', label: 'Accounts & hosting', icon: UsersIcon, also: ['/hosting'] },
    { href: '/host/pages', label: 'Website pages', icon: GlobeIcon },
    { href: '/host/plans', label: 'Plans', icon: TagIcon },
    { href: '/host/credits', label: 'Credits & payments', icon: CircleDollarSignIcon },
    { href: '/host/free', label: 'Free servers', icon: GiftIcon },
    { href: '/host/storage', label: 'Network folders', icon: FolderIcon },
    { href: '/host/shared', label: 'Shared folders', icon: LockIcon },
    { href: '/host/sharing', label: 'Sharing online', icon: GlobeIcon },
    { href: '/host/assistant', label: 'Assistant', icon: SparklesIcon },
    { href: '/host/extensions', label: 'Extensions', icon: PlugIcon, also: ['/plugins'] },
    { href: '/host/settings', label: 'Settings', icon: SettingsIcon, also: ['/system'] },
];

export type Area = 'home' | 'server' | 'host' | 'app';

/** Which part of gmAdmin a path belongs to: it decides the side menu and the look */
export const areaOf = (path: string): Area => {
    if (path === '/host' || path.startsWith('/host/') || path.startsWith('/nodes') || path.startsWith('/games')
        || path.startsWith('/hosting') || path === '/plugins' || path.startsWith('/system')
        || path === '/advanced') {
        return 'host';
    }
    if (path.startsWith('/app/')) return 'app';
    if (path === '/server' || path.startsWith('/server/') || path.startsWith('/plugin/') || path.startsWith('/settings')
        || ['/players', '/history', '/allowlist', '/admins', '/insights/player-drops', '/ban-identifiers'].some((p) => path.startsWith(p))) return 'server';
    return 'home';
};

/** true when the item is the page at this path */
export const isCurrent = (item: NavItem, path: string) => {
    const match = (p: string) => p === path || (p !== '/' && p !== '/server' && p !== '/host' && !/^\/app\/[^/]+$/.test(p) && path.startsWith(p + '/'));
    return match(item.href) || !!item.also?.some(match);
};
