import { Gamepad2Icon, MapIcon, UsersIcon, TimerIcon, PuzzleIcon, DownloadCloudIcon, Loader2Icon } from 'lucide-react';
import { useGmGet, useGmPost } from '@/pages/gmadmin/api';
import { useAtomValue } from 'jotai';
import { playerCountAtom } from '@/hooks/playerlist';
import { useAdminPerms } from '@/hooks/auth';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useEffect, useRef, useState } from 'react';

type ServerUpdateResp = {
    running: boolean;
    log: string[];
    last: { ok: boolean, at: number, author: string, error?: string } | null;
    apps: { appid: number, path: string }[];
};

type GameResp = {
    current: string;
    adapters: { id: string, name: string }[];
    values: Record<string, string | number | boolean>;
};

function Row({ icon, label, value }: { icon: React.ReactNode, label: string, value: React.ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-3 py-1.5 border-b last:border-b-0">
            <div className="flex items-center gap-2 text-muted-foreground text-sm min-w-0">
                {icon}<span className="truncate">{label}</span>
            </div>
            <div className="font-medium text-right truncate">{value}</div>
        </div>
    );
}

/**
 * What the game server is running (from the game settings), replaces txAdmin's thread performance chart
 */
/**
 * "Update server files": stops the server, runs SteamCMD for its apps and starts it again
 */
function ServerFilesRow() {
    const { hasPerm } = useAdminPerms();
    const openConfirmDialog = useOpenConfirmDialog();
    const post = useGmPost();
    const [logOpen, setLogOpen] = useState(false);
    const [watching, setWatching] = useState(false);
    const updateSwr = useGmGet<ServerUpdateResp>('/gmadmin/serverUpdate', watching || logOpen ? 2000 : 60_000);
    const data = updateSwr.data;
    const logEndRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (data && !data.running && watching) setWatching(false);
    }, [data?.running]);
    useEffect(() => {
        logEndRef.current?.scrollIntoView({ block: 'end' });
    }, [data?.log.length, logOpen]);

    if (!data || !data.apps.length) return null;
    const canUpdate = hasPerm('control.server');
    const lastLine = data.log.at(-1)?.replace(/^\[[^\]]+\]\s*/, '');
    let status: React.ReactNode = 'not updated from here yet';
    if (data.running) {
        status = <span className="flex items-center gap-1.5"><Loader2Icon className="size-3.5 animate-spin shrink-0" /><span className="truncate">{lastLine ?? 'starting...'}</span></span>;
    } else if (data.last) {
        status = data.last.ok
            ? `updated ${new Date(data.last.at).toLocaleString()}`
            : <span className="text-destructive">last update failed</span>;
    }

    const startUpdate = () => openConfirmDialog({
        title: 'Update server files',
        message: <>
            gmAdmin stops the server, updates it with SteamCMD
            ({data.apps.map((a) => `app ${a.appid}`).join(', ')}) and starts it again.
            Players are kicked while it runs.
        </>,
        actionLabel: 'Update',
        onConfirm: async () => {
            const res = await post('/gmadmin/serverUpdate', {});
            if (res) {
                setWatching(true);
                setLogOpen(true);
                updateSwr.mutate();
            }
        },
    });

    return (
        <>
            <div className="flex items-center justify-between gap-3 py-1.5">
                <div className="flex items-center gap-2 text-muted-foreground text-sm min-w-0">
                    <DownloadCloudIcon className="size-4 shrink-0" />
                    <button className="truncate text-left hover:underline" onClick={() => setLogOpen(true)} title="Show the update log">
                        {status}
                    </button>
                </div>
                <Button size="xs" variant="outline" disabled={!canUpdate || data.running} onClick={startUpdate} className="shrink-0">
                    {data.running ? 'Updating...' : 'Update files'}
                </Button>
            </div>
            <Dialog open={logOpen} onOpenChange={setLogOpen}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>Server files update</DialogTitle>
                    </DialogHeader>
                    <div className="max-h-[60vh] overflow-y-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
                        {data.log.length ? data.log.join('\n') : 'No update has run since gmAdmin started.'}
                        <div ref={logEndRef} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}

export default function GameServerCard() {
    const gameSwr = useGmGet<GameResp>('/gmadmin/game', 30_000);
    const playerCount = useAtomValue(playerCountAtom);
    const v = gameSwr.data?.values ?? {};
    const gameName = gameSwr.data?.adapters.find((a) => a.id === gameSwr.data?.current)?.name ?? '--';
    return (
        <div className="py-2 md:rounded-xl border shadow-sm col-span-3 bg-card px-4">
            <div className="flex flex-row items-center justify-between space-y-0 pb-2 text-muted-foreground">
                <h3 className="tracking-tight text-sm font-medium line-clamp-1">Game Server</h3>
                <div className="hidden xs:block"><Gamepad2Icon /></div>
            </div>
            <Row icon={<Gamepad2Icon className="size-4 shrink-0" />} label="Game" value={gameName} />
            <Row icon={<PuzzleIcon className="size-4 shrink-0" />} label="Gamemode" value={String(v.gamemode ?? '--')} />
            <Row icon={<MapIcon className="size-4 shrink-0" />} label="Start map" value={String(v.map ?? '--')} />
            <Row icon={<UsersIcon className="size-4 shrink-0" />} label="Players" value={`${playerCount} / ${v.maxPlayers ?? '--'}`} />
            <Row icon={<TimerIcon className="size-4 shrink-0" />} label="Port · Tickrate" value={`${v.port ?? '--'} · ${v.tickrate ?? '--'}`} />
            <ServerFilesRow />
        </div>
    );
}
