import { Link } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Section } from '@/components/gm/bits';
import { useApi } from '@/pages/hosting/api';
import { useAdminPerms } from '@/hooks/auth';
import { getCurrentServerId } from '@/lib/currentServer';
import { useServersList, type ServerSummary } from '@/pages/gmadmin/ServersPage';
import { durText } from '@/pages/billing/bits';
import type { BillingResp } from '@/pages/billing/BillingPage';

type DashResp = {
    running: boolean;
    players: { online: number, max: number | null };
    cpu: number | null, memoryBytes: number | null, memoryLimitBytes: number | null, uptimeMs: number;
    info: { label: string, value: string }[];
    online: { name: string, sinceMs: number }[];
};

const gb = (b: number) => {
    const v = b / 1024 ** 3;
    return v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, '');
};
const duration = (ms: number) => {
    const min = Math.floor(ms / 60_000);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    if (h < 48) return `${h} h${min % 60 ? ` ${String(min % 60).padStart(2, '0')} min` : ''}`;
    return `${Math.floor(h / 24)} d ${h % 24} h`;
};

function Tile({ label, value }: { label: string, value: string }) {
    return (
        <div className="rounded-xl border bg-card p-4 min-w-0">
            <div className="text-sm text-muted-foreground">{label}</div>
            <div className="text-2xl font-bold mt-1 truncate">{value}</div>
        </div>
    );
}

/**
 * A server's Dashboard: players, CPU, RAM and uptime, what the server is, and who is online
 */
/** A server on a locked plan (like a free server): players, free time, address, and how to get more */
function LockedDashboard({ d, plan, address }: { d: DashResp, plan: NonNullable<ServerSummary['plan']>, address: string | null }) {
    const billing = useApi<BillingResp>(plan.free ? '/gmadmin/billing' : null, { refreshInterval: 30_000 });
    const free = billing.data?.free;
    return <>
        <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
            <Tile label="Players" value={d.running ? `${d.players.online}${d.players.max ? ` / ${d.players.max}` : ''}` : '—'} />
            {plan.free && <Tile label={`Free time left ${free?.per === 'day' || !free ? 'today' : `this ${free.per}`}`} value={free ? durText(free.left) : '—'} />}
            <Tile label="Address" value={address ?? '—'} />
        </div>
        <Section title="Want more?">
            <div className="text-sm">A paid plan gives the console, files, plugins and settings.</div>
            <div><Link href="/account/billing" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white">See plans</Link></div>
        </Section>
    </>;
}

export default function ServerDashboardPage() {
    const swr = useApi<DashResp>('/gmadmin/dashboard', { refreshInterval: 10_000 });
    const d = swr.data;
    const { hasPerm } = useAdminPerms();
    const servers = useServersList(10_000);
    const server = servers.data?.servers.find((s) => s.id === getCurrentServerId());
    if (d && server?.plan?.locked && !hasPerm('all_permissions')) return <LockedDashboard d={d} plan={server.plan} address={server.address} />;
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    const ram = d.memoryBytes === null ? '—' : d.memoryLimitBytes ? `${gb(d.memoryBytes)} / ${gb(d.memoryLimitBytes)} GB` : `${gb(d.memoryBytes)} GB`;
    return <>
        <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,170px),1fr))]">
            <Tile label="Players" value={d.running ? `${d.players.online}${d.players.max ? ` / ${d.players.max}` : ''}` : '—'} />
            <Tile label="CPU" value={d.cpu === null || !d.running ? '—' : `${Math.round(d.cpu)}%`} />
            <Tile label="RAM" value={d.running ? ram : '—'} />
            <Tile label="Uptime" value={d.running && d.uptimeMs ? duration(d.uptimeMs) : 'Stopped'} />
        </div>
        <div className="flex flex-wrap gap-5 items-start">
            <div className="flex-[1_1_380px] min-w-0">
                <Section title="This server">
                    <div>
                        {d.info.map((r) => (
                            <div key={r.label} className="flex justify-between gap-3 py-[9px] border-b last:border-b-0 text-sm">
                                <span className="text-muted-foreground">{r.label}</span>
                                <span className="font-medium text-right [overflow-wrap:anywhere]">{r.value}</span>
                            </div>
                        ))}
                    </div>
                </Section>
            </div>
            <div className="flex-[1_1_300px] min-w-0">
                <Section title="Online now" extra={<Link href="/server/players" className="inline-flex items-center rounded-md border px-3 h-9 text-sm font-medium hover:bg-secondary">All players</Link>}>
                    {d.online.length ? (
                        <div>
                            {d.online.map((p) => (
                                <div key={p.name} className="flex justify-between gap-3 py-2 border-b last:border-b-0 text-sm">
                                    <span className="truncate">{p.name}</span>
                                    <span className="text-muted-foreground whitespace-nowrap">{duration(p.sinceMs)}</span>
                                </div>
                            ))}
                        </div>
                    ) : <div className="text-sm text-muted-foreground">{d.running ? 'Nobody is online.' : 'The server is stopped.'}</div>}
                </Section>
            </div>
        </div>
    </>;
}
