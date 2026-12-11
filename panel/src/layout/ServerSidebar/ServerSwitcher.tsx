import { CheckIcon, ChevronsUpDownIcon, ListIcon, PlusIcon } from "lucide-react";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { serverNameAtom } from "@/hooks/status";
import { getCurrentServerId, switchServer } from "@/lib/currentServer";
import { navigate } from "wouter/use-browser-location";
import { api } from "@/pages/hosting/api";
import { inLists, ServerStateBadge, useServersList } from "@/pages/gmadmin/ServersPage";

/**
 * Which server the panel shows, and switching to another one
 */
export default function ServerSwitcher() {
    const swr = useServersList(10_000);
    const serverName = useAtomValue(serverNameAtom);
    const current = getCurrentServerId();
    const servers = swr.data?.servers ?? [];
    const currentInfo = servers.find((s) => s.id === current);

    //this admin has no access to the server this tab was on: go to one they have, or to the server list
    useEffect(() => {
        if (!swr.data || currentInfo) return;
        const path = window.location.pathname;
        const onServerPage = path === '/' || path.startsWith('/server/');
        if (servers.length) switchServer(servers[0].id, path);
        //no servers: pages about one server make no sense, the rest (setup, nodes, admins...) stay usable.
        //A new gmAdmin goes to its setup screen.
        else if (onServerPage) {
            api<{ show: boolean }>('GET', '/gmadmin/welcome')
                .then((d) => navigate(d?.show ? '/welcome' : '/servers'))
                .catch(() => navigate('/servers'));
        }
    }, [swr.data, currentInfo]);

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    className="w-full flex items-center gap-2 rounded-md border px-3 py-2 text-left hover:bg-secondary/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="server-switcher"
                >
                    <div className="grow min-w-0">
                        <div className="text-xs text-muted-foreground">Server</div>
                        <div className="font-semibold truncate">{currentInfo?.name ?? (swr.data && !servers.length ? 'No servers yet' : serverName)}</div>
                    </div>
                    <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-[--radix-dropdown-menu-trigger-width] min-w-64">
                <DropdownMenuLabel>Servers</DropdownMenuLabel>
                {inLists(servers).map((srv) => (
                    <DropdownMenuItem
                        key={srv.id}
                        className="gap-2 cursor-pointer"
                        onSelect={() => srv.id !== current && switchServer(srv.id)}
                    >
                        <CheckIcon className={srv.id === current ? 'size-4' : 'size-4 invisible'} />
                        <span className="grow truncate">{srv.name}</span>
                        <ServerStateBadge server={srv} />
                    </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="gap-2 cursor-pointer" onSelect={() => navigate('/servers')}>
                    <ListIcon className="size-4" /> All servers
                </DropdownMenuItem>
                {swr.data?.canManage && (
                    <DropdownMenuItem className="gap-2 cursor-pointer" onSelect={() => navigate('/servers')}>
                        <PlusIcon className="size-4" /> Add a server
                    </DropdownMenuItem>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
