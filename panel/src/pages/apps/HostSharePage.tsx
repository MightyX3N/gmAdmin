import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StackTable, StatusPill } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, api, useApi } from '@/pages/hosting/api';
import { AgentOrError } from './AgentCard';

type Tunnel = { id: number, kind: string, appId?: string, appName?: string, serverName?: string, name: string, localPort?: number, proto: string, address: string, secure?: string, canRemove: boolean };
type Forward = { name: string, port: number, proto: string, ok: boolean, error?: string };
type ShareResp = {
    playit: { linked: boolean, agentRunning: boolean, premium: boolean, problem?: string };
    tunnels: Tunnel[];
    router: { router?: { way: 'upnp' | 'natpmp' | 'manual', gateway: string, external: string, error?: string }, forwards?: Forward[], hostIp?: string, error?: string };
    servers: { name: string, uuid: string, port: number }[];
    node: { id: number, name: string };
};

const protoText = (p: string) => p === 'both' ? 'TCP + UDP' : p.toUpperCase();

/** Share a port: a game server here, or any port of this machine */
function PortForm({ servers, button, onSubmit }: { servers: ShareResp['servers'], button: string, onSubmit: (body: object) => Promise<unknown> }) {
    const [server, setServer] = useState('');
    const [port, setPort] = useState('');
    const [proto, setProto] = useState('both');
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        setBusy(true);
        const ok = await onSubmit(server ? { server } : { port: Number(port), proto, name: name.trim() });
        setBusy(false);
        if (ok) { setPort(''); setName(''); setServer(''); }
    };
    const id = button.replace(/\W/g, '');
    return <>
        <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
            {servers.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    <label htmlFor={`${id}-what`} className="text-sm font-medium">What</label>
                    <select id={`${id}-what`} className="h-10 rounded-md border bg-background px-3 text-sm" value={server} onChange={(e) => setServer(e.target.value)}>
                        <option value="">A port of this machine</option>
                        {servers.map((s) => <option key={s.uuid} value={s.uuid}>{s.name} (game server, port {s.port})</option>)}
                    </select>
                </div>
            )}
            {!server && <>
                <div className="flex flex-col gap-1.5"><label htmlFor={`${id}-port`} className="text-sm font-medium">Port on this machine</label><Input id={`${id}-port`} inputMode="numeric" placeholder="25565" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} /></div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor={`${id}-proto`} className="text-sm font-medium">Protocol</label>
                    <select id={`${id}-proto`} className="h-10 rounded-md border bg-background px-3 text-sm" value={proto} onChange={(e) => setProto(e.target.value)}>
                        <option value="tcp">TCP</option><option value="udp">UDP</option><option value="both">TCP and UDP</option>
                    </select>
                </div>
                <div className="flex flex-col gap-1.5"><label htmlFor={`${id}-name`} className="text-sm font-medium">Name</label><Input id={`${id}-name`} placeholder="Minecraft for friends" value={name} onChange={(e) => setName(e.target.value)} /></div>
            </>}
        </div>
        <div><Button disabled={busy || (!server && (!port || !name.trim()))} onClick={submit}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}{button}</Button></div>
    </>;
}

/** Host area → Sharing online: playit.gg, what is shared, sharing any port (game servers too), and the router */
export default function HostSharePage() {
    const swr = useApi<ShareResp>('/gmadmin/sharing', { refreshInterval: 10_000 });
    const d = swr.data;
    const openConfirm = useOpenConfirmDialog();
    const [claim, setClaim] = useState<string | null>(null);
    const [key, setKey] = useState('');
    //waiting for the claim page to be approved on playit.gg
    useEffect(() => {
        if (!claim) return;
        const t = setInterval(async () => {
            try {
                const out = await api<{ state: string }>('GET', '/gmadmin/sharing/claim');
                if (out.state === 'linked') { setClaim(null); swr.mutate(); }
            } catch { }
        }, 3000);
        return () => clearInterval(t);
    }, [claim]);
    if (!d) return swr.error
        ? <><PageHeading title="Sharing online" sub="Apps and servers reachable from anywhere, without touching your router." /><AgentOrError error={swr.error} onInstalled={() => swr.mutate()} /></>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;

    const startClaim = async () => {
        const out = await act<{ url: string }>('POST', '/gmadmin/sharing/claim', {});
        if (out?.url) { setClaim(out.url); window.open(out.url, '_blank', 'noopener'); }
    };
    const stop = (t: Tunnel) => openConfirm({
        title: `Stop sharing ${t.appName ?? t.serverName ?? t.name}?`,
        message: 'Its address on playit.gg stops working.',
        actionLabel: 'Stop sharing',
        onConfirm: async () => { await act('DELETE', `/gmadmin/sharing/tunnels/${t.id}`, undefined, 'Stopped sharing.'); swr.mutate(); },
    });
    const r = d.router.router;
    const forwards = d.router.forwards ?? [];
    const here = d.tunnels.length;

    return <>
        <PageHeading title="Sharing online" sub="Apps and servers reachable from anywhere, without touching your router." />
        <Section title="playit.gg">
            {d.playit.linked ? (
                <div className="flex gap-2.5 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[220px]">
                        <b>Connected</b>{d.playit.premium ? ' (Premium)' : ''} · the agent {d.playit.agentRunning ? 'runs' : 'doesn\'t run right now'} on {d.node.name.toLowerCase() === 'this machine' ? 'this machine' : d.node.name} · {here} of your tunnels {here === 1 ? 'is' : 'are'} used here
                        {d.playit.problem && <><br /><span className="text-amber-300 text-xs">{d.playit.problem}</span></>}
                    </span>
                    <Button variant="outline" onClick={() => openConfirm({
                        title: 'Disconnect playit.gg?', message: 'Apps and servers shared through playit.gg can\'t be reached from outside until you connect again. The tunnels stay on your playit account.',
                        actionLabel: 'Disconnect', onConfirm: async () => { await act('DELETE', '/gmadmin/sharing', undefined, 'Disconnected.'); swr.mutate(); },
                    })}>Disconnect</Button>
                </div>
            ) : <>
                <div className="text-sm">Connect your playit.gg account (free) to share apps and servers from anywhere. gmAdmin runs playit's agent on this machine.</div>
                {claim ? (
                    <div className="text-sm flex gap-2 items-center flex-wrap"><Loader2Icon className="size-4 animate-spin" />Approve it on the playit.gg page that opened. <a href={claim} target="_blank" rel="noreferrer" className="text-blue-300">Open it again</a></div>
                ) : <div><Button onClick={startClaim}>Connect playit.gg</Button></div>}
                <div className="flex gap-2 flex-wrap items-center">
                    <Input aria-label="playit secret key" placeholder="Or paste an agent secret key" value={key} onChange={(e) => setKey(e.target.value)} className="max-w-[360px]" type="password" />
                    <Button variant="outline" disabled={!key.trim()} onClick={async () => { if (await act('POST', '/gmadmin/sharing/key', { secret: key.trim() }, 'Connected.')) { setKey(''); swr.mutate(); } }}>Use key</Button>
                </div>
            </>}
        </Section>
        <Section title="Shared now">
            <StackTable>
                <table>
                    <thead><tr><th>What</th><th>Address</th><th>Port</th><th>Status</th><th></th></tr></thead>
                    <tbody>
                        {d.tunnels.map((t) => (
                            <tr key={t.id}>
                                <td data-label="What" className="font-semibold">{t.appName ?? t.serverName ?? t.name}<div className="text-xs text-muted-foreground font-normal">{t.kind === 'app' ? `App${t.name ? ` · ${t.name}` : ''}` : t.serverName ? 'Game server' : 'A port'}</div></td>
                                <td data-label="Address" className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{t.secure || t.address || 'Being made…'}</td>
                                <td data-label="Port" className="text-sm">{t.localPort ? `${t.localPort} ` : ''}{protoText(t.proto)}</td>
                                <td data-label="Status"><StatusPill kind={t.address ? 'online' : 'starting'} /></td>
                                <td>{t.canRemove && <Button size="sm" variant="outline" onClick={() => stop(t)}>Stop sharing</Button>}</td>
                            </tr>
                        ))}
                        {!d.tunnels.length && <tr><td colSpan={5} className="text-sm text-muted-foreground">Nothing is shared through playit.gg.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
        </Section>
        <Section title="Share any port">
            {d.playit.linked
                ? <PortForm servers={d.servers} button="Share it" onSubmit={async (b) => { const ok = await act('POST', '/gmadmin/sharing/ports', b, 'Shared. Its address shows in a moment.'); swr.mutate(); return ok; }} />
                : <div className="text-sm text-muted-foreground">Connect playit.gg first.</div>}
            <p className="text-xs text-muted-foreground m-0">A game server here, or something that isn't an app or server: a game on another computer at home, say.</p>
        </Section>
        <Section title="Port forwarding">
            <div className="text-sm">
                {d.router.error ? d.router.error
                    : !r ? '…'
                        : r.way === 'manual' ? <>Your router answers UPnP: <b>no</b>{r.gateway ? ` (${r.gateway})` : ''}. Forward ports in your router's settings to this machine ({d.router.hostIp}).</>
                            : <>Your router answers {r.way === 'upnp' ? 'UPnP' : 'NAT-PMP'}: <b>yes</b> ({r.gateway}). Apps and servers set to port forwarding get their ports opened by gmAdmin, and closed again when removed.{r.external ? ` Your address on the internet: ${r.external}.` : ''}</>}
            </div>
            {forwards.length > 0 && (
                <StackTable>
                    <table>
                        <thead><tr><th>What</th><th>Port</th><th>Router</th><th></th></tr></thead>
                        <tbody>
                            {forwards.map((f) => (
                                <tr key={`${f.port}${f.proto}`}>
                                    <td data-label="What" className="font-semibold">{f.name}</td>
                                    <td data-label="Port" className="text-sm">{f.port} {protoText(f.proto)}</td>
                                    <td data-label="Router" className="text-sm">{f.ok ? <StatusPill kind="online" /> : <span className="text-amber-300 text-xs">{f.error || 'Not forwarded'}</span>}</td>
                                    <td><Button size="sm" variant="outline" onClick={async () => { await act('DELETE', `/gmadmin/sharing/forwards/${f.port}?proto=${f.proto}`, undefined, 'Stopped forwarding.'); swr.mutate(); }}>Stop</Button></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
            )}
            <PortForm servers={d.servers} button="Forward it" onSubmit={async (b) => { const ok = await act('POST', '/gmadmin/sharing/forwards', b, 'Asked the router.'); swr.mutate(); return ok; }} />
        </Section>
    </>;
}
