import { useState } from "react";
import { Loader2Icon, PlusIcon, ServerIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useOpenConfirmDialog } from "@/hooks/dialogs";
import { cn } from "@/lib/utils";
import { getCurrentServerId, switchServer } from "@/lib/currentServer";
import { useGmGet, useGmPost } from "./api";

export type ServerSummary = {
    id: string;
    name: string;
    runner: 'local' | 'wings';
    game: string | null;
    configured: boolean;
    running: boolean;
    health: 'OFFLINE' | 'ONLINE' | 'PARTIAL';
    players: number;
};
export type ServersResp = {
    servers: ServerSummary[];
    current: string;
    canManage: boolean;
};

export const useServersList = (refresh = 5000) => useGmGet<ServersResp>('/gmadmin/servers', refresh);

/** "Online", "Starting", "Stopped", "Not set up" with matching colors */
export function ServerStateBadge({ server, className }: { server: ServerSummary, className?: string }) {
    const [text, color] = !server.configured
        ? ['Not set up', 'bg-muted text-muted-foreground']
        : !server.running
            ? ['Stopped', 'bg-secondary text-secondary-foreground']
            : server.health === 'ONLINE'
                ? ['Online', 'bg-success text-success-foreground']
                : server.health === 'PARTIAL'
                    ? ['Starting', 'bg-warning text-warning-foreground']
                    : ['Offline', 'bg-destructive text-destructive-foreground'];
    return (
        <span className={cn('rounded-sm text-xs font-semibold px-1.5 py-0.5 tracking-wide whitespace-nowrap', color, className)}>
            {text}
        </span>
    );
}

/**
 * All game servers in this gmAdmin (like a hosting panel's server list)
 */
export default function ServersPage() {
    const swr = useServersList();
    const post = useGmPost();
    const openConfirmDialog = useOpenConfirmDialog();
    const [busy, setBusy] = useState(false);
    const current = getCurrentServerId();

    const addServer = async () => {
        setBusy(true);
        const out = await post<{ id: string }>('/gmadmin/servers/add', {});
        setBusy(false);
        //a new server starts with its setup, like the first one did
        if (out?.id) switchServer(out.id, '/server/setup');
    };
    const removeServer = (srv: ServerSummary) => {
        openConfirmDialog({
            title: `Remove "${srv.name}"?`,
            message: <>The server is stopped and taken out of gmAdmin. Its gmAdmin data folder is kept (renamed), and the game files are not touched.</>,
            confirmBtnVariant: 'destructive',
            onConfirm: async () => {
                const out = await post(`/gmadmin/servers/${srv.id}/remove`, {}, `Removed ${srv.name}`);
                if (out) {
                    if (srv.id === current) switchServer('main', '/servers');
                    else swr.mutate();
                }
            },
        });
    };

    const servers = swr.data?.servers ?? [];
    return (
        <div className="w-full max-w-screen-lg mx-auto px-2 md:px-0 mb-10">
            <PageHeader title="Servers" icon={<ServerIcon />} />
            <div className="flex flex-wrap items-center gap-3 mb-4">
                <p className="text-sm text-muted-foreground grow basis-64">
                    Every game server this gmAdmin runs. Pick one to manage it; the menu and pages then show that server.
                </p>
                {swr.data?.canManage && (
                    <Button size="sm" onClick={addServer} disabled={busy}>
                        {busy ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <PlusIcon className="size-4 mr-2" />}
                        Add server
                    </Button>
                )}
            </div>
            {swr.isLoading && !swr.data ? (
                <div className="flex justify-center py-10"><Loader2Icon className="size-6 animate-spin" /></div>
            ) : swr.error ? (
                <Card className="p-6 text-destructive-inline">{(swr.error as Error).message}</Card>
            ) : (
                <div className="grid gap-2">
                    {servers.map((srv) => (
                        <Card
                            key={srv.id}
                            className={cn(
                                'p-3 sm:p-4 flex flex-wrap items-center gap-3 cursor-pointer hover:bg-secondary/40 transition-colors',
                                srv.id === current && 'border-accent',
                            )}
                            onClick={() => srv.id !== current ? switchServer(srv.id) : undefined}
                            data-server-id={srv.id}
                        >
                            <ServerIcon className="size-5 text-muted-foreground shrink-0" />
                            <div className="grow basis-40 min-w-0">
                                <div className="font-semibold truncate">{srv.name}</div>
                                <div className="text-xs text-muted-foreground truncate">
                                    {srv.game ? srv.game : 'No game chosen yet'}
                                    {srv.id === current && ' · open in this tab'}
                                </div>
                            </div>
                            <span className="inline-flex items-center gap-1 text-sm text-muted-foreground" title="Players online">
                                <UsersIcon className="size-4" /> {srv.players}
                            </span>
                            <ServerStateBadge server={srv} />
                            {swr.data?.canManage && srv.id !== 'main' && (
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    className="size-8 text-muted-foreground hover:text-destructive"
                                    title="Remove server"
                                    onClick={(e) => { e.stopPropagation(); removeServer(srv); }}
                                >
                                    <Trash2Icon className="size-4" />
                                </Button>
                            )}
                        </Card>
                    ))}
                </div>
            )}
        </div>
    );
}
