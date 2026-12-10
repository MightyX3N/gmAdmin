import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeading, Section } from '@/components/gm/bits';
import { RadioCard } from '@/pages/billing/bits';
import { txToast } from '@/components/TxToaster';
import { act, useApi } from '@/pages/hosting/api';
import { AddPortButton, checkPort, NameEditor, nameChoiceOf, PortsTable, sameName, type DnsName, type DomainOption, type NameChoice, type PortRow, type Ways } from '@/pages/address/bits';

type Resp = {
    error?: string;
    way: 'local' | 'playit' | 'forward';
    ways: Ways;
    agent: boolean;
    ports: { port: number, main: boolean }[];
    playitLinked: boolean;
    tunnels: { port: number, address: string }[];
    forwards: { port: number, ok: boolean, error?: string }[];
    router: { way: string, external: string } | null;
    connect: { main: string, also: string | null };
    machineAddress: string;
    name: DnsName;
    domains: DomainOption[];
    srv: string | null;
    canManage: boolean;
};

const rowsOf = (ports: Resp['ports']): PortRow[] => ports.map((p, i) => ({
    key: `p${i}`, what: p.main ? 'The game' : `Extra port ${i}`, port: String(p.port), proto: 'TCP + UDP', inside: p.main ? 'SERVER_PORT' : `extra port ${i}`, main: p.main,
}));

/** A game server's Address: how players reach it, its ports, and a name */
export default function ServerAddressPage() {
    const swr = useApi<Resp>('/gmadmin/server-address');
    const d = swr.data;
    const [way, setWay] = useState<Resp['way']>('local');
    const [rows, setRows] = useState<PortRow[]>([]);
    const [name, setName] = useState<NameChoice>({ kind: 'none' });
    const [taken, setTaken] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!d || d.error) return;
        setWay(d.way);
        setRows(rowsOf(d.ports));
        setName(nameChoiceOf(d.name, d.domains));
    }, [d && JSON.stringify([d.way, d.ports, d.name])]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (d.error) return <><PageHeading title="Address" sub="How players reach this server." /><p className="m-0 text-sm text-muted-foreground">{d.error}</p></>;

    const ports = rows.map((r) => Number(r.port));
    const portsChanged = ports.join(',') !== d.ports.map((p) => p.port).join(',');
    const nameNow = nameChoiceOf(d.name, d.domains);
    const changed = way !== d.way || portsChanged || !sameName(name, nameNow);
    const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => txToast.success('Copied.'));
    const tunnel = d.tunnels.find((t) => t.port === d.ports[0]?.port);
    const fw = d.forwards.find((f) => f.port === d.ports[0]?.port);

    const addPort = async () => {
        const last = Math.max(...ports.filter(Boolean), 25565);
        const out = await checkPort({ near: last + 1, proto: 'tcp' }).catch(() => null);
        const n = rows.length;
        setRows([...rows, { key: `n${Date.now()}`, what: `Extra port ${n}`, port: String(out?.free || last + 1), proto: 'TCP + UDP', inside: `extra port ${n}` }]);
    };
    const save = async () => {
        if (ports.some((p) => !p || p < 1024 || p > 65535)) return txToast.error({ title: 'Error', msg: 'Ports are 1024 to 65535.' });
        //new numbers: free on the machine?
        const old = new Set(d.ports.map((p) => p.port));
        const t: Record<string, string> = {};
        for (const r of rows) {
            if (old.has(Number(r.port))) continue;
            for (const proto of ['tcp', 'udp']) {
                const c = await checkPort({ port: Number(r.port), proto }).catch(() => null);
                if (c?.by) t[r.key] = c.by;
            }
        }
        setTaken(t);
        if (Object.keys(t).length) return;
        setBusy(true);
        const body: Record<string, unknown> = { way };
        if (portsChanged) body.ports = ports;
        if (!sameName(name, nameNow)) body.name = name;
        const ok = await act('PUT', '/gmadmin/server-address', body, 'Saved.');
        setBusy(false);
        if (ok) swr.mutate();
    };

    return <>
        <PageHeading title="Address" sub="How players reach this server." />
        <Section title="Players connect to">
            <div className="flex gap-3 items-center flex-wrap">
                <code className="text-base" data-connect>{d.connect.main}</code>
                <Button variant="outline" onClick={() => copy(d.connect.main)}>Copy</Button>
                {d.connect.also && <span className="text-xs text-muted-foreground">also {d.connect.also}</span>}
            </div>
        </Section>
        <Section title="From anywhere">
            <div className="flex flex-col gap-2">
                {d.ways.local && <RadioCard name="sad" checked={way === 'local'} onChange={() => setWay('local')} title="Local network" hint="Only players on the same network can join." />}
                {d.ways.playit && <RadioCard name="sad" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg"
                    hint={<>From anywhere, nothing to set up in the router{d.way === 'playit' && tunnel ? <>: <code>{tunnel.address}</code></> : '.'}{!d.playitLinked && ' The host connects playit.gg first, under Sharing online.'}</>} />}
                {d.ways.forward && <RadioCard name="sad" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding"
                    hint={<>From anywhere on this machine's internet address{d.router?.external ? `: ${d.router.external}:${d.ports[0]?.port}` : ''}. gmAdmin asks the router; if it doesn't answer, it says what to set up.
                        {d.way === 'forward' && fw && !fw.ok && <><br /><span className="text-amber-300">{fw.error || `Forward port ${fw.port} (TCP and UDP) to this machine in your router.`}</span></>}</>} />}
            </div>
            <p className="m-0 text-xs text-muted-foreground">The host decides which of these this machine offers (Host area → Nodes). A web address with HTTPS is for apps: games use a name below.</p>
        </Section>
        <Section title="Ports">
            <PortsTable rows={rows} onChange={setRows} insideLabel="Given to the game as" taken={taken} addForm={<AddPortButton onAdd={addPort} />} />
            <p className="m-0 text-xs text-muted-foreground">Extra ports go to the server as extra allocations, for plugins that need one (voice chat, a web map). Changing the game's port restarts the server.</p>
        </Section>
        {(d.ways.hostDomains && d.domains.length > 0 || d.ways.ownDomains) && (
            <Section title="Name">
                <NameEditor value={name} onChange={setName} domains={d.domains} ways={d.ways} current={d.name} game srv={d.srv} />
            </Section>
        )}
        <div><Button disabled={busy || !changed || !d.canManage} onClick={save}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button></div>
    </>;
}
