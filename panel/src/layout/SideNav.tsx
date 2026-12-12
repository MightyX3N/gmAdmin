import { useLocation } from 'wouter';
import { ChevronLeftIcon, ChevronsUpDownIcon, CheckIcon, ListIcon, LockIcon, PlusIcon, PuzzleIcon } from 'lucide-react';
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useAdminPerms } from '@/hooks/auth';
import { getCurrentServerId, switchServer } from '@/lib/currentServer';
import { navigate } from 'wouter/use-browser-location';
import { inLists, ServerStateBadge, useServersList } from '@/pages/gmadmin/ServersPage';
import { useGmGet } from '@/pages/gmadmin/api';
import { appNavItems, hostNavItems, isCurrent, serverNavItems, type NavItem } from './navItems';
import { useApp } from '@/pages/apps/appsApi';
import { useEffect } from 'react';

type GameCapsResp = { current: string, adapters: { id: string, capabilities: Record<string, boolean> }[] };
type ContentInfo = { kinds: { id: string, label: string }[] };

/** The current server's pages, with what its game supports */
export const useServerNav = () => {
    const { hasPerm } = useAdminPerms();
    const gameSwr = useGmGet<GameCapsResp>('/gmadmin/game', 60_000);
    const caps = gameSwr.data?.adapters.find((a) => a.id === gameSwr.data?.current)?.capabilities;
    const serversSwr = useServersList(10_000);
    const current = serversSwr.data?.servers.find((s) => s.id === getCurrentServerId());
    const onNode = current?.runner === 'wings';
    const contentSwr = useGmGet<ContentInfo>(onNode ? '/gmadmin/content' : null, 60_000);
    const kind = onNode ? contentSwr.data?.kinds?.[0] : undefined;
    //a locked tier (like the free one): only these pages, for everyone but the host
    const locked = !!current?.plan?.locked && !hasPerm('all_permissions');
    const LOCKED_PAGES = ['/server', '/server/players', '/server/allowlist', '/server/bans', '/server/admins'];
    const items = serverNavItems({
        workshop: caps?.workshop === true,
        contentLabel: kind?.label ?? null,
        contentHref: kind ? `/server/${kind.id}` : null,
        //servers in a pool: their databases on the pool's SQL server
        databases: !!(current?.plan as any)?.poolId,
    }).filter((i) => (!i.perm || hasPerm(i.perm)) && (!locked || LOCKED_PAGES.includes(i.href)));
    return { items, current, locked: locked ? current!.plan! : null };
};

/** One link of a side menu */
export function SideNavLink({ item, path, onClick, big }: { item: NavItem, path: string, onClick?: () => void, big?: boolean }) {
    const on = isCurrent(item, path);
    const Icon = item.icon;
    return (
        <a
            href={item.href}
            onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.button === 1) return;
                e.preventDefault();
                navigate(item.href);
                onClick?.();
            }}
            aria-current={on ? 'page' : undefined}
            className={cn(
                'flex items-center gap-2.5 rounded-lg px-3 text-sm transition-colors',
                big ? 'min-h-11 text-[15px]' : 'min-h-10',
                on ? 'bg-secondary text-foreground font-semibold' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
            )}
        >
            <Icon className="size-[17px] shrink-0" />
            <span className="truncate">{item.label}</span>
        </a>
    );
}

/** The card at the top of a server's menu: its name and game, and switching to another server */
export function ServerSwitchCard({ onPick, appId }: { onPick?: () => void, appId?: string }) {
    const swr = useServersList(10_000);
    const servers = swr.data?.servers ?? [];
    const apps = swr.data?.apps ?? [];
    //on an app's pages, the app is the current one
    const currentId = appId ? `app-${appId}` : getCurrentServerId();
    const current = appId ? apps.find((a) => a.appId === appId) : servers.find((s) => s.id === currentId);
    const subtitle = current && 'kindName' in current ? `${current.kindName} · app` : current?.game ?? '';
    //a host server isn't one of the account's servers: no switcher, the card goes back to Host servers
    if (current?.hostServer && current.inLists === false) {
        return (
            <a
                href="/host/servers"
                onClick={(e) => { if (e.ctrlKey || e.metaKey || e.button === 1) return; e.preventDefault(); onPick?.(); navigate('/host/servers'); }}
                data-testid="host-server-back"
                className="w-full flex items-center gap-2.5 rounded-xl border border-amber-800 bg-card px-3 py-2.5 text-left hover:bg-secondary/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <ChevronLeftIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="grow min-w-0">
                    <div className="font-semibold text-sm truncate">Host servers</div>
                    <div className="text-xs text-amber-300 truncate">{current.name}{subtitle ? ` · ${subtitle.replace(' · app', '')}` : ''}</div>
                </div>
            </a>
        );
    }
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    aria-label="Switch server"
                    data-testid="server-switcher"
                    className="w-full flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 text-left hover:bg-secondary/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <div className="grow min-w-0">
                        <div className="font-semibold text-sm truncate">{current?.name ?? (swr.data && !servers.length && !apps.length ? 'No servers yet' : '…')}</div>
                        <div className="text-xs text-muted-foreground truncate">{subtitle}</div>
                    </div>
                    <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[--radix-dropdown-menu-trigger-width] min-w-64">
                <DropdownMenuLabel>Servers</DropdownMenuLabel>
                {inLists(servers).map((srv) => (
                    <DropdownMenuItem key={srv.id} className="gap-2 cursor-pointer" onSelect={() => { onPick?.(); if (srv.id !== currentId) switchServer(srv.id); }}>
                        <CheckIcon className={srv.id === currentId ? 'size-4' : 'size-4 invisible'} />
                        <span className="grow truncate">{srv.name}</span>
                        <ServerStateBadge server={srv} />
                    </DropdownMenuItem>
                ))}
                {inLists(apps).map((app) => (
                    <DropdownMenuItem key={app.id} className="gap-2 cursor-pointer" onSelect={() => { onPick?.(); navigate(`/app/${app.appId}`); }}>
                        <CheckIcon className={app.id === currentId ? 'size-4' : 'size-4 invisible'} />
                        <span className="grow truncate">{app.name}</span>
                        <span className="text-xs text-muted-foreground">App</span>
                    </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="gap-2 cursor-pointer" onSelect={() => { onPick?.(); navigate('/'); }}>
                    <ListIcon className="size-4" /> All servers
                </DropdownMenuItem>
                {swr.data?.canCreate && (
                    <DropdownMenuItem className="gap-2 cursor-pointer" onSelect={() => { onPick?.(); navigate('/servers/new'); }}>
                        <PlusIcon className="size-4" /> Add server
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

type ExtensionsResp = { installed?: { id: string, loaded: boolean, pages: { id: string, title: string, permission?: string, place?: string }[] }[] };

/** Pages that extensions add to every server */
export const useExtensionPages = (): NavItem[] => {
    const { hasPerm } = useAdminPerms();
    const swr = useGmGet<ExtensionsResp>('/gmadmin/plugins');
    useEffect(() => {
        const refresh = () => swr.mutate();
        window.addEventListener('gmadmin:pluginsChanged', refresh);
        return () => window.removeEventListener('gmadmin:pluginsChanged', refresh);
    }, []);
    return (swr.data?.installed ?? [])
        .filter((p) => p.loaded)
        .flatMap((p) => p.pages
            .filter((page) => (!page.permission || hasPerm(page.permission)) && page.place !== 'credits')
            .map((page) => ({ href: `/plugin/${p.id}/${page.id}`, label: page.title, icon: PuzzleIcon })));
};

/** Left menu of a server's pages (hidden on narrow screens: the menu button has them) */
export function ServerNav() {
    const [path] = useLocation();
    const { items, locked } = useServerNav();
    const extensionPages = useExtensionPages();
    return (
        <nav aria-label="This server" className="hidden min-[861px]:flex flex-col gap-0.5 w-[248px] shrink-0 py-5 px-3">
            <div className="mb-2.5"><ServerSwitchCard /></div>
            {items.map((item) => <SideNavLink key={item.href} item={item} path={path} />)}
            {!locked && extensionPages.map((item) => <SideNavLink key={item.href} item={item} path={path} />)}
            {locked && <LockedNote plan={locked.name} />}
        </nav>
    );
}

/** The pages of the app at this path (/app/:id/...) */
export const useAppNav = (path: string) => {
    const appId = /^\/app\/([^/]+)/.exec(path)?.[1] ?? '';
    const swr = useApp(appId, 15_000);
    const items = appId && swr.data ? appNavItems(appId, swr.data.gm.perms, swr.data.gm.isHost, { players: swr.data.gm.playersOn, databases: !!swr.data.gm.pool && !swr.data.gm.hostOwned }) : [];
    return { appId, items, locked: swr.data?.gm.plan?.locked ? swr.data.gm.plan : null };
};

/** Left menu of an app's pages */
export function AppNav() {
    const [path] = useLocation();
    const { appId, items } = useAppNav(path);
    return (
        <nav aria-label="This app" className="hidden min-[861px]:flex flex-col gap-0.5 w-[248px] shrink-0 py-5 px-3">
            <div className="mb-2.5"><ServerSwitchCard appId={appId} /></div>
            {items.map((item) => <SideNavLink key={item.href} item={item} path={path} />)}
        </nav>
    );
}

/** Under the menu of a server on a locked tier: what it doesn't have */
export function LockedNote({ plan }: { plan: string }) {
    return (
        <div className="text-xs text-muted-foreground p-3 flex gap-1.5">
            <LockIcon className="size-3.5 shrink-0 mt-px" /><span>Console, Files, plugins and Settings aren't part of {plan}.</span>
        </div>
    );
}

/** Left menu of the host area */
export function HostNav() {
    const [path] = useLocation();
    const { hasPerm } = useAdminPerms();
    return (
        <nav aria-label="Host area" className="hidden min-[861px]:flex flex-col gap-0.5 w-[248px] shrink-0 py-5 px-3">
            <div className="text-xs font-bold tracking-[.08em] text-amber-300 px-3 pb-2">HOST</div>
            {hostNavItems.filter((item) => !item.perm || hasPerm(item.perm)).map((item) => <SideNavLink key={item.href} item={item} path={path} />)}
        </nav>
    );
}
