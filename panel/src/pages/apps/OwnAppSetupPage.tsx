import { useEffect, useState } from 'react';
import { useParams, useSearch } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { RadioCard } from '@/pages/billing/bits';
import { act, formatMb, useApi } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { leftIn, PoolSelect, usePools } from '@/pages/billing/Pools';
import HostHelpers, { type Helper } from '@/pages/host/HostHelpers';
import JobDialog from './JobDialog';
import { reachText } from './appsApi';
import { PortClashes, portsLeftTaken, type PortClash } from './HostAppsPage';
import { firstAppWay, type Ways } from '@/pages/address/bits';

type OwnAppResp = { id: number, name: string, vars: string[], clashes: PortClash[], services: string[], playitLinked: boolean, isHost: boolean, ways?: Ways, startSize?: { memory: number, disk: number } };
type Way = 'home' | 'playit' | 'forward' | 'domain';

/** Add server → Apps → one of the host's own apps (a kept compose file): its name, the settings it asks for, its ports, how it is reached */
export default function OwnAppSetupPage() {
    const { id } = useParams<{ id: string }>();
    const swr = useApi<OwnAppResp>(`/gmadmin/own-apps/${encodeURIComponent(id ?? '')}`, { revalidateOnFocus: false });
    const d = swr.data;
    const [name, setName] = useState('');
    const [env, setEnv] = useState<Record<string, string>>({});
    const [ports, setPorts] = useState<Record<string, number>>({});
    const [way, setWay] = useState<Way>('home');
    const [domain, setDomain] = useState('');
    const [busy, setBusy] = useState(false);
    const [job, setJob] = useState<{ job: string, id: string } | null>(null);
    //its size and pool (accounts), or a host server (the host)
    const hostMode = !!d?.isHost && new URLSearchParams(useSearch()).get('host') === '1';
    const [helpers, setHelpers] = useState<Helper[]>([]);
    const poolsSwr = usePools();
    const pools = d && !d.isHost ? poolsSwr.data : undefined;
    const [poolPick, setPoolPick] = useState('main');
    const picked = leftIn(pools, poolPick);
    const [memory, setMemory] = useState<number | null>(null);
    const [disk, setDisk] = useState<number | null>(null);
    useEffect(() => {
        if (d?.startSize) { setMemory((m) => m ?? d.startSize!.memory); setDisk((x) => x ?? d.startSize!.disk); }
    }, [d?.id]);
    useEffect(() => {
        if (!d) return;
        setName((n) => n || d.name);
        setEnv((e) => Object.keys(e).length ? e : Object.fromEntries(d.vars.map((v) => [v, ''])));
        setPorts(Object.fromEntries(d.clashes.map((c) => [`${c.port}/${c.proto}`, c.free])));
        setWay(firstAppWay(d.ways));
    }, [d?.id]);
    if (!d) return swr.error
        ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    const install = async () => {
        setBusy(true);
        const out = await act<{ id: string, job: string }>('POST', '/gmadmin/apps', {
            ownAppId: d.id, name: name.trim(), env, net: way, domain: domain.trim(), ports, memory: memory ?? undefined, disk: disk ?? undefined,
            poolId: picked?.pool ? picked.pool.id : undefined, hostOwned: hostMode || undefined, helpers: hostMode ? helpers : undefined,
        });
        setBusy(false);
        if (out?.id) setJob({ job: out.job, id: out.id });
    };
    return <>
        <a href="/servers/new?tab=apps" onClick={(e) => { e.preventDefault(); navigate(hostMode ? '/servers/new?tab=apps&host=1' : '/servers/new?tab=apps'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />{hostMode ? 'Add a host server' : 'Add server'}
        </a>
        <PageHeading title={d.name} sub="Your own app · a pasted docker-compose.yml, set it up" />
        <Section title="App">
            <div className="text-sm"><b>Runs:</b> {d.services.join(', ')}</div>
            <div className="flex flex-col gap-1.5 max-w-[420px]">
                <label htmlFor="oa-name" className="text-sm font-medium">Name</label>
                <Input id="oa-name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <PoolSelect d={pools} value={poolPick} onChange={setPoolPick} id="oa-pool" />
                <div className="flex flex-col gap-1.5 min-w-0">
                    <span className="text-sm font-medium">RAM</span>
                    <SizeInput value={memory} onChange={setMemory} />
                    {picked && picked.memory !== null && <span className="text-xs text-muted-foreground">{formatMb(picked.memory)} left in {picked.pool ? (picked.pool.kind === 'test' ? 'your test pool' : picked.pool.label) : 'your pool'}.</span>}
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <span className="text-sm font-medium">Storage</span>
                    <SizeInput value={disk} onChange={setDisk} />
                    {picked && picked.disk !== null && <span className="text-xs text-muted-foreground">{formatMb(picked.disk)} left.</span>}
                </div>
            </div>
            <p className="text-xs text-muted-foreground m-0">Apps always run, so their RAM counts all the time.</p>
        </Section>
        {d.vars.length > 0 && (
            <Section title="Its settings">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    {d.vars.map((v) => (
                        <div key={v} className="flex flex-col gap-1.5">
                            <label htmlFor={`oa-${v}`} className="text-sm font-medium font-mono">{v}</label>
                            <Input id={`oa-${v}`} value={env[v] ?? ''} onChange={(e) => setEnv({ ...env, [v]: e.target.value })} />
                        </div>
                    ))}
                </div>
            </Section>
        )}
        {hostMode && <HostHelpers value={helpers} onChange={setHelpers} />}
        <PortClashes clashes={d.clashes} ports={ports} onChange={setPorts} />
        <Section title="Reached from">
            <div className="flex flex-col gap-2">
                {(d.ways)?.local !== false && <RadioCard name="r" checked={way === 'home'} onChange={() => setWay('home')} title="Local network" />}
                {(d.ways)?.playit !== false && <RadioCard name="r" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={d.playitLinked ? 'From anywhere, no router setup.' : 'From anywhere, no router setup. The host connects playit.gg first, under Sharing online.'} />}
                {(d.ways)?.forward !== false && <RadioCard name="r" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding" hint="From anywhere, your router is asked by UPnP." />}
                {(d.ways)?.https !== false && <RadioCard name="r" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS" hint="Your own domain." />}
                {way === 'domain' && <Input aria-label="Web address" className="max-w-[420px]" placeholder="app.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />}
            </div>
        </Section>
        <div className="rounded-xl border bg-card p-4 flex gap-4 items-center flex-wrap">
            <div className="flex-1 min-w-[220px] text-sm"><b>{name || d.name}</b> · Your own app · {reachText(way)}</div>
            <Button disabled={busy || !name.trim() || (way === 'domain' && !domain.trim()) || portsLeftTaken(d.clashes, ports)} onClick={install}>
                {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install
            </Button>
        </div>
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Installing ${name || d.name}`}
            onClose={() => { const jid = job?.id; setJob(null); if (jid) navigate(hostMode ? '/host/servers' : `/app/${jid}`); }} />
    </>;
}
