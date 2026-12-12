import { Link } from 'wouter';
import { Loader2Icon, LockIcon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Meter, PageHeading, Section, StatusPill, Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog, useOpenPromptDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';

export type NodeMeasured = {
    at: number, memoryTotal: number, diskTotal: number, cpuThreads: number, memoryUsed: number, diskUsed: number, cpuUsed: number,
    ownMemoryPeak: number, ownCpuPeak: number, ownDisk: number, os?: string, online: boolean, starting?: boolean, error?: string,
};
export type HostNode = {
    ways: import('@/pages/address/bits').Ways;
    ownPorts: { panel: number | null, agent: number | null, wings: number, sftp: number };
    id: number, name: string, fqdn: string, publicIp: string, local: boolean, memory: number, disk: number, cpu: number,
    usage: { servers: number }, groupId: number | null, groupName: string | null, autoSize: boolean, headroomOff: boolean,
    wholeAllowed: boolean, wholeUser: { id: number, username: string, since: number | null } | null,
    measured: NodeMeasured | null, headroom: { memory: number, disk: number, cpu: number } | null,
    portsInUse: { ports: string, server: string }[],
};
export type NodeGroup = { id: number, name: string, nodes: { id: number, name: string }[], prices: Record<string, number> };

/** 1.5 GB, 512 MB */
export const fmtMb = (mb: number) => mb >= 1024 ? `${+(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB` : `${Math.round(mb)} MB`;
/** 0.5 CPU, 1 CPU (100 = one thread) */
export const fmtCpu = (c: number) => `${+(c / 100).toFixed(1)} CPU`;
export const headroomText = (h: HostNode['headroom']) => !h ? 'Not measured yet' : !h.memory && !h.disk && !h.cpu ? 'Nothing (turned off)'
    : [`${fmtMb(h.memory)} RAM`, fmtCpu(h.cpu), h.disk ? fmtMb(h.disk) : ''].filter(Boolean).join(' · ');
const pct = (a: number, b: number) => b ? Math.round(a / b * 100) : 0;

function NodeCard({ n }: { n: HostNode }) {
    const m = n.measured;
    const online = !!m?.online;
    return (
        <Section
            title={<span className="inline-flex gap-2 items-center flex-wrap">{n.name}<StatusPill kind={online ? 'online' : m?.starting ? 'starting' : 'offline'} />{n.groupName && <Tag tone="blue">{n.groupName}</Tag>}</span>}
            extra={<Link href={`/host/nodes/${n.id}`} className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">Settings</Link>}
        >
            <div className="text-sm text-muted-foreground" data-node={n.name}>
                Players join on <b className="text-foreground">{n.publicIp === '0.0.0.0' ? n.fqdn : n.publicIp}</b> · Wings · {n.usage.servers} server{n.usage.servers === 1 ? '' : 's'}
                {!online && m?.starting ? ' · Starting with gmAdmin…' : !online && m?.error ? <span className="text-destructive-inline"> · Not answering: {m.error}</span> : !m ? ' · Not measured yet' : null}
            </div>
            {n.wholeUser && (
                <div className="rounded-xl border border-blue-800 bg-blue-950 px-3 py-2.5 text-sm">
                    <LockIcon className="inline size-3.5 text-blue-300 mr-1.5" /><b>Whole node · {n.wholeUser.username}</b>
                    <span className="text-xs text-muted-foreground"> — other accounts' servers never go here</span>
                </div>
            )}
            {m && m.memoryTotal > 0 && (
                <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                    <div><div className="text-sm mb-1">CPU {pct(m.cpuUsed, m.cpuThreads * 100)}%</div><Meter pct={pct(m.cpuUsed, m.cpuThreads * 100)} /></div>
                    <div><div className="text-sm mb-1">RAM {fmtMb(m.memoryUsed)} / {fmtMb(m.memoryTotal)}</div><Meter pct={pct(m.memoryUsed, m.memoryTotal)} /></div>
                    {m.diskTotal
                        ? <div><div className="text-sm mb-1">Storage {fmtMb(m.diskUsed)} / {fmtMb(m.diskTotal)}</div><Meter pct={pct(m.diskUsed, m.diskTotal)} /></div>
                        : <div className="text-sm">Storage: the machine doesn't report it{n.disk ? ` (${fmtMb(n.disk)} set for servers)` : ' (set it in Settings)'}</div>}
                </div>
            )}
            <div className="text-sm"><b>Kept free for the machine itself:</b> {headroomText(n.headroom)} <span className="text-xs text-muted-foreground">(measured from what this machine uses on its own)</span></div>
            <div>
                <div className="text-sm font-semibold mb-1">Ports in use</div>
                {n.portsInUse.length ? (
                    <ul className="m-0 pl-[18px]">
                        {n.portsInUse.map((p) => <li key={p.ports + p.server} className="font-mono text-[12.5px] py-[3px]">{p.ports} {p.server}</li>)}
                    </ul>
                ) : <div className="text-sm text-muted-foreground">None yet.</div>}
            </div>
        </Section>
    );
}

/**
 * Host area > Nodes: the machines, their node classes, what they use and keep free, and the ports servers use there
 */
export default function HostNodesPage() {
    const nodes = useApi<HostNode[]>('/hosting/nodes', { refreshInterval: 15_000 });
    const shop = useApi<{ products: { name: string, locations: { nodeId: number, sold: boolean }[] }[] }>('/hosting/shop');
    const groups = useApi<NodeGroup[]>('/hosting/node-groups');
    const openPrompt = useOpenPromptDialog();
    const openConfirm = useOpenConfirmDialog();
    const refresh = () => { groups.mutate(); nodes.mutate(); };

    const newGroup = () => openPrompt({
        title: 'New node class', message: 'Stronger machines go in their own class; accounts buy access to it (Pricing).', placeholder: 'Premium', submitLabel: 'Add',
        onSubmit: async (name) => { if (await act('POST', '/hosting/node-groups', { name }, `${name} added.`)) refresh(); },
    });
    const editGroup = (g: NodeGroup) => openPrompt({
        title: `Rename ${g.name}`, defaultValue: g.name, submitLabel: 'Save',
        onSubmit: async (name) => { if (await act('PATCH', `/hosting/node-groups/${g.id}`, { name }, 'Saved.')) refresh(); },
    });
    const deleteGroup = (g: NodeGroup) => openConfirm({
        title: `Delete ${g.name}?`, message: 'The node class goes away. It has no nodes.', actionLabel: 'Delete node class', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/node-groups/${g.id}`, undefined, 'Node class deleted.')) refresh(); },
    });

    return <>
        <PageHeading
            title="Nodes"
            sub="Machines that run game servers and apps. This machine is always the first one."
            actions={<Link href="/host/nodes/add" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-amber-500 hover:bg-amber-400 text-amber-950"><PlusIcon className="size-4 mr-2" />Add a machine</Link>}
        />
        <Section title="Node classes" extra={<Button variant="outline" size="sm" onClick={newGroup}><PlusIcon className="size-4 mr-1.5" />New node class</Button>}>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Node class</th><th>Nodes</th><th>Plans sold on it</th><th></th></tr></thead>
                    <tbody>
                        {(groups.data ?? []).map((g) => (
                            <tr key={g.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-group={g.name}>
                                <td className="font-semibold">{g.name}</td>
                                <td>{g.nodes.map((x) => x.name).join(', ') || '—'}</td>
                                <td>{(shop.data?.products ?? []).filter((pr) => pr.locations.some((l) => l.sold && g.nodes.some((x) => x.id === l.nodeId))).map((pr) => pr.name).join(', ') || <Link href="/host/shop" className="underline">None yet</Link>}</td>
                                <td><div className="flex gap-2 flex-wrap justify-end">
                                    <Button variant="outline" size="sm" onClick={() => editGroup(g)}>Edit</Button>
                                    {!g.nodes.length && (groups.data?.length ?? 0) > 1 && <Button variant="outline" size="sm" className="text-destructive-inline" onClick={() => deleteGroup(g)}>Delete</Button>}
                                </div></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted-foreground m-0">New servers go on the first class an account has; gmAdmin picks the node in it. Stronger machines go in their own class, which accounts buy access to (Pricing).</p>
        </Section>
        {!nodes.data ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
            : [...nodes.data].sort((a, b) => Number(b.local) - Number(a.local) || a.name.localeCompare(b.name)).map((n) => <NodeCard key={n.id} n={n} />)}
    </>;
}
