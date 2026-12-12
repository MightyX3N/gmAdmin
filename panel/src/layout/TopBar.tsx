import { getCurrentServerId } from '@/lib/currentServer';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { CircleDollarSignIcon, KeyRoundIcon, LifeBuoyIcon, LogOutIcon, MenuIcon, MoonIcon, PlusIcon, ServerIcon, ShieldIcon, SparklesIcon, SunIcon, UsersIcon, LayersIcon, ShoppingCartIcon } from 'lucide-react';
import { useSetAtom } from 'jotai';
import { assistantOpenAtom, useAssistantInfo } from '@/pages/assistant/AssistantPanel';
import { useApi } from '@/pages/hosting/api';
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Avatar from '@/components/Avatar';
import { useAdminPerms, useAuth } from '@/hooks/auth';
import { HOST_PERMS, hostNavItems } from './navItems';
import { useTheme } from '@/hooks/theme';
import { useAccountModal } from '@/hooks/dialogs';
import { openExternalLink } from '@/lib/navigation';
import { setSupportInfo, supportLink, type SupportInfo } from '@/lib/support';
import { cn } from '@/lib/utils';
import { areaOf, type Area } from './navItems';
import MobileMenu from './MobileMenu';
import { useServersList } from '@/pages/gmadmin/ServersPage';

/** gmAdmin's name, links to Home */
export function Wordmark({ onClick }: { onClick?: () => void }) {
    return (
        <a
            href="/"
            aria-label="gmAdmin home"
            onClick={(e) => { e.preventDefault(); navigate('/'); onClick?.(); }}
            className="flex items-center gap-2.5 font-bold text-lg shrink-0"
        >
            <span className="bg-blue-600 text-white rounded-[7px] px-[7px] py-[3px] text-[15px] leading-tight">gm</span>
            Admin
        </a>
    );
}

type TopItem = { key: string, href: string, label: string, icon: typeof ServerIcon, host?: boolean };

function TopLink({ item, active }: { item: TopItem, active: boolean }) {
    const Icon = item.icon;
    return (
        <a
            href={item.href}
            onClick={(e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); navigate(item.href); }}
            aria-current={active ? 'page' : undefined}
            className={cn(
                'inline-flex items-center gap-2 min-h-10 px-3 rounded-lg text-sm transition-colors',
                item.host
                    ? (active ? 'bg-amber-950 text-amber-300 font-semibold' : 'text-amber-300 hover:bg-amber-950/60')
                    : (active ? 'bg-secondary text-foreground font-semibold' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'),
            )}
        >
            <Icon className="size-4" />{item.label}
        </a>
    );
}

/** The account's own hosting info: its credits (only with hosting on) */
export const useMyAccount = () => {
    const swr = useApi<{ hosting: boolean, credits?: number | null, creditsName?: string, shop?: boolean, support?: SupportInfo }>('/gmadmin/account', { refreshInterval: 30_000 });
    setSupportInfo(swr.data?.support);
    return swr;
};

/** The account's credits wallet (when the host uses credits), links to Plans & billing */
function CreditsPill() {
    const acc = useMyAccount();
    if (!acc.data?.hosting || acc.data.credits === undefined || acc.data.credits === null) return null;
    return (
        <a href="/account/plans" onClick={(e) => { e.preventDefault(); navigate('/account/plans'); }}
            aria-label={`${acc.data.credits} ${acc.data.creditsName ?? 'credits'}, Plans & billing`}
            className="hidden min-[400px]:inline-flex items-center gap-1.5 min-h-10 px-3 rounded-lg border text-sm font-semibold hover:bg-secondary/60">
            <CircleDollarSignIcon className="size-4 text-green-300" />{acc.data.credits.toLocaleString('en-US')}
        </a>
    );
}

/** Opens the assistant (when the host turned it on for this account) */
function AskButton() {
    const info = useAssistantInfo();
    const setOpen = useSetAtom(assistantOpenAtom);
    if (!info.data?.allowed) return null;
    return (
        <button type="button" aria-label="Ask the assistant" onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1.5 min-h-10 px-3 rounded-lg border text-sm font-semibold hover:bg-secondary/60">
            <SparklesIcon className="size-4 text-violet-300" /><span className="hidden min-[861px]:inline">Ask</span>
        </button>
    );
}

function AccountMenu() {
    const { authData, logout } = useAuth();
    const acc = useMyAccount();
    const { theme, setTheme } = useTheme();
    const { setAccountModalOpen } = useAccountModal();
    if (!authData) return null;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger aria-label="Your account" className="flex items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="hidden min-[861px]:block text-sm text-muted-foreground max-w-40 truncate">{authData.name}</span>
                <Avatar className="size-10 rounded-lg text-xl" username={authData.name} profilePicture={authData.profilePicture} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem className="cursor-pointer" onClick={() => setAccountModalOpen(true)}>
                    <KeyRoundIcon className="mr-2 size-4" />Your account
                </DropdownMenuItem>
                {acc.data?.hosting && <>
                    <DropdownMenuItem className="cursor-pointer" onClick={() => navigate('/account/pools')}>
                        <LayersIcon className="mr-2 size-4" />Your pools
                    </DropdownMenuItem>
                    <DropdownMenuItem className="cursor-pointer" onClick={() => navigate('/account/plans')}>
                        <CircleDollarSignIcon className="mr-2 size-4" />Plans & billing
                    </DropdownMenuItem>
                    {acc.data.shop && (
                        <DropdownMenuItem className="cursor-pointer" onClick={() => navigate('/shop')}>
                            <ShoppingCartIcon className="mr-2 size-4" />Shop
                        </DropdownMenuItem>
                    )}
                    <DropdownMenuItem className="cursor-pointer" onClick={() => navigate('/account/shared')}>
                        <UsersIcon className="mr-2 size-4" />Shared with others
                    </DropdownMenuItem>
                </>}
                {window.txConsts.isWebInterface && (
                    <DropdownMenuItem className="cursor-pointer" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
                        {/* what clicking does: switch to the other one */}
                        {theme === 'light' ? <MoonIcon className="mr-2 size-4" /> : <SunIcon className="mr-2 size-4" />}
                        {theme === 'light' ? 'Dark mode' : 'Light mode'}
                    </DropdownMenuItem>
                )}
                {acc.data?.support && supportLink() && (
                    <DropdownMenuItem className="cursor-pointer" onClick={() => openExternalLink(supportLink()!)}>
                        <LifeBuoyIcon className="mr-2 size-4" />Support
                    </DropdownMenuItem>
                )}
                {window.txConsts.isWebInterface && <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="cursor-pointer" onClick={() => logout()}>
                        <LogOutIcon className="mr-2 size-4" />Log out
                    </DropdownMenuItem>
                </>}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** The menu on top of every screen; under 860px wide its links fold into the menu button */
export function TopBar() {
    const [path] = useLocation();
    const area: Area = areaOf(path);
    const { hasPerm } = useAdminPerms();
    const isHost = HOST_PERMS.some((p) => hasPerm(p));
    const serversSwr = useServersList(10_000);
    const [menuOpen, setMenuOpen] = useState(false);

    const items: TopItem[] = [{ key: 'servers', href: '/', label: 'Servers', icon: ServerIcon }];
    if (serversSwr.data?.canCreate) items.push({ key: 'add', href: '/servers/new', label: 'Add server', icon: PlusIcon });
    //the first part of the host area its roles give (full hosts: the Overview)
    const hostHome = hostNavItems.find((i) => !i.perm || hasPerm(i.perm))?.href ?? '/host';
    if (isHost) items.push({ key: 'host', href: hostHome, label: 'Host area', icon: ShieldIcon, host: true });
    //a host server's own pages belong to Host area (it isn't one of the account's servers)
    const appId = /^\/app\/([^/]+)/.exec(path)?.[1];
    const onServerPage = path === '/server' || path.startsWith('/server/');
    const shown = appId ? serversSwr.data?.apps?.find((a) => a.appId === appId) : onServerPage ? serversSwr.data?.servers.find((s) => s.id === getCurrentServerId()) : undefined;
    const onHostServer = !!shown?.hostServer && shown.inLists === false;
    const activeKey = area === 'host' || onHostServer ? 'host' : path.startsWith('/servers/new') ? 'add' : 'servers';

    return <>
        <header className="sticky top-0 z-30 bg-card border-b">
            <div className="flex items-center gap-3 px-4 min-[861px]:px-6 h-16 max-w-[1920px] mx-auto">
                <Wordmark />
                <nav aria-label="Main menu" className="hidden min-[861px]:flex items-center gap-1 flex-1 ml-3">
                    {items.map((i) => <TopLink key={i.key} item={i} active={activeKey === i.key} />)}
                </nav>
                <div className="flex-1 min-[861px]:hidden" />
                <AskButton />
                <CreditsPill />
                <AccountMenu />
                <button
                    type="button"
                    aria-label="Menu"
                    onClick={() => setMenuOpen(true)}
                    className="min-[861px]:hidden inline-flex items-center justify-center size-11 rounded-lg border hover:bg-secondary/60"
                >
                    <MenuIcon className="size-5" />
                </button>
            </div>
            {area === 'host' && (
                <div className="bg-amber-950 border-t border-amber-800 text-amber-200 text-[13px] px-4 min-[861px]:px-6 py-2 flex items-center gap-2 flex-wrap">
                    <ShieldIcon className="size-[15px] text-amber-300" />
                    <b>Host area</b>
                    <span>Changes here affect every server and every account.</span>
                </div>
            )}
        </header>
        <MobileMenu open={menuOpen} onClose={() => setMenuOpen(false)} items={items} />
    </>;
}
