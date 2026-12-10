import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { txToast } from '@/components/TxToaster';
import { act } from '@/pages/hosting/api';
import { can, useApp, useAppId, type AppPort } from './appsApi';
import { AddPortButton, checkPort, NameEditor, nameChoiceOf, PortsTable, sameName, type NameChoice, type PortRow } from '@/pages/address/bits';

const keyOf = (p: AppPort) => `${p.host}/${p.proto}`;
const rowsOf = (ports: AppPort[]): PortRow[] => ports.filter((p) => p.host > 0).map((p) => ({
    key: keyOf(p), what: p.page ? `Its page (${p.service})` : p.service, port: String(p.host), proto: p.proto.toUpperCase(),
    inside: p.hostNet ? 'on the machine\'s own network' : String(p.container), main: p.page, fixed: p.hostNet,
}));

type Way = 'home' | 'playit' | 'forward' | 'domain';

/** How people reach an app: its own address at home, and from anywhere (playit.gg, port forwarding, a web address) */
export default function AppAddressPage() {
    const id = useAppId();
    const swr = useApp(id);
    const d = swr.data;
    const [way, setWay] = useState<Way>('home');
    const [saving, setSaving] = useState(false);
    const [rows, setRows] = useState<PortRow[]>([]);
    const [taken, setTaken] = useState<Record<string, string>>({});
    const [name, setName] = useState<NameChoice>({ kind: 'none' });
    //adding a port: which part of the app, and its port inside
    const [adding, setAdding] = useState<{ service: string, container: string, proto: string } | null>(null);
    //the name now: one made by gmAdmin, else the web address typed before
    const nameNow: NameChoice = d?.gm.dnsName ? nameChoiceOf(d.gm.dnsName, d.gm.domains) : d?.app.settings.domain ? { kind: 'own', fqdn: d.app.settings.domain } : { kind: 'none' };
    useEffect(() => {
        if (!d) return;
        setWay(d.net.way);
        setRows(rowsOf(d.net.ports));
        setName(nameNow);
    }, [d && JSON.stringify([d.net.way, d.net.ports.map(keyOf), d.app.settings.domain, d.gm.dnsName])]);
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
    const nameChanged = way === 'domain' && !sameName(name, nameNow);
    const services = [...new Set(d.parts.map((p) => p.service))];
    const save = async () => {
        if (way === 'domain' && name.kind === 'none') return txToast.error({ title: 'Error', msg: 'Pick a name for the web address.' });
        //new numbers: free on the machine?
        const t: Record<string, string> = {};
        for (const r of rows) {
            if (!r.added && !(r.key in portChanges)) continue;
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
        if (ok && (way !== d.net.way || nameChanged)) {
            await act('PUT', `/gmadmin/apps/${id}/net`, { way, name: way === 'domain' ? name : undefined }, 'Saved. The app was restarted with its new address.');
        }
        setSaving(false);
        setAdding(null);
        swr.mutate();
    };
    const addPort = async () => {
        if (!adding) { setAdding({ service: services[0] ?? '', container: '', proto: 'tcp' }); return; }
        const inside = Number(adding.container);
        if (!adding.service || !inside) { txToast.error({ title: 'Error', msg: 'Pick the part of the app and its port inside.' }); return; }
        const out = await checkPort({ near: inside, proto: adding.proto, app: id }).catch(() => null);
        setRows([...rows, { key: `n${Date.now()}`, what: adding.service, port: String(out?.free || inside), proto: adding.proto.toUpperCase(), inside: String(inside), added: true }]);
        setAdding(null);
    };
    const setLan = async (on: boolean) => {
        await act('PUT', `/gmadmin/apps/${id}/lan`, { on }, on ? 'It gets its own address.' : 'It uses this machine\'s address now.');
        swr.mutate();
    };
    const changed = way !== d.net.way || nameChanged || portsChanged;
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
            <PortsTable rows={rows} onChange={setRows} insideLabel="Inside the app" taken={taken} addForm={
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
            <p className="text-xs text-muted-foreground m-0">Only the numbers in its compose file change; the app is restarted.</p>
        </Section>
        <Section title="From anywhere">
            <div className="flex flex-col gap-2">
                {ways.local && <RadioCard name="way" checked={way === 'home'} onChange={() => setWay('home')} title="Local network" hint="Nobody outside the local network can reach it." />}
                {ways.playit && <RadioCard name="way" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={playitHint} />}
                {ways.forward && <RadioCard name="way" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding"
                    hint={<>From anywhere on this machine's internet address. gmAdmin asks the router (UPnP or NAT-PMP); if it doesn't answer, it tells you what to set up in it.
                        {d.net.way === 'forward' && fw?.problem && <><br /><span className="text-amber-300">{fw.problem}</span></>}
                        {d.net.way === 'forward' && !fw?.problem && outside && <> Now: <code>{outside.replace(/^https?:\/\//, '')}</code></>}</>} />}
                {ways.https && <RadioCard name="way" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS" hint="The name below; gmAdmin gets the certificate." />}
            </div>
            <p className="text-xs text-muted-foreground m-0">The host decides which of these this machine offers (Host area → Nodes).</p>
        </Section>
        {way === 'domain' && (
            <Section title="Name">
                <NameEditor value={name} onChange={setName} domains={d.gm.domains} ways={ways} current={d.net.way === 'domain' ? (d.gm.dnsName ?? (d.app.settings.domain ? { fqdn: d.app.settings.domain, kind: 'own', domainId: null } : null)) : null} game={false} />
            </Section>
        )}
        <p className="text-xs text-muted-foreground m-0">The app gets its address in the settings of its compose file that hold it, and as <code>{'${GMADMIN_ADDRESS}'}</code>.</p>
        <div><Button disabled={saving || !changed} onClick={save}>{saving ? 'Saving…' : 'Save and restart'}</Button></div>
    </>;
}
