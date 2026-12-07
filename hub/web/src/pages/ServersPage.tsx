import { useState } from "react";
import { Link } from "wouter";
import { CopyIcon, CpuIcon, HardDriveIcon, Loader2Icon, MemoryStickIcon, PlayIcon, PlusIcon, RotateCwIcon, ServerIcon, SquareIcon } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { act, formatMb, useApi, type Server, type User } from "../api";
import { PageTitle } from "../components/Layout";
import { Empty, PoolBars, StatusBadge } from "../components/bits";
import { useAuth } from "../main";

export function PowerButtons({ server, onDone, size = 'sm' }: { server: Server, onDone: () => void, size?: 'sm' | 'xs' }) {
    const [busy, setBusy] = useState<string | null>(null);
    const power = async (action: string) => {
        setBusy(action);
        const ok = await act('POST', `/api/client/servers/${server.id}/power`, { action });
        setBusy(null);
        if (ok) onDone();
    };
    const blocked = !!server.status;
    const running = server.state !== 'offline';
    return (
        <div className="flex gap-2">
            {!running ? (
                <Button size={size} variant="outline-success" disabled={blocked || !!busy} onClick={() => power('start')}>
                    {busy === 'start' ? <Loader2Icon className="size-4 mr-1 animate-spin" /> : <PlayIcon className="size-4 mr-1" />} Start
                </Button>
            ) : (<>
                <Button size={size} variant="outline" disabled={blocked || !!busy} onClick={() => power('restart')}>
                    {busy === 'restart' ? <Loader2Icon className="size-4 mr-1 animate-spin" /> : <RotateCwIcon className="size-4 mr-1" />} Restart
                </Button>
                <Button size={size} variant="outline-destructive" disabled={blocked || !!busy} onClick={() => power(server.state === 'stopping' ? 'kill' : 'stop')}>
                    {busy === 'stop' || busy === 'kill' ? <Loader2Icon className="size-4 mr-1 animate-spin" /> : <SquareIcon className="size-4 mr-1" />}
                    {server.state === 'stopping' ? 'Kill' : 'Stop'}
                </Button>
            </>)}
        </div>
    );
}

export const copyText = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => toast.success('Copied')).catch(() => toast.error('Could not copy'));
};

function ServerCard({ server, showOwner, onChange }: { server: Server, showOwner: boolean, onChange: () => void }) {
    return (
        <Card className="p-4 flex flex-col gap-3 hover:border-accent/60 transition-colors">
            <div className="flex items-start gap-3">
                <Link href={`/servers/${server.id}`} className="min-w-0 grow">
                    <div className="font-semibold text-lg truncate hover:underline">{server.name}</div>
                    <div className="text-sm text-muted-foreground truncate">
                        {server.game?.name ?? 'Unknown game'}
                        {showOwner && server.owner ? ` · ${server.owner.username}` : ''}
                    </div>
                </Link>
                <StatusBadge server={server} className="shrink-0" />
            </div>
            {server.address && (
                <button
                    className="flex items-center gap-2 text-sm font-mono text-muted-foreground hover:text-foreground w-fit"
                    onClick={() => copyText(server.address!)}
                    title="Copy address"
                >
                    {server.address} <CopyIcon className="size-3.5" />
                </button>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <span className="flex items-center gap-1"><MemoryStickIcon className="size-4" />{formatMb(server.memory)}</span>
                <span className="flex items-center gap-1"><HardDriveIcon className="size-4" />{formatMb(server.disk)}</span>
                <span className="flex items-center gap-1"><CpuIcon className="size-4" />{server.cpu ? `${server.cpu}%` : 'No CPU limit'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 mt-auto pt-1">
                <PowerButtons server={server} onDone={onChange} size="xs" />
                <Button size="xs" variant="secondary" className="ml-auto" asChild>
                    <Link href={`/servers/${server.id}`}>Manage</Link>
                </Button>
            </div>
        </Card>
    );
}

export default function ServersPage() {
    const { user } = useAuth();
    const [showAll, setShowAll] = useState(false);
    const serversSwr = useApi<Server[]>(`/api/client/servers${showAll ? '?all=1' : ''}`, { refreshInterval: 5000 });
    const meSwr = useApi<{ user: User }>('/api/client/me', { refreshInterval: 5000 });
    const pool = meSwr.data?.user.pool ?? user?.pool;
    const refresh = () => { serversSwr.mutate(); meSwr.mutate(); };

    return (
        <div>
            <PageTitle title="Servers" icon={<ServerIcon />}>
                {user?.isAdmin && (
                    <label className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Switch checked={showAll} onCheckedChange={setShowAll} /> Everyone's servers
                    </label>
                )}
                {(user?.canCreate || user?.isAdmin) && (
                    <Button asChild>
                        <Link href="/servers/new"><PlusIcon className="size-4 mr-1" /> New server</Link>
                    </Button>
                )}
            </PageTitle>
            {pool && !showAll && (
                <Card className="p-4 mb-5">
                    <PoolBars pool={pool} />
                </Card>
            )}
            {serversSwr.isLoading ? (
                <div className="flex justify-center py-16 text-muted-foreground"><Loader2Icon className="size-6 animate-spin" /></div>
            ) : serversSwr.error ? (
                <div className="py-10 text-center text-destructive-inline">{serversSwr.error.message}</div>
            ) : !serversSwr.data?.length ? (
                <Card>
                    <Empty icon={<ServerIcon />} title="No servers yet">
                        {(user?.canCreate || user?.isAdmin) ? (
                            <Button asChild className="mt-2"><Link href="/servers/new"><PlusIcon className="size-4 mr-1" /> Create your first server</Link></Button>
                        ) : 'Your host will add servers to your account.'}
                    </Empty>
                </Card>
            ) : (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                    {serversSwr.data.map((s) => <ServerCard key={s.id} server={s} showOwner={showAll} onChange={refresh} />)}
                </div>
            )}
        </div>
    );
}
