import { useEffect } from 'react';
import { useLocation } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { CircleDollarSignIcon, XIcon } from 'lucide-react';
import { useMyAccount } from './TopBar';
import { useAdminPerms } from '@/hooks/auth';
import { cn } from '@/lib/utils';
import { HOST_PERMS, hostNavItems, isCurrent } from './navItems';
import { LockedNote, ServerSwitchCard, SideNavLink, useAppNav, useExtensionPages, useServerNav } from './SideNav';
import type { ServerIcon } from 'lucide-react';

type TopItem = { key: string, href: string, label: string, icon: typeof ServerIcon, host?: boolean };

function Heading({ children, host }: { children: React.ReactNode, host?: boolean }) {
    return <div className={cn('text-xs font-bold tracking-[.08em] px-3 pt-4 pb-1', host ? 'text-amber-300' : 'text-muted-foreground')}>{children}</div>;
}

/**
 * The menu on narrow screens: one list with the server switcher, this server's pages,
 * then the host area and the rest of gmAdmin
 */
export default function MobileMenu({ open, onClose, items }: { open: boolean, onClose: () => void, items: TopItem[] }) {
    const [path] = useLocation();
    const { hasPerm } = useAdminPerms();
    const { items: serverItems, current, locked } = useServerNav();
    const extensionPages = useExtensionPages();
    const acc = useMyAccount();
    const appNav = useAppNav(path);

    //closes with Escape, and when the page changes
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]);
    useEffect(() => { onClose(); }, [path]);
    if (!open) return null;

    return (
        <div role="dialog" aria-modal="true" aria-label="Menu" className="fixed inset-0 z-50 bg-background flex flex-col min-[861px]:hidden">
            <div className="flex items-center gap-3 px-4 py-2.5 border-b">
                <b className="flex-1 text-[17px]">Menu</b>
                <button type="button" aria-label="Close menu" onClick={onClose} className="inline-flex items-center justify-center size-11 rounded-lg border hover:bg-secondary/60">
                    <XIcon className="size-5" />
                </button>
            </div>
            <nav aria-label="Menu" className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-0.5">
                {appNav.appId ? <>
                    <ServerSwitchCard onPick={onClose} appId={appNav.appId} />
                    <Heading>THIS APP</Heading>
                    {appNav.items.map((item) => <SideNavLink key={item.href} item={item} path={path} onClick={onClose} big />)}
                </> : current && <>
                    <ServerSwitchCard onPick={onClose} />
                    <Heading>THIS SERVER</Heading>
                    {serverItems.map((item) => <SideNavLink key={item.href} item={item} path={path} onClick={onClose} big />)}
                    {!locked && extensionPages.map((item) => <SideNavLink key={item.href} item={item} path={path} onClick={onClose} big />)}
                    {locked && <LockedNote plan={locked.name} />}
                </>}
                <Heading>GMADMIN</Heading>
                {items.filter((i) => !i.host).map((i) => (
                    <SideNavLink key={i.key} item={{ href: i.href, label: i.key === 'servers' ? 'Home' : i.label, icon: i.icon }} path={path} onClick={onClose} big />
                ))}
                {acc.data?.hosting && acc.data.credits !== undefined && acc.data.credits !== null && (
                    <SideNavLink item={{ href: '/account/plans', label: `${acc.data.creditsName ? acc.data.creditsName[0].toUpperCase() + acc.data.creditsName.slice(1) : 'Credits'} · ${acc.data.credits.toLocaleString('en-US')}`, icon: CircleDollarSignIcon }}
                        path={path} onClick={onClose} big />
                )}
                {HOST_PERMS.some((p) => hasPerm(p)) && <>
                    <Heading host>HOST</Heading>
                    {hostNavItems.filter((item) => !item.perm || hasPerm(item.perm)).map((item) => (
                        <a
                            key={item.href}
                            href={item.href}
                            onClick={(e) => { e.preventDefault(); navigate(item.href); onClose(); }}
                            aria-current={isCurrent(item, path) ? 'page' : undefined}
                            className={cn(
                                'flex items-center gap-2.5 rounded-lg px-3 min-h-11 text-[15px] text-amber-300',
                                isCurrent(item, path) ? 'bg-amber-950 font-semibold' : 'hover:bg-amber-950/60',
                            )}
                        >
                            <item.icon className="size-[17px] shrink-0" />{item.label}
                        </a>
                    ))}
                </>}
            </nav>
        </div>
    );
}
