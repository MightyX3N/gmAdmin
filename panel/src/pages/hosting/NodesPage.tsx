import { useEffect, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { txToast } from "@/components/TxToaster";
const toast = Object.assign((m: string, _o?: unknown) => { txToast.info(m); }, {
    success: (m: string) => txToast.success(m),
    error: (m: string, _o?: unknown) => txToast.error({ title: "Error", msg: m }),
});
import { CheckCircle2Icon, CpuIcon, Loader2Icon, PlusIcon, ServerIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, formatMb, useApi } from "./api";
import { Empty, Field, SizeInput, UsageBar, PageTitle } from "./bits";

export type NodeInfo = {
    configOutdated?: boolean;
    configRemote?: string | null;
    id: number;
    uuid: string;
    name: string;
    fqdn: string;
    scheme: string;
    daemonPort: number;
    sftpPort: number;
    publicIp: string;
    memory: number;
    disk: number;
    acceptsNew: boolean;
    local: boolean;
    autoPorts?: boolean;
    usage: { memoryRunning: number, disk: number, servers: number };
    ports: { total: number, free: number };
};

export type MachineInfo = { memoryTotal: number, diskTotal: number };

/** "Use all (31 GB)": fills in what the machine has, as Wings reports it */
export function UseAll({ total, onUse }: { total?: number, onUse: (mb: number) => void }) {
    if (!total) return null;
    const whole = Math.max(1, Math.floor(total / 1024)) * 1024;
    return <>The machine has {formatMb(whole)}. <button type="button" className="text-accent hover:underline" onClick={() => onUse(whole)}>Use all of it</button></>;
}

export function NodeForm({ node, onSaved, submitLabel, machine }: { node?: NodeInfo, onSaved: (n: NodeInfo) => void, submitLabel: string, machine?: MachineInfo }) {
    const [name, setName] = useState(node?.name ?? '');
    const [fqdn, setFqdn] = useState(node?.fqdn ?? '');
    const [scheme, setScheme] = useState(node?.scheme ?? 'http');
    const [daemonPort, setDaemonPort] = useState(String(node?.daemonPort ?? 40122));
    const [sftpPort, setSftpPort] = useState(String(node?.sftpPort ?? 2022));
    const [publicIp, setPublicIp] = useState(node?.publicIp ?? '');
    const [memory, setMemory] = useState<number | null>(node?.memory ?? 16384);
    const [disk, setDisk] = useState<number | null>(node?.disk ?? 204800);
    const [acceptsNew, setAcceptsNew] = useState(node?.acceptsNew ?? true);
    const [busy, setBusy] = useState(false);
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const body = { name, fqdn, scheme, daemonPort: Number(daemonPort), sftpPort: Number(sftpPort), publicIp: publicIp || '0.0.0.0', memory, disk, acceptsNew };
        const out = node
            ? await act<NodeInfo>('PATCH', `/hosting/nodes/${node.id}`, body, 'Node saved')
            : await act<NodeInfo>('POST', '/hosting/nodes', body, 'Node added');
        setBusy(false);
        if (out) onSaved(out);
    };
    return (
        <form onSubmit={save} className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Frankfurt 1" required /></Field>
                {!node?.local && <Field label="Address" hint="The domain or IP gmAdmin uses to reach Wings on this machine.">
                    <Input value={fqdn} onChange={(e) => setFqdn(e.target.value)} placeholder="node1.example.com" required />
                </Field>}
                {!node?.local && <Field label="Wings uses HTTPS" hint="On if Wings has a certificate (needed when gmAdmin itself is on HTTPS and on another machine).">
                    <div className="h-10 flex items-center"><Switch checked={scheme === 'https'} onCheckedChange={(v) => setScheme(v ? 'https' : 'http')} /></div>
                </Field>}
                <Field label="Public IP for players" hint="Shown as the server address. Leave empty to show the address above.">
                    <Input value={publicIp === '0.0.0.0' ? '' : publicIp} onChange={(e) => setPublicIp(e.target.value)} placeholder="203.0.113.5" />
                </Field>
                {!node?.local && <Field label="Wings port"><Input inputMode="numeric" value={daemonPort} onChange={(e) => setDaemonPort(e.target.value.replace(/\D/g, ''))} /></Field>}
                {!node?.local && <Field label="SFTP port"><Input inputMode="numeric" value={sftpPort} onChange={(e) => setSftpPort(e.target.value.replace(/\D/g, ''))} /></Field>}
                <Field label="RAM for servers" hint={<>How much RAM running servers may use together. <UseAll total={machine?.memoryTotal} onUse={setMemory} /></>}>
                    <SizeInput value={memory} onChange={setMemory} />
                </Field>
                <Field label="Storage for servers" hint={<UseAll total={machine?.diskTotal} onUse={setDisk} />}><SizeInput value={disk} onChange={setDisk} /></Field>
            </div>
            <label className="flex items-center justify-between gap-3 text-sm">
                <span><span className="font-medium">Takes new servers</span><br /><span className="text-muted-foreground">Off: existing servers keep running, new ones go to other nodes.</span></span>
                <Switch checked={acceptsNew} onCheckedChange={setAcceptsNew} />
            </label>
            <div className="flex justify-end">
                <Button type="submit" disabled={busy}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}{submitLabel}</Button>
            </div>
        </form>
    );
}

export type LocalNodeState = { available: false } | {
    available: true;
    nodeId: number | null;
    online: boolean;
    dockerSocket: boolean;
    defaults: { name: string, publicIp: string, publicIpSource: 'request' | 'internet' | 'lan', ports: string, memory: number, disk: number, reportedBy: 'wings' | 'machine' } | null;
};

/**
 * Adds the machine gmAdmin runs on as a node (Wings is built into gmAdmin)
 */
export function LocalNodeDialog({ state, open, onOpenChange, onAdded }: {
    state: Extract<LocalNodeState, { available: true }>, open: boolean, onOpenChange: (o: boolean) => void, onAdded: (id: number) => void,
}) {
    const d = state.defaults;
    const [name, setName] = useState(d?.name ?? '');
    const [memory, setMemory] = useState<number | null>(d?.memory ?? null);
    const [disk, setDisk] = useState<number | null>(d?.disk ?? null);
    const [publicIp, setPublicIp] = useState(d?.publicIp ?? '');
    const [ports, setPorts] = useState(d?.ports ?? '');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!d) return;
        setName(d.name); setMemory(d.memory); setDisk(d.disk); setPublicIp(d.publicIp); setPorts(d.ports);
    }, [d?.name, d?.memory, d?.disk, d?.publicIp]);
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const out = await act<{ nodeId: number, portsAdded: number, portsInUse: number[] }>('POST', '/hosting/local-node', { name, memory, disk, publicIp, ports });
        setBusy(false);
        if (!out) return;
        if (out.portsInUse.length) {
            toast(`Skipped port(s) already used by something else on this machine: ${out.portsInUse.join(', ')}`, { duration: 8000 });
        }
        toast.success(`This machine is now a node with ${out.portsAdded} port(s)`);
        onAdded(out.nodeId);
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Use this machine as a node</DialogTitle>
                    <DialogDescription>
                        Game servers run on the machine gmAdmin runs on. Wings is built into gmAdmin, so there's nothing to install or copy.
                    </DialogDescription>
                </DialogHeader>
                {!d ? <div className="flex justify-center py-8"><Loader2Icon className="size-6 animate-spin" /></div> : (
                    <form onSubmit={submit} className="grid gap-4">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
                            <Field label="Address for players" hint={d.publicIpSource === 'internet'
                                ? 'Your public IP, as the internet sees it. Players join servers on it. A domain pointing here works too.'
                                : d.publicIpSource === 'lan'
                                    ? "This machine's IP on the local network: only players on that network can join on it. Use your public IP or a domain for everyone else."
                                    : 'Players join servers on this address: your public IP or a domain.'}>
                                <Input value={publicIp} onChange={(e) => setPublicIp(e.target.value)} placeholder="203.0.113.5" />
                            </Field>
                            <Field label="RAM for servers" hint={`The machine has ${formatMb(d.memory)}. Lower it if the machine also runs other things.`}>
                                <SizeInput value={memory} onChange={setMemory} />
                            </Field>
                            <Field label="Storage for servers" hint={d.reportedBy === 'wings' ? `The disk Wings stores servers on has ${formatMb(d.disk)}.` : `This machine's disk has ${formatMb(d.disk)}.`}>
                                <SizeInput value={disk} onChange={setDisk} />
                            </Field>
                        </div>
                        <Field label="Ports for game servers (optional)" hint="Empty: each server gets free ports picked for it (its game's usual port when it's free). Or only these, like 27015-27030, 25565. Each server's page says which ports to open for players.">
                            <Input value={ports} onChange={(e) => setPorts(e.target.value)} placeholder="Automatic" />
                        </Field>
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Not now</Button>
                            <Button type="submit" disabled={busy}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Use this machine</Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

export default function NodesPage() {
    const nodesSwr = useApi<NodeInfo[]>('/hosting/nodes', { refreshInterval: 10000 });
    const [open, setOpen] = useState(false);
    const [, navigate] = useLocation();
    const search = useSearch();
    const localSwr = useApi<LocalNodeState>('/hosting/local-node', { refreshInterval: (s) => s?.available && !s.nodeId && !s.online ? 3000 : 0 });
    const local = localSwr.data?.available ? localSwr.data : null;
    const [localOpen, setLocalOpen] = useState(false);
    //right after the first-run setup, offer it straight away
    useEffect(() => {
        if (local && !local.nodeId && new URLSearchParams(search).get('local') === '1') {
            setLocalOpen(true);
            navigate('/nodes', { replace: true });
        }
    }, [!!local, local?.nodeId, search]);
    return (
        <div className="w-full px-2 md:px-0 mb-10">
            <PageTitle title="Nodes" icon={<CpuIcon />}>
                <Button onClick={() => setOpen(true)}><PlusIcon className="size-4 mr-1" /> Add node</Button>
            </PageTitle>
            <p className="text-sm text-muted-foreground mb-4 max-w-3xl">
                A node is a machine that runs game servers with Wings. Add the machine here, then install Wings on it with the config gmAdmin gives you.
            </p>
            {local && !local.nodeId && (
                <Card className="p-4 mb-5 flex flex-wrap items-center gap-4 border-accent/50">
                    <ServerIcon className="size-8 text-accent shrink-0" />
                    <div className="grow basis-64">
                        <div className="font-semibold">Run game servers on this machine</div>
                        <p className="text-sm text-muted-foreground">
                            Wings is built into gmAdmin. Use this machine as a node, with no install or config to copy.{' '}
                            {local.online
                                ? <span className="text-success-inline inline-flex items-center gap-1"><CheckCircle2Icon className="size-3.5" /> Wings is ready.</span>
                                : <span className="inline-flex items-center gap-1"><Loader2Icon className="size-3.5 animate-spin" /> Waiting for Wings to start…</span>}
                        </p>
                    </div>
                    <Button onClick={() => setLocalOpen(true)}>Use this machine</Button>
                </Card>
            )}
            {local && !local.nodeId && (
                <LocalNodeDialog state={local} open={localOpen} onOpenChange={setLocalOpen} onAdded={(id) => {
                    setLocalOpen(false); localSwr.mutate(); nodesSwr.mutate(); navigate(`/nodes/${id}`);
                }} />
            )}
            {nodesSwr.isLoading ? (
                <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin" /></div>
            ) : !nodesSwr.data?.length ? (
                <Card><Empty icon={<CpuIcon />} title="No nodes yet">{local ? 'Use this machine, or add another machine, to start hosting servers.' : 'Add your first machine to start hosting servers.'}</Empty></Card>
            ) : (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {nodesSwr.data.map((n) => (
                        <Link key={n.id} href={`/nodes/${n.id}`} className="block min-w-0">
                            <Card className="p-4 grid grid-cols-[minmax(0,1fr)] gap-3 hover:border-accent/60 transition-colors">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="font-semibold truncate">{n.name}</div>
                                        <div className="text-xs text-muted-foreground font-mono">
                                            {n.local
                                                ? <>Players join on <span className="whitespace-nowrap">{n.publicIp !== '0.0.0.0' ? n.publicIp : n.fqdn}</span></>
                                                : <span className="break-all">{`${n.scheme}://${n.fqdn}:${n.daemonPort}`}</span>}
                                        </div>
                                    </div>
                                    {n.local && <span className="text-[10px] font-semibold uppercase tracking-wider rounded bg-accent/20 text-accent px-1.5 py-0.5 shrink-0">This machine</span>}
                                    {!n.acceptsNew && <span className="text-[10px] font-semibold uppercase tracking-wider rounded bg-warning/20 text-warning-inline px-1.5 py-0.5 shrink-0">No new servers</span>}
                                </div>
                                <UsageBar label="RAM (running)" used={n.usage.memoryRunning} limit={n.memory} />
                                <UsageBar label="Storage" used={n.usage.disk} limit={n.disk} />
                                <div className="text-xs text-muted-foreground">{n.usage.servers} server(s) · {n.autoPorts ? 'ports picked for each server' : `${n.ports.free} of ${n.ports.total} ports free`}</div>
                            </Card>
                        </Link>
                    ))}
                </div>
            )}
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>Add a node</DialogTitle>
                        <DialogDescription>After adding it, the node's page shows how to install Wings and its config.</DialogDescription>
                    </DialogHeader>
                    <NodeForm submitLabel="Add node" onSaved={(n) => { setOpen(false); nodesSwr.mutate(); navigate(`/nodes/${n.id}`); }} />
                    <DialogFooter />
                </DialogContent>
            </Dialog>
        </div>
    );
}
