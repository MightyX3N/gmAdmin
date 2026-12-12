import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { PageHeading, Section } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { fmtCpu, fmtMb, type HostNode, type NodeGroup } from './HostNodesPage';
import type { Ways } from '@/pages/address/bits';

function Check({ id, checked, onChange, children, hint }: { id: string, checked: boolean, onChange: (v: boolean) => void, children: React.ReactNode, hint?: string }) {
    return (
        <label htmlFor={id} className="flex gap-2.5 items-start text-sm cursor-pointer">
            <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
            <span>{children}{hint && <span className="block text-xs text-muted-foreground mt-0.5">{hint}</span>}</span>
        </label>
    );
}
const Stat = ({ label, value, note }: { label: string, value: string, note?: string }) => (
    <div className="rounded-xl border bg-background p-3"><div className="text-xs text-muted-foreground">{label}</div><b>{value}</b>{note && <div className="text-xs text-muted-foreground">{note}</div>}</div>
);

/**
 * Host area > Nodes > a node's settings: its node class and players' address, and what it keeps free
 */
export default function HostNodeEditPage({ id }: { id: number }) {
    const swr = useApi<HostNode>(`/hosting/nodes/${id}`);
    const groups = useApi<NodeGroup[]>('/hosting/node-groups');
    const openConfirm = useOpenConfirmDialog();
    const [groupId, setGroupId] = useState<number | ''>('');
    const [publicIp, setPublicIp] = useState('');
    const [headroomOff, setHeadroomOff] = useState(false);
    const [wholeAllowed, setWholeAllowed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [diskGb, setDiskGb] = useState('');
    const [ways, setWays] = useState<Ways | null>(null);
    const extWays = useApi<{ ways: { key: string, name: string, from: string, carries: string[] }[] }>('/hosting/ways/extensions');
    useEffect(() => {
        if (!swr.data) return;
        setGroupId(swr.data.groupId ?? '');
        setPublicIp(swr.data.publicIp === '0.0.0.0' ? '' : swr.data.publicIp);
        setHeadroomOff(swr.data.headroomOff);
        setWholeAllowed(swr.data.wholeAllowed);
        setDiskGb(swr.data.disk ? String(Math.round(swr.data.disk / 1024)) : '');
        setWays(swr.data.ways);
    }, [swr.data?.id]);

    const n = swr.data;
    if (!n) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    const m = n.measured;
    const save = async () => {
        setSaving(true);
        const noDisk = !n.measured?.diskTotal;
        const out = await act('PATCH', `/hosting/nodes/${n.id}`, {
            groupId: groupId || undefined, publicIp: publicIp.trim() || '0.0.0.0', headroomOff, wholeAllowed,
            ...(noDisk && diskGb.trim() ? { disk: Math.round(Number(diskGb) * 1024) } : {}),
        }, 'Saved.');
        //how servers and apps on it can be reached
        if (out && ways && JSON.stringify(ways) !== JSON.stringify(n.ways)) await act('PUT', `/hosting/nodes/${n.id}/ways`, { ways });
        setSaving(false);
        if (out) swr.mutate();
    };
    const remove = () => openConfirm({
        title: `Remove ${n.name}?`, message: 'gmAdmin stops using this machine. Wings keeps running on it until you remove it there.', actionLabel: 'Remove node', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/nodes/${n.id}`, undefined, `${n.name} removed.`)) navigate('/host/nodes'); },
    });
    const sub = m?.memoryTotal
        ? [n.publicIp === '0.0.0.0' ? n.fqdn : n.publicIp, `${fmtMb(m.memoryTotal)} RAM`, `${m.cpuThreads} CPU thread${m.cpuThreads === 1 ? '' : 's'}`, m.diskTotal ? fmtMb(m.diskTotal) : '', m.os].filter(Boolean).join(' · ')
        : n.fqdn;

    return <>
        <Link href="/host/nodes" className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground"><ChevronLeftIcon className="size-4" />Nodes</Link>
        <PageHeading title={n.name} sub={sub} actions={<>
            <Button variant="outline" asChild><Link href={`/host/nodes/${n.id}/allocations`}>Allocations</Link></Button>
            <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={saving} onClick={save}>Save</Button>
        </>} />
        <Section title="Node class">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="ne-group" className="text-sm font-medium">Node class</label>
                    <select id="ne-group" className="h-10 rounded-md border bg-background px-3 text-sm" value={groupId} onChange={(e) => setGroupId(Number(e.target.value))}>
                        {(groups.data ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </select>
                </div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="ne-ip" className="text-sm font-medium">Address for players</label>
                    <Input id="ne-ip" value={publicIp} placeholder={n.fqdn} onChange={(e) => setPublicIp(e.target.value)} />
                </div>
            </div>
        </Section>
        <Section title="Kept free for the machine">
            <p className="text-sm m-0">gmAdmin measures what this machine needs for itself (the system, Docker, Wings{n.local ? ', gmAdmin' : ''}) and keeps that much free, plus a margin. Servers and apps get the rest.</p>
            {m && n.headroom ? (
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))]">
                    <Stat label="RAM" value={fmtMb(n.headroom.memory)} note={`uses ${fmtMb(m.ownMemoryPeak)} on its own`} />
                    <Stat label="CPU" value={fmtCpu(n.headroom.cpu)} note={`uses up to ${fmtCpu(m.ownCpuPeak)} on its own`} />
                    {m.diskTotal ? <Stat label="Storage" value={fmtMb(n.headroom.disk)} note="for images and updates" /> : null}
                </div>
            ) : <div className="text-sm text-muted-foreground">Not measured yet: gmAdmin measures it as soon as the machine answers.</div>}
 {m?.online && !m.diskTotal && (
                <div className="flex flex-col gap-1.5 max-w-xs">
                    <label htmlFor="ne-disk" className="text-sm font-medium">Storage for servers (GB)</label>
                    <Input id="ne-disk" inputMode="numeric" value={diskGb} onChange={(e) => setDiskGb(e.target.value.replace(/[^\d.]/g, ''))} />
                    <span className="text-xs text-muted-foreground">This machine doesn't tell Wings how big its disk is, so set how much servers can use.</span>
                </div>
            )}
            <Check id="ne-off" checked={headroomOff} onChange={setHeadroomOff} hint="Everything goes to servers. The machine can run out of memory and stop servers when it does.">Don't keep anything free on this node</Check>
            <div className="text-xs text-muted-foreground">Servers can use {fmtMb(n.memory)} RAM, {fmtMb(n.disk)} storage and {fmtCpu(n.cpu)} here.</div>
        </Section>
        {ways && (
            <Section title="How servers and apps on it can be reached">
                <div className="flex flex-col gap-2.5">
                    {([['local', 'Local network', ''], ['playit', 'playit.gg', 'Needs playit.gg connected (Sharing online).'], ['forward', 'Port forwarding', 'The router of this machine is asked (UPnP or NAT-PMP); off when you don\'t control the router.'],
                        ['cloudflare', 'Cloudflare Tunnel (web pages)', 'Needs a domain on Cloudflare (Settings → Domains), its token with Cloudflare Tunnel: Edit. For apps\' pages and gmAdmin; not for games.'],
                        ['https', 'A web address with HTTPS (apps)', 'On this machine\'s ports 80 and 443.'], ['hostDomains', 'Names on the host\'s domains', 'Settings → Domains.'], ['ownDomains', 'Own domains', 'Owners point their own domain here.']] as [string, string, string][]).map(([k, t, h]) => (
                        <Check key={k} id={`ne-way-${k}`} checked={!!ways[k]} onChange={(v) => setWays({ ...ways, [k]: v })} hint={h || undefined}>{t}</Check>
                    ))}
                    {(extWays.data?.ways ?? []).map((x) => (
                        <Check key={x.key} id={`ne-way-${x.key}`} checked={!!ways[x.key]} onChange={(v) => setWays({ ...ways, [x.key]: v })}
                            hint={`${x.carries.map((c) => (c === 'http' ? 'web pages' : c.toUpperCase())).join(', ')}, from the ${x.from} extension.`}>{x.name} (extension)</Check>
                    ))}
                </div>
                <p className="m-0 text-xs text-muted-foreground">Turned off: not offered on Address pages or when adding. A server or app already using one is asked to pick another. New nodes start with the default in Settings. Extensions can add more ways (Host area → Extensions).</p>
            </Section>
        )}
        <Section title="gmAdmin's own ports on it">
            <div className="text-sm">{[n.ownPorts.panel && `gmAdmin ${n.ownPorts.panel}`, n.ownPorts.agent && `its agent ${n.ownPorts.agent}`, `Wings (runs game servers) ${n.ownPorts.wings}`, `Wings' file transfer ${n.ownPorts.sftp}`].filter(Boolean).join(' · ')}</div>
            <p className="m-0 text-xs text-muted-foreground">Kept off the common ports (80, 443, 8080…) so apps can have them. When an app asks for one of these, it says which part of gmAdmin has it.</p>
        </Section>
        {!n.local && (
            <div><Button variant="outline" className="text-destructive-inline" onClick={remove} disabled={n.usage.servers > 0} title={n.usage.servers ? 'Move or delete its servers first' : undefined}>Remove node</Button></div>
        )}
    </>;
}
