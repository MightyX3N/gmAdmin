import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { txToast } from '@/components/TxToaster';
import { act } from '@/pages/hosting/api';
import { can, useApp, useAppId } from './appsApi';

type Way = 'home' | 'playit' | 'forward' | 'domain';

/** How people reach an app: its own address at home, and from anywhere (playit.gg, port forwarding, a web address) */
export default function AppAddressPage() {
    const id = useAppId();
    const swr = useApp(id);
    const d = swr.data;
    const [way, setWay] = useState<Way>('home');
    const [domain, setDomain] = useState('');
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        if (!d) return;
        setWay(d.net.way);
        setDomain(d.app.settings.domain ?? '');
    }, [d?.net.way, d?.app.settings.domain]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (!can(d, 'app.settings')) return <p className="text-sm text-muted-foreground">You don't have permission to change how this app is reached.</p>;

    const page = d.net.ports.find((p) => p.page) ?? d.net.ports[0];
    const hostAddr = page?.host ? `${d.net.hostIp}:${page.host}` : d.net.hostIp;
    const outside = page?.outside || d.net.address.url;
    const copy = (text: string) => navigator.clipboard?.writeText(text).then(() => txToast.success('Copied.'));
    const save = async () => {
        if (way === 'domain' && !domain.trim()) return txToast.error({ title: 'Error', msg: 'Type the web address first.' });
        setSaving(true);
        await act('PUT', `/gmadmin/apps/${id}/net`, { way, domain: domain.trim() }, 'Saved. The app was restarted with its new address.');
        setSaving(false);
        swr.mutate();
    };
    const setLan = async (on: boolean) => {
        await act('PUT', `/gmadmin/apps/${id}/lan`, { on }, on ? 'It gets its own address.' : 'It uses this machine\'s address now.');
        swr.mutate();
    };
    const changed = way !== d.net.way || (way === 'domain' && domain.trim() !== (d.app.settings.domain ?? ''));
    const playitHint = <>From anywhere, nothing to set up in your router. gmAdmin makes the tunnel before the app starts{d.net.way === 'playit' && outside ? <>: <code>{outside.replace(/^https?:\/\//, '')}</code></> : '.'}
        {!d.playitLinked && <> <a href="/host/sharing" onClick={(e) => { e.preventDefault(); navigate('/host/sharing'); }} className="text-blue-300">Connect playit.gg first.</a></>}</>;
    const fw = d.net.forward;

    return <>
        <PageHeading title="Address" sub="How people reach this app. It is told its address before it starts." />
        <Section title="At home">
            {d.lan.on && d.lan.ip ? (
                <div className="flex gap-3 items-center flex-wrap">
                    <div className="flex-1 min-w-[240px] text-sm">
                        <b>{d.lan.ip}</b> · its own address from your router, the same every time<br />
                        <span className="text-xs text-muted-foreground">Phones, TVs and its apps find it like any device at home. Needs this machine on a network cable.</span>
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
                title="Give it its own address on the home network"
                hint={!d.lan.system ? 'Turned off for this machine (Host area → NAS & storage).' : !d.lan.ready ? d.lan.why : !d.lan.can ? 'This app runs on this machine\'s own network, so it can\'t have an address of its own.' : `Off: it uses this machine's address and a port (${hostAddr}).`}
            />
        </Section>
        <Section title="From anywhere">
            <div className="flex flex-col gap-2">
                <RadioCard name="way" checked={way === 'home'} onChange={() => setWay('home')} title="Only at home" hint="Nobody outside your home network can reach it." />
                <RadioCard name="way" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={playitHint} />
                <RadioCard name="way" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding"
                    hint={<>From anywhere on your own internet address. gmAdmin asks your router (UPnP or NAT-PMP); if it doesn't answer, it tells you what to set up in it.
                        {d.net.way === 'forward' && fw?.problem && <><br /><span className="text-amber-300">{fw.problem}</span></>}
                        {d.net.way === 'forward' && !fw?.problem && outside && <> Now: <code>{outside.replace(/^https?:\/\//, '')}</code></>}</>} />
                <RadioCard name="way" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS"
                    hint={<>{domain.trim() || 'app.example.com'}. Point it to this machine at your domain's DNS; gmAdmin gets the certificate.</>} />
                {way === 'domain' && (
                    <div className="flex flex-col gap-1.5 max-w-[420px] pl-1">
                        <label htmlFor="app-domain" className="text-sm font-medium">Web address</label>
                        <Input id="app-domain" placeholder="jellyfin.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
                    </div>
                )}
            </div>
            <p className="text-xs text-muted-foreground m-0">The app gets its address in the settings of its compose file that hold it, and as <code>{'${GMADMIN_ADDRESS}'}</code>.</p>
            <div><Button disabled={saving || !changed} onClick={save}>{saving ? 'Saving…' : 'Save and restart'}</Button></div>
        </Section>
    </>;
}
