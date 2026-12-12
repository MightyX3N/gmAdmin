import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Note, PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { RadioCard } from '@/pages/billing/bits';
import { txToast } from '@/components/TxToaster';
import { act, useApi } from '@/pages/hosting/api';
import { NameEditor, nameChoiceOf, sameName, type DnsName, type DomainOption, type NameChoice, type Ways } from '@/pages/address/bits';

type Alloc = { id: number, ip: string, port: number, notes: string, primary: boolean, alias: string };
type Resp = {
    error?: string;
    way: string;
    ways: Ways;
    agent: boolean;
    ports: { port: number, main: boolean }[];
    allocations: Alloc[];
    free: { id: number, ip: string, port: number }[];
    pool: { id: number, label: string } | null;
    extWays: { way: string, name: string, from: string }[];
    tunnelAddress: string | null;
    playitLinked: boolean;
    tunnels: { port: number, address: string }[];
    forwards: { port: number, ok: boolean, error?: string }[];
    router: { way: string, external: string } | null;
    direct: boolean;
    connect: { main: string, also: string | null };
    machineAddress: string;
    name: DnsName;
    domains: DomainOption[];
    srv: string | null;
    canManage: boolean;
};
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';

/**
 * A game server's Address: where players connect, its allocations (the primary is the game's port, the others for
 * plugins), how it is reached from anywhere, and a name. Ports come from its pool: a number is never typed in.
 */
export default function ServerAddressPage() {
    const swr = useApi<Resp>('/gmadmin/server-address');
    const d = swr.data;
    const [way, setWay] = useState('local');
    const [allocs, setAllocs] = useState<Alloc[]>([]);
    const [notes, setNotes] = useState<Record<number, string>>({});
    const [name, setName] = useState<NameChoice>({ kind: 'none' });
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!d || d.error) return;
        setWay(d.way);
        setAllocs(d.allocations);
        setNotes(Object.fromEntries(d.allocations.map((a) => [a.id, a.notes])));
        setName(nameChoiceOf(d.name, d.domains));
    }, [d && JSON.stringify([d.way, d.allocations, d.name])]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (d.error) return <><PageHeading title="Address" sub="How players reach this server." /><p className="m-0 text-sm text-muted-foreground">{d.error}</p></>;

    const ids = allocs.map((a) => a.id);
    const allocsChanged = ids.join(',') !== d.allocations.map((a) => a.id).join(',');
    const notesChanged = allocs.some((a) => (notes[a.id] ?? '') !== (d.allocations.find((x) => x.id === a.id)?.notes ?? ''));
    const nameNow = nameChoiceOf(d.name, d.domains);
    const changed = way !== d.way || allocsChanged || notesChanged || !sameName(name, nameNow);
    const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => txToast.success('Copied.'));
    const tunnel = d.tunnels.find((t) => t.port === d.ports[0]?.port);
    const fw = d.forwards.find((f) => f.port === d.ports[0]?.port);
    const freeLeft = d.free.filter((f) => !ids.includes(f.id));
    const addFromPool = () => {
        const f = freeLeft[0];
        if (!f) return;
        setAllocs([...allocs, { id: f.id, ip: f.ip, port: f.port, notes: '', primary: false, alias: '' }]);
    };
    const makePrimary = (id: number) => setAllocs([allocs.find((a) => a.id === id)!, ...allocs.filter((a) => a.id !== id)].map((a, i) => ({ ...a, primary: i === 0 })));
    const save = async () => {
        setBusy(true);
        const body: Record<string, unknown> = { way };
        if (allocsChanged) body.allocations = ids;
        if (notesChanged) body.notes = Object.fromEntries(allocs.map((a) => [a.id, notes[a.id] ?? '']));
        if (!sameName(name, nameNow)) body.name = name;
        const ok = await act('PUT', '/gmadmin/server-address', body, 'Saved.');
        setBusy(false);
        if (ok) swr.mutate();
    };
    const addr = (a: { ip: string, port: number }) => `${a.ip === '0.0.0.0' ? d.machineAddress : a.ip}:${a.port}`;

    return <>
        <PageHeading title="Address" sub="How players reach this server." />
        <Section title="Players connect to">
            <div className="flex gap-3 items-center flex-wrap">
                <code className="text-base [overflow-wrap:anywhere]" data-connect>{d.connect.main}</code>
                <Button variant="outline" onClick={() => copy(d.connect.main)}>Copy</Button>
                {d.connect.also && <span className="text-xs text-muted-foreground">also {d.connect.also}</span>}
            </div>
        </Section>
        <Section title="Ports">
            <StackTable><table className="w-full text-sm">
                <thead><tr><th>IP:port</th><th>Alias</th><th>Notes</th><th></th><th></th></tr></thead>
                <tbody>{allocs.map((a, i) => (
                    <tr key={a.id} data-alloc={a.port}>
                        <td><code>{addr(a)}</code></td>
                        <td>{a.alias || '—'}</td>
                        <td><input aria-label="Notes" value={notes[a.id] ?? ''} placeholder={i === 0 ? 'The game' : 'What it is for'} maxLength={60} disabled={!d.canManage}
                            onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })} className={`${inputCls} w-[160px]`} /></td>
                        <td>{i === 0 ? <Tag tone="blue">Primary</Tag> : d.canManage && <Button variant="outline" size="sm" onClick={() => makePrimary(a.id)}>Make primary</Button>}</td>
                        <td>{i > 0 && d.canManage && <Button variant="outline" size="sm" onClick={() => setAllocs(allocs.filter((x) => x.id !== a.id))}>Remove</Button>}</td>
                    </tr>
                ))}</tbody>
            </table></StackTable>
            {d.canManage && (
                <div className="flex gap-2 items-center flex-wrap">
                    <Button variant="outline" disabled={!freeLeft.length} onClick={addFromPool}><PlusIcon className="size-4 mr-1.5" />Add a port from the pool</Button>
                    <span className="text-xs text-muted-foreground">
                        {d.pool ? <>{d.pool.label} has {freeLeft.length} free. <Link href={`/account/pools/${d.pool.id}/ports`} className="text-blue-300">All the pool's ports</Link></> : `${freeLeft.length} free on this node.`}
                    </span>
                </div>
            )}
            <Note>The primary is the game's port (SERVER_PORT); the others go to plugins that need one (voice chat, a web map). Changing them restarts the server.</Note>
        </Section>
        <Section title="From anywhere">
            <div className="flex flex-col gap-2">
                {d.ways.local && <RadioCard name="sad" checked={way === 'local'} onChange={() => setWay('local')} title="Local network" hint="Only players on the same network can join." />}
                {d.ways.forward && <RadioCard name="sad" checked={way === 'forward'} onChange={() => setWay('forward')}
                    title={d.direct ? 'The node\'s address' : 'Port forwarding'}
                    hint={d.direct ? <>From anywhere at {addr(allocs[0] ?? { ip: d.machineAddress, port: 0 })} (the host has opened the node's ports).</>
                        : <>From anywhere on this machine's internet address{d.router?.external ? `: ${d.router.external}:${d.ports[0]?.port}` : ''}. gmAdmin asks the router; if it doesn't answer, it says what to set up.
                            {d.way === 'forward' && fw && !fw.ok && <><br /><span className="text-amber-300">{fw.error || `Forward port ${fw.port} (TCP and UDP) to this machine in your router.`}</span></>}</>} />}
                {d.ways.playit && <RadioCard name="sad" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg"
                    hint={<>From anywhere, nothing to set up{d.way === 'playit' && tunnel ? <>: <code>{tunnel.address}</code></> : '.'} Keeps its address if the pool moves.{!d.playitLinked && ' The host connects playit.gg first, under Sharing online.'}</>} />}
                {d.extWays.map((x) => (
                    <RadioCard key={x.way} name="sad" checked={way === x.way} onChange={() => setWay(x.way)} title={x.name}
                        hint={<>From the {x.from} extension{d.way === x.way && d.tunnelAddress ? <>: <code>{d.tunnelAddress}</code></> : '.'}</>} />
                ))}
            </div>
            <Note>Only the ways the host turned on for this node show. Cloudflare Tunnel is for web pages, so it isn't offered for games.</Note>
        </Section>
        {(d.ways.hostDomains && d.domains.length > 0 || d.ways.ownDomains) && (
            <Section title="Name">
                <NameEditor value={name} onChange={setName} domains={d.domains} ways={d.ways} current={d.name} game srv={d.srv} />
            </Section>
        )}
        <div><Button disabled={busy || !changed || !d.canManage} onClick={save}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button></div>
    </>;
}
