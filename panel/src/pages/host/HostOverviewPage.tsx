import { useMemo, useState } from 'react';
import { AlertTriangleIcon, Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StatusPill, Meter, pillKindOf } from '@/components/gm/bits';
import { useApi, formatMb } from '@/pages/hosting/api';
import { useServersList, type ServerSummary } from '@/pages/gmadmin/ServersPage';
import { openServer } from '@/pages/home/HomePage';
import { api } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useAuth } from '@/hooks/auth';

type OverviewNode = {
    id: number; name: string; publicIp: string; local: boolean; online: boolean; starting?: boolean;
    live: { cpuPercent: number, memoryUsed: number, memoryTotal: number, diskUsed: number, diskTotal: number } | null;
    usage: { servers: number };
};
type OverviewServer = {
    id: number; gmServerId: string | null; name: string; memory: number; disk: number; cpu: number;
    game: { name: string } | null; node: { id: number, name: string } | null; owner: { username: string } | null;
    ports: number[]; live: { cpu: number, memoryUsed: number, diskUsed: number } | null;
};
type OverviewResp = { nodes: OverviewNode[], servers: OverviewServer[], accounts: number };

const pct = (a: number, b: number) => b > 0 ? Math.round(a / b * 100) : 0;

function Tile({ label, value, sub }: { label: string, value: string, sub: string }) {
    return (
        <div className="rounded-xl border bg-card p-4 min-w-0">
            <div className="text-sm text-muted-foreground">{label}</div>
            <div className="text-[26px] font-bold mt-1">{value}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>
        </div>
    );
}

function UsageRow({ label, text, value }: { label: string, text: string, value: number }) {
    return <>
        <div className="flex justify-between gap-2 text-sm"><span>{label}</span><span className="text-muted-foreground">{text}</span></div>
        <Meter pct={value} />
    </>;
}

/**
 * The host's overview: every server and machine, live, and what needs attention
 */
export default function HostOverviewPage() {
    const swr = useApi<OverviewResp>('/hosting/overview', { refreshInterval: 10_000 });
    const listSwr = useServersList(5000);
    const [search, setSearch] = useState('');
    const [showTheirs, setShowTheirs] = useState(false);
    const { authData } = useAuth();
    const panelById = useMemo(() => new Map((listSwr.data?.servers ?? []).map((s) => [s.id, s])), [listSwr.data]);
    if (!swr.data) {
        return <div className="flex justify-center py-20"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    }
    const { nodes, servers, accounts } = swr.data;
    const rows = servers.map((s) => ({ s, p: s.gmServerId ? panelById.get(s.gmServerId) : undefined }));
    const running = rows.filter((r) => r.p?.running && r.p.health === 'ONLINE').length;
    const waiting = rows.filter((r) => r.p?.hold).length;
    const failed = rows.filter((r) => r.p?.install === 'install_failed').length;
    const players = rows.reduce((acc, r) => acc + (r.p?.running ? r.p.players : 0), 0);
    const withPlayers = rows.filter((r) => r.p?.running && r.p.players > 0).length;
    const onlineNodes = nodes.filter((n) => n.online).length;
    //apps count and list with the servers (every account's: the host can open and run them all)
    const apps = listSwr.data?.apps ?? [];
    const appsRunning = apps.filter((a) => a.appState === 'running').length;
    const appsBroken = apps.filter((a) => ['crashed', 'failed'].includes(a.appState)).length;

    //what needs the host: machines, and the host's own servers. Accounts' own servers (a EULA to accept, a crash)
    //are their owners' to fix and show on their Home; here they are only counted, and listed when asked for.
    const me = (authData || null)?.name?.toLowerCase() ?? '';
    type Item = { text: string, who: string, act: () => void, button: string, red?: boolean };
    const attention: Item[] = [];
    const theirs: Item[] = [];
    for (const { s, p } of rows) {
        if (!p) continue;
        const owner = s.owner?.username ?? '';
        const list = !owner || owner.toLowerCase() === me ? attention : theirs;
        if (p.hold?.reason === 'eula') list.push({ text: `${s.name} is waiting for its EULA to be accepted.`, who: `${s.name} · ${owner}`, act: () => openServer(p.id, '/server/console'), button: 'Open' });
        else if (p.hold) list.push({ text: `${s.name} stopped starting: it kept crashing.`, who: `${s.name} · ${owner}`, act: () => openServer(p.id, '/server/console'), button: 'Open', red: true });
        if (p.install === 'install_failed') list.push({ text: `${s.name}: the install failed.`, who: `${s.name} · ${owner}`, act: () => openServer(p.id, '/server/console'), button: 'Open', red: true });
        if (p.portTaken && !p.running) list.push({ text: `${s.name} can't start: port ${p.portTaken.port} is used by something else on ${p.portTaken.node} (${p.portTaken.by}).`, who: `${s.name} · ${owner}`, act: () => openServer(p.id, '/server/address'), button: 'Address', red: true });
    }
    for (const a of apps) {
        if (!['crashed', 'failed'].includes(a.appState)) continue;
        const list = a.hostServer || !a.owner || a.owner.toLowerCase() === me ? attention : theirs;
        list.push({ text: `${a.name} ${a.appState === 'failed' ? 'failed to start' : 'stopped unexpectedly'}.`, who: `${a.name} · ${a.hostServer ? 'Host server' : a.owner ?? ''}`, act: () => navigate(`/app/${a.appId}`), button: 'Open', red: true });
    }
    for (const n of nodes) {
        //Wings on this machine starting with gmAdmin is not a problem
        if (!n.online && !n.starting) attention.push({ text: `${n.name} doesn't answer.`, who: n.name, act: () => navigate(`/host/nodes/${n.id}`), button: 'View node', red: true });
        else if (n.live && pct(n.live.diskUsed, n.live.diskTotal) >= 80) attention.push({ text: `${n.name}: storage is ${pct(n.live.diskUsed, n.live.diskTotal)}% full.`, who: n.name, act: () => navigate(`/host/nodes/${n.id}`), button: 'View node' });
    }

    const q = search.trim().toLowerCase();
    const shown = rows.filter(({ s }) => !q || [s.name, s.game?.name, s.owner?.username, s.node?.name].some((v) => v?.toLowerCase().includes(q)));
    const shownApps = apps.filter((a) => !q || [a.name, a.kindName, a.owner ?? '', a.node ?? '', 'app'].some((v) => v.toLowerCase().includes(q)));
    //the request goes to that server (or app), whichever server the tab looks at
    const power = async (id: string, action: 'start' | 'stop', appId?: string) => {
        try {
            const resp = appId ? await api<{ msg?: string }>('POST', `/gmadmin/apps/${appId}/${action}`, {})
                : await api<{ msg?: string }>('POST', '/fxserver/controls', { action }, { server: id });
            txToast.success(resp?.msg ?? (action === 'start' ? 'Started.' : 'Stopped.'));
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
        }
        listSwr.mutate();
    };

    return <>
        <PageHeading title="Overview" sub="Everything running on your machines, live." />
        <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
            <Tile label="Servers and apps" value={String(servers.length + apps.length)}
                sub={[`${servers.length} game server${servers.length === 1 ? '' : 's'}`, `${apps.length} app${apps.length === 1 ? '' : 's'}`, `${running + appsRunning} running`, waiting && `${waiting} waiting`, (failed + appsBroken) > 0 && `${failed + appsBroken} failed`].filter(Boolean).join(' · ')} />
            <Tile label="Players online" value={String(players)} sub={`across ${withPlayers} server${withPlayers === 1 ? '' : 's'}`} />
            <Tile label="Nodes" value={`${onlineNodes} of ${nodes.length} online`} sub={nodes.map((n) => n.starting ? `${n.name} (starting)` : n.name).join(', ')} />
            <Tile label="Accounts" value={String(accounts)} sub="that can log in" />
        </div>

        <Section title="Needs attention">
            {attention.length ? attention.map((a, i) => <AttentionRow key={i} a={a} />) : <div className="text-sm text-muted-foreground">Nothing right now.</div>}
            {theirs.length > 0 && <div className="flex gap-2.5 items-center pt-2.5 border-t flex-wrap">
                <span className="text-sm text-muted-foreground flex-1 min-w-[220px]">{theirs.length} on accounts' own servers. Their owners see {theirs.length === 1 ? 'it' : 'them'} on their Home.</span>
                <Button variant="outline" onClick={() => setShowTheirs(!showTheirs)} aria-expanded={showTheirs}>{showTheirs ? 'Hide' : 'Show'}</Button>
            </div>}
            {showTheirs && theirs.map((a, i) => <AttentionRow key={`t${i}`} a={a} />)}
        </Section>

        <Section title="Nodes" extra={<Button variant="outline" onClick={() => navigate('/host/nodes')}>All nodes</Button>}>
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))]">
                {nodes.map((n) => (
                    <a key={n.id} href={`/host/nodes/${n.id}`} onClick={(e) => { e.preventDefault(); navigate(`/host/nodes/${n.id}`); }}
                        className="rounded-xl border bg-card p-4 flex flex-col gap-2.5 min-w-0 hover:bg-secondary/40">
                        <div className="flex justify-between gap-2 flex-wrap"><b>{n.name}</b><StatusPill kind={n.online ? 'online' : n.starting ? 'starting' : 'offline'} /></div>
                        <div className="text-xs text-muted-foreground">{n.publicIp} · {n.usage.servers} server{n.usage.servers === 1 ? '' : 's'}</div>
                        {n.live ? <>
                            <UsageRow label="CPU" text={`${Math.round(n.live.cpuPercent)}%`} value={n.live.cpuPercent} />
                            <UsageRow label="RAM" text={`${formatMb(n.live.memoryUsed)} / ${formatMb(n.live.memoryTotal)}`} value={pct(n.live.memoryUsed, n.live.memoryTotal)} />
                            <UsageRow label="Storage" text={`${formatMb(n.live.diskUsed)} / ${formatMb(n.live.diskTotal)}`} value={pct(n.live.diskUsed, n.live.diskTotal)} />
                        </> : n.starting ? <div className="text-sm text-muted-foreground">Starting with gmAdmin…</div> : <div className="text-sm text-red-300">Not reachable.</div>}
                    </a>
                ))}
            </div>
        </Section>

        <Section title="All servers and apps" extra={<Input aria-label="Search servers and apps" placeholder="Search servers and apps" value={search} onChange={(e) => setSearch(e.target.value)} className="w-[240px]" />}>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground">
                        {['Server or app', 'Game or app', 'Owner', 'Node', 'Status', 'Players', 'CPU', 'RAM', 'Storage', 'Port', ''].map((h) => <th key={h} className="font-medium p-2 border-b whitespace-nowrap">{h}</th>)}
                    </tr></thead>
                    <tbody>
                        {shown.map(({ s, p }) => (
                            <tr key={s.id} className="border-b last:border-b-0">
                                <td className="p-2.5">{p ? <button className="font-semibold hover:underline text-left" onClick={() => openServer(p.id)}>{s.name}</button> : <b>{s.name}</b>}</td>
                                <td className="p-2.5">{s.game?.name ?? '—'}</td>
                                <td className="p-2.5">{s.owner?.username ?? '—'}</td>
                                <td className="p-2.5">{s.node?.name ?? '—'}</td>
                                <td className="p-2.5">{p ? <StatusPill kind={pillKindOf(p as ServerSummary)} /> : '—'}</td>
                                <td className="p-2.5">{p?.running ? `${p.players}${p.maxPlayers ? ` / ${p.maxPlayers}` : ''}` : '—'}</td>
                                <td className="p-2.5">{s.live ? `${Math.round(s.live.cpu)}%` : '—'}</td>
                                <td className="p-2.5 min-w-[120px]">
                                    <div className="text-xs text-muted-foreground mb-1">{formatMb(s.live?.memoryUsed ?? 0)} / {s.memory ? formatMb(s.memory) : '∞'}</div>
                                    <Meter pct={s.memory ? pct(s.live?.memoryUsed ?? 0, s.memory) : 0} />
                                </td>
                                <td className="p-2.5 whitespace-nowrap">{formatMb(s.live?.diskUsed ?? 0)} / {s.disk ? formatMb(s.disk) : '∞'}</td>
                                <td className="p-2.5 font-mono text-[12.5px]">{s.ports.join(', ') || '—'}</td>
                                <td className="p-2.5">{p && <div className="flex gap-1.5">
                                    <Button size="sm" variant="outline" onClick={() => openServer(p.id)}>Open</Button>
                                    <Button size="sm" variant="outline" onClick={() => power(p.id, p.running ? 'stop' : 'start')}>{p.running ? 'Stop' : 'Start'}</Button>
                                </div>}</td>
                            </tr>
                        ))}
                        {shownApps.map((a) => (
                            <tr key={a.id} className="border-b last:border-b-0" data-overview-app={a.name}>
                                <td className="p-2.5"><button className="font-semibold hover:underline text-left" onClick={() => navigate(`/app/${a.appId}`)}>{a.name}</button></td>
                                <td className="p-2.5">App · {a.kindName}</td>
                                <td className="p-2.5">{a.owner ?? '—'}</td>
                                <td className="p-2.5">{a.node ?? '—'}</td>
                                <td className="p-2.5"><StatusPill kind={pillKindOf(a)} /></td>
                                <td className="p-2.5">—</td>
                                <td className="p-2.5">{a.live ? `${Math.round(a.live.cpu)}%` : '—'}</td>
                                <td className="p-2.5 min-w-[120px]">
                                    <div className="text-xs text-muted-foreground mb-1">{formatMb(a.live?.memoryUsed ?? 0)} / {a.resources?.memory ? formatMb(a.resources.memory) : '∞'}</div>
                                    <Meter pct={a.resources?.memory ? pct(a.live?.memoryUsed ?? 0, a.resources.memory) : 0} />
                                </td>
                                <td className="p-2.5">—</td>
                                <td className="p-2.5 font-mono text-[12.5px]">{a.address?.split(':').pop() ?? '—'}</td>
                                <td className="p-2.5"><div className="flex gap-1.5">
                                    <Button size="sm" variant="outline" onClick={() => navigate(`/app/${a.appId}`)}>Open</Button>
                                    <Button size="sm" variant="outline" onClick={() => power(a.id, a.running ? 'stop' : 'start', a.appId)}>{a.running ? 'Stop' : 'Start'}</Button>
                                </div></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </Section>
        <p className="text-xs text-muted-foreground m-0">Open shows every page of it, also another account's; what the host changes there is in its History as "by the host".</p>
    </>;
}

function AttentionRow({ a }: { a: { text: string, who: string, act: () => void, button: string, red?: boolean } }) {
    return (
        <div className="flex gap-2.5 items-center py-2.5 border-b last:border-b-0 flex-wrap">
            <AlertTriangleIcon className={a.red ? 'size-[18px] text-red-300' : 'size-[18px] text-amber-300'} />
            <div className="flex-1 min-w-[220px]"><div className="text-sm font-semibold">{a.text}</div><div className="text-xs text-muted-foreground">{a.who}</div></div>
            <Button variant="outline" onClick={a.act}>{a.button}</Button>
        </div>
    );
}
