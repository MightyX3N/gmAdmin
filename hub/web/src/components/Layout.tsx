import { useState } from "react";
import { Link, useLocation } from "wouter";
import {
    ActivityIcon, CpuIcon, GamepadIcon, LogOutIcon, MenuIcon, PlugIcon, ServerIcon, SettingsIcon, UserIcon, UsersIcon, XIcon,
} from "lucide-react";
import { LogoFullSquareGreen, LogoSquareGreen } from "@/components/Logos";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useAuth } from "../main";
import { buildText } from "./bits";

type NavItem = { href: string, label: string, icon: React.ReactNode, admin?: boolean };
const NAV: NavItem[] = [
    { href: '/', label: 'Servers', icon: <ServerIcon className="size-4" /> },
    { href: '/admin/users', label: 'Accounts', icon: <UsersIcon className="size-4" />, admin: true },
    { href: '/admin/nodes', label: 'Nodes', icon: <CpuIcon className="size-4" />, admin: true },
    { href: '/admin/games', label: 'Games', icon: <GamepadIcon className="size-4" />, admin: true },
    { href: '/admin/integrations', label: 'API & Webhooks', icon: <PlugIcon className="size-4" />, admin: true },
    { href: '/admin/activity', label: 'Activity', icon: <ActivityIcon className="size-4" />, admin: true },
    { href: '/admin/settings', label: 'Settings', icon: <SettingsIcon className="size-4" />, admin: true },
];

const isActive = (href: string, location: string) => href === '/'
    ? location === '/' || location.startsWith('/servers')
    : location.startsWith(href);

export default function Layout({ children }: { children: React.ReactNode }) {
    const { user, logout, hubName, build } = useAuth();
    const [location] = useLocation();
    const [menuOpen, setMenuOpen] = useState(false);
    const items = NAV.filter((n) => !n.admin || user?.isAdmin);

    return (
        <div className="min-h-screen flex flex-col bg-background text-foreground">
            <header className="sticky top-0 z-20 border-b bg-card text-card-foreground shadow-lg md:shadow-sm">
                <div className="h-14 px-2 lg:px-4 w-full max-w-[1600px] mx-auto flex items-center gap-4">
                    <Link href="/" className="flex items-center gap-3 shrink-0">
                        <LogoFullSquareGreen className="h-8 hidden sm:block hover:brightness-110" />
                        <LogoSquareGreen className="h-8 w-8 sm:hidden" />
                        <span className="hidden md:block text-sm font-medium text-muted-foreground border-l pl-3 truncate max-w-48">{hubName}</span>
                    </Link>
                    <nav className="hidden lg:flex items-center gap-1 grow">
                        {items.map((item) => (
                            <Link
                                key={item.href}
                                href={item.href}
                                className={cn(
                                    "flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium transition-colors",
                                    isActive(item.href, location) ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-secondary/50",
                                )}
                            >
                                {item.icon}{item.label}
                            </Link>
                        ))}
                    </nav>
                    <div className="grow lg:hidden" />
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="ghost" className="gap-2 px-2">
                                <span className="size-8 rounded-md bg-accent text-accent-foreground flex items-center justify-center font-semibold uppercase">
                                    {user?.username.slice(0, 2)}
                                </span>
                                <span className="hidden sm:block max-w-32 truncate">{user?.username}</span>
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-64">
                            <DropdownMenuLabel className="truncate">{user?.email}</DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem asChild>
                                <Link href="/account"><UserIcon className="size-4 mr-2" /> Account</Link>
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={logout}>
                                <LogOutIcon className="size-4 mr-2" /> Log out
                            </DropdownMenuItem>
                            {build && (
                                <>
                                    <DropdownMenuSeparator />
                                    <div className="px-2 py-1.5 text-xs text-muted-foreground" data-testid="hub-build">gmAdmin Hub {buildText(build)}</div>
                                </>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMenuOpen((o) => !o)} aria-label="Menu">
                        {menuOpen ? <XIcon className="size-5" /> : <MenuIcon className="size-5" />}
                    </Button>
                </div>
                {menuOpen && (
                    <nav className="lg:hidden border-t px-2 py-2 grid gap-1">
                        {items.map((item) => (
                            <Link
                                key={item.href}
                                href={item.href}
                                onClick={() => setMenuOpen(false)}
                                className={cn(
                                    "flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium",
                                    isActive(item.href, location) ? "bg-secondary" : "text-muted-foreground hover:bg-secondary/50",
                                )}
                            >
                                {item.icon}{item.label}
                            </Link>
                        ))}
                    </nav>
                )}
            </header>
            <main className="w-full max-w-[1600px] mx-auto px-3 lg:px-4 py-5 grow">
                {children}
            </main>
        </div>
    );
}

export function PageTitle({ title, icon, children }: { title: string, icon?: React.ReactNode, children?: React.ReactNode }) {
    return (
        <div className="flex flex-wrap items-center gap-3 mb-5">
            <h1 className="text-2xl font-semibold flex items-center gap-2 mr-auto [&>svg]:size-6 [&>svg]:text-muted-foreground">
                {icon}{title}
            </h1>
            {children}
        </div>
    );
}
