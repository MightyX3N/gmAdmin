import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { txToast } from '@/components/TxToaster';
import { act, useApi } from '@/pages/hosting/api';
import type { PoolPort } from '@/pages/pools/poolsApi';
import { can, useApp, useAppId, type AppPort } from './appsApi';
import { AddPortButton, checkPort, NameEditor, nameChoiceOf, PortsTable, sameName, type NameChoice, type PortRow } from '@/pages/address/bits';

const keyOf = (p: AppPort) => `${p.host}/${p.proto}`;
const rowsOf = (ports: AppPort[]): PortRow[] => ports.filter((p) => p.host > 0).map((p) => ({
    key: keyOf(p), what: p.page ? `Its page (${p.service})` : p.service, port: String(p.host), proto: p.proto.toUpperCase(),
    inside: p.hostNet ? 'on the machine\'s own network' : String(p.container), main: p.page, fixed: p.hostNet,
}));

type Way = string;

/** How people reach an app: its own address at home, and from anywhere (playit.gg, port forwarding, a web address) */
export default function AppAddressPage() {
    const id = useAppId();
    const swr = useApp(id);
    const d = swr.data;
    const [way, setWay] = useState<Way>('home');
    //in a pool: its ports are picked from the pool's free ones
    const poolPorts = useApi<{ ports: PoolPort[] }>(d?.gm.pool && d.gm.mine ? `/gmadmin/pools/${d.gm.pool.id}/ports` : null);
    const choices = d?.gm.pool && poolPorts.data ? poolPorts.data.ports.filter((p) => !p.private && !p.ownIp && (!p.usedBy || (p.usedBy.kind === 'app' && p.usedBy.name === d.gm.name))).map((p) => p.port) : undefined;
    const [saving, setSaving] = useState(false);
    const [rows, setRows] = useState<PortRow[]>([]);
    const [taken, setTaken] = useState<Record<string, string>>({});
    const [name, setName] = useState<NameChoice>({ kind: 'none' });
    //adding a port: which part of the app, and its port inside
    const [adding, setAdding] = useState<{ service: string, container: string, proto: string } | null>(null);
    //the name now: one made by gmAdmin, else the web address typed before
    const tunnelName = d?.gm.tunnel?.way === 'cloudflare' && d.gm.tunnel.hostname ? (() => {
        const h = d.gm.tunnel!.hostname!;
        const dom = d.gm.domains.find((x) => h.endsWith(`.${x.base}`));
        return dom ? { kind: 'host' as const, domainId: dom.id, label: h.slice(0, h.length - dom.base.length - 1) } : null;
    })() : null;
    const nameNow: NameChoice = tunnelName ?? (d?.gm.dnsName ? nameChoiceOf(d.gm.dnsName, d.gm.domains) : d?.app.settings.domain ? { kind: 'own', fqdn: d.app.settings.domain } : { kind: 'none' });
    useEffect(() => {
        if (!d) return;
        setWay(d.net.way === 'tunnel' && d.gm.tunnel ? d.gm.tunnel.way : d.net.way);
        setRows(rowsOf(d.net.ports));
        setName(nameNow);
    }, [d && JSON.stringify([d.net.way, d.net.ports.map(keyOf), d.app.settings.domain, d.gm.dnsName, d.gm.tunnel])]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (!can(d, 'app.settings')) return <p className="text-sm text-muted-foreground">You don't have permission to change how this app is reached.</p>;

    const page = d.net.ports.find((p) => p.page) ?? d.net.ports[0];
    const hostAddr = page?.host ? `${d.net.hostIp}:${page.host}` : d.net.hostIp;
    const outside = page?.outside || d.net.address.url;
    const copy = (text: string) => navigator.clipboard?.writeText(text).then(() => txToast.success('Copied.'));
    const before = rowsOf(d.net.ports);
    const portChanges = Object.fromEntries(rows.filter((r) => !r.added && before.some((b) => b.key === r.key && b.port !== r.port)).map((r) => [r.key, Number(r.port)]));
    const portAdds = rows.filter((r) => r.added);
    const portRemoves = before.filter((b) => !rows.some((r) => r.key === b.key)).map((b) => b.key);
    const portsChanged = Object.keys(portChanges).length > 0 || portAdds.length > 0 || portRemoves.length > 0;
    const wayNow = d.net.way === 'tunnel' && d.gm.tunnel ? d.gm.tunnel.way : d.net.way;
    const needsName = way === 'domain' || way === 'cloudflare';
    const nameChanged = needsName && !sameName(name, nameNow);
    const services = [...new Set(d.parts.map((p) => p.service))];
    const save = async () => {
        if (needsName && name.kind === 'none') return txToast.error({ title: 'Error', msg: 'Pick a name for the web address.' });
        if (way === 'cloudflare' && name.kind !== 'host') return txToast.error({ title: 'Error', msg: 'Cloudflare Tunnel needs a name on one of the host\'s domains.' });
        //new numbers: free on the machine?
        const t: Record<string, string> = {};
        for (const r of rows) {
            if (!r.added && !(r.key in portChanges)) continue;
            if (choices) continue;
            const c = await checkPort({ port: Number(r.port), proto: r.proto.toLowerCase(), app: id }).catch(() => null);
            if (c?.by) t[r.key] = c.by;
        }
        setTaken(t);
        if (Object.keys(t).length) return;
        setSaving(true);
        let ok = true;
        if (portsChanged) {
            ok = !!await act('PUT', `/gmadmin/apps/${id}/ports`, {
                changes: portChanges,
                add: portAdds.map((r) => ({ service: r.what, container: Number(r.inside), host: Number(r.port), proto: r.proto.toLowerCase() })),
                remove: portRemoves,
            }, 'Saved. The app was set up again with its ports.');
        }
        if (ok && (way !== wayNow || nameChanged)) {
            await act('PUT', `/gmadmin/apps/${id}/net`, { way, name: needsName ? name : undefined }, 'Saved. The app was restarted with its new address.');
        }
        setSaving(false);
        setAdding(null);
        swr.mutate();
    };
    const addPort = async () => {
        if (!adding) { setAdding({ service: services[0] ?? '', container: '', proto: 'tcp' }); return; }
        const inside = Number(adding.container);
        if (!adding.service || !inside) { txToast.error({ title: 'Error', msg: 'Pick the part of the app and its port inside.' }); return; }
        const poolFree = choices?.find((c) => !rows.some((r) => Number(r.port) === c));
        if (choices && !poolFree) { txToast.error({ title: 'Error', msg: 'Its pool has no free port left.' }); return; }
        const out = choices ? null : await checkPort({ near: inside, proto: adding.proto, app: id }).catch(() => null);
        setRows([...rows, { key: `n${Date.now()}`, what: adding.service, port: String(poolFree ?? out?.free ?? inside), proto: adding.proto.toUpperCase(), inside: String(inside), added: true }]);
        setAdding(null);
    };
    const setLan = async (on: boolean) => {
        await act('PUT', `/gmadmin/apps/${id}/lan`, { on }, on ? 'It gets its own address.' : 'It uses this machine\'s address now.');
        swr.mutate();
    };
    const changed = way !== wayNow || nameChanged || portsChanged;
    const ways = d.gm.ways;
    const playitHint = <>From anywhere, nothing to set up in your router. gmAdmin makes the tunnel before the app starts{d.net.way === 'playit' && outside ? <>: <code>{outside.replace(/^https?:\/\//, '')}</code></> : '.'}
        {!d.playitLinked && <> <a href="/host/sharing" onClick={(e) => { e.preventDefault(); navigate('/host/sharing'); }} className="text-blue-300">Connect playit.gg first.</a></>}</>;
    const fw = d.net.forward;

    return <>
        <PageHeading title="Address" sub="How people reach this app. It is told its address before it starts." />
        <Section title="Local network">
            {d.lan.on && d.lan.ip ? (
                <div className="flex gap-3 items-center flex-wrap">
                    <div className="flex-1 min-w-[240px] text-sm">
                        <b>{d.lan.ip}</b> · its own address from your router, the same every time<br />
                        <span className="text-xs text-muted-foreground">Phones, TVs and its apps find it like any device on the network. Needs this machine on a network cable.</span>
                    </div>
                    <Button variant="outline" onClick={() => copy(d.lan.ip)}>Copy</Button>
                </div>
            ) : (
                <div className="flex gap-3 items-center flex-wrap">
                    <div className="flex-1 min-w-[240px] text-sm"><b>{hostAddr}</b> · this machine's address{page?.host ? ' and a port' : ''}
                        {d.lan.on && d.lan.can && d.lan.ready && <><br /><span className="text-xs text-muted-foreground">Waiting for an address of its own from your router. Until then it uses this one.</span></>}</div>
                    <Button variant="outline" onClick={() => copy(hostAddr)}>Copy</Button>
                </div>
            )}
            <CheckRow
                checked={d.lan.on}
                disabled={!d.lan.can || !d.lan.system || !d.lan.ready}
                onChange={setLan}
                title="Give it its own address on the local network"
                hint={!d.lan.system ? 'Turned off for this machine (Host area → Network folders).' : !d.lan.ready ? d.lan.why : !d.lan.can ? 'This app runs on this machine\'s own network, so it can\'t have an address of its own.' : `Off: it uses this machine's address and a port (${hostAddr}).`}
            />
        </Section>
        <Section title="Ports">
            <PortsTable rows={rows} onChange={setRows} insideLabel="Inside the app" taken={taken} choices={choices} addForm={
                <AddPortButton onAdd={addPort}>
                    {adding && <>
                        <select aria-label="Part of the app" className="h-10 rounded-md border bg-background px-3 text-sm" value={adding.service} onChange={(e) => setAdding({ ...adding, service: e.target.value })}>
                            {services.map((x) => <option key={x} value={x}>{x}</option>)}
                        </select>
                        <Input aria-label="Port inside the app" placeholder="Port inside" inputMode="numeric" className="w-[120px]" value={adding.container} onChange={(e) => setAdding({ ...adding, container: e.target.value.replace(/\D/g, '') })} />
                        <select aria-label="Kind" className="h-10 rounded-md border bg-background px-3 text-sm" value={adding.proto} onChange={(e) => setAdding({ ...adding, proto: e.target.value })}>
                            <option value="tcp">TCP</option><option value="udp">UDP</option>
                        </select>
                    </>}
                </AddPortButton>
            } />
            <p className="text-xs text-muted-foreground m-0">{choices ? `Each port the app publishes gets one of ${d.gm.pool!.label}'s; inside it keeps its own. ${choices.filter((c) => !rows.some((r) => Number(r.port) === c)).length} free.` : 'Only the numbers in its compose file change; the app is restarted.'}</p>
        </Section>
        {d.gm.hostOwned && d.gm.isHost && <MainWebsiteCard appId={id} on={!!d.net.main} hostIp={d.net.hostIp} onDone={() => swr.mutate()} />}
        <Section title="From anywhere">
            <div className="flex flex-col gap-2">
                {ways.local && <RadioCard name="way" checked={way === 'home'} onChange={() => setWay('home')} title="Local network" hint="Nobody outside the local network can reach it." />}
                {ways.playit && <RadioCard name="way" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={playitHint} />}
                {ways.forward && <RadioCard name="way" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding"
                    hint={<>From anywhere on this machine's internet address. gmAdmin asks the router (UPnP or NAT-PMP); if it doesn't answer, it tells you what to set up in it.
                        {d.net.way === 'forward' && fw?.problem && <><br /><span className="text-amber-300">{fw.problem}</span></>}
                        {d.net.way === 'forward' && !fw?.problem && outside && <> Now: <code>{outside.replace(/^https?:\/\//, '')}</code></>}</>} />}
                {ways.cloudflare && d.gm.domains.length > 0 && <RadioCard name="way" checked={way === 'cloudflare'} onChange={() => setWay('cloudflare')} title="Cloudflare Tunnel"
                    hint={<>Free, with the host's domain on Cloudflare: the name below, HTTPS, nothing to open in the router.{wayNow === 'cloudflare' && d.gm.tunnel ? <> Now: <code>{d.gm.tunnel.address.replace(/^https?:\/\//, '')}</code></> : ''}</>} />}
                {ways.https && <RadioCard name="way" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS" hint="The name below on this machine's ports 80 and 443; gmAdmin gets the certificate." />}
                {d.gm.extWays.map((x) => (
                    <RadioCard key={x.way} name="way" checked={way === x.way} onChange={() => setWay(x.way)} title={x.name}
                        hint={<>From the {x.from} extension{wayNow === x.way && d.gm.tunnel ? <>: <code>{d.gm.tunnel.address}</code></> : '.'}</>} />
                ))}
            </div>
            <p className="text-xs text-muted-foreground m-0">The host decides which of these this machine offers (Host area → Nodes).</p>
        </Section>
        {needsName && (
            <Section title="Name">
                <NameEditor value={name} onChange={setName} domains={d.gm.domains} ways={way === 'cloudflare' ? { ...ways, ownDomains: false, hostDomains: true } : ways}
                    current={d.net.way === 'domain' ? (d.gm.dnsName ?? (d.app.settings.domain ? { fqdn: d.app.settings.domain, kind: 'own', domainId: null } : null)) : wayNow === 'cloudflare' && d.gm.tunnel?.hostname ? { fqdn: d.gm.tunnel.hostname, kind: 'host', domainId: null } : null} game={false} />
            </Section>
        )}
        <p className="text-xs text-muted-foreground m-0">The app gets its address in the settings of its compose file that hold it, and as <code>{'${GMADMIN_ADDRESS}'}</code>.</p>
        <div><Button disabled={saving || !changed} onClick={save}>{saving ? 'Saving…' : 'Save and restart'}</Button></div>
    </>;
}

/** Host servers only: the machine's own address (port 80) goes to this app, without a port to type */
function MainWebsiteCard({ appId, on, hostIp, onDone }: { appId: string, on: boolean, hostIp: string, onDone: () => void }) {
    const [busy, setBusy] = useState(false);
    const set = async (v: boolean) => {
        setBusy(true);
        const out = await act('PUT', `/gmadmin/apps/${appId}/main`, { on: v }, v ? 'It is the main website now.' : 'It isn\'t the main website any more.');
        setBusy(false);
        if (out) onDone();
    };
    return (
        <section className="rounded-xl border border-amber-800 bg-card p-4 flex flex-col gap-3">
            <div className="flex gap-2 items-center flex-wrap">
                <h2 className="m-0 text-base font-semibold">Host</h2>
                <span className="text-xs font-semibold rounded-full px-2 py-0.5 bg-amber-950 text-amber-300">Only the host sees this</span>
                {busy && <Loader2Icon className="size-4 animate-spin text-muted-foreground" />}
            </div>
            <CheckRow
                checked={on}
                disabled={busy}
                onChange={set}
                title="It is the main website"
                hint={<>Port 80 on this machine goes to it: people open <b>http://{hostIp || 'this machine'}</b> (or your domain) without a port. gmAdmin stays on its own address. Only one app is the main website.</>}
            />
        </section>
    );
}
