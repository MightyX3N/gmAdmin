import { useState } from "react";
import { Link, useLocation } from "wouter";
import { CpuIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, useApi } from "../../api";
import { PageTitle } from "../../components/Layout";
import { Empty, Field, SizeInput, UsageBar } from "../../components/bits";

export type NodeInfo = {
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
    usage: { memoryRunning: number, disk: number, servers: number };
    ports: { total: number, free: number };
};

export function NodeForm({ node, onSaved, submitLabel }: { node?: NodeInfo, onSaved: (n: NodeInfo) => void, submitLabel: string }) {
    const [name, setName] = useState(node?.name ?? '');
    const [fqdn, setFqdn] = useState(node?.fqdn ?? '');
    const [scheme, setScheme] = useState(node?.scheme ?? 'http');
    const [daemonPort, setDaemonPort] = useState(String(node?.daemonPort ?? 8080));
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
            ? await act<NodeInfo>('PATCH', `/api/admin/nodes/${node.id}`, body, 'Node saved')
            : await act<NodeInfo>('POST', '/api/admin/nodes', body, 'Node added');
        setBusy(false);
        if (out) onSaved(out);
    };
    return (
        <form onSubmit={save} className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Frankfurt 1" required /></Field>
                <Field label="Address" hint="The domain or IP the hub uses to reach Wings on this machine.">
                    <Input value={fqdn} onChange={(e) => setFqdn(e.target.value)} placeholder="node1.example.com" required />
                </Field>
                <Field label="Wings uses HTTPS" hint="On if Wings has a certificate (needed when the hub itself is on HTTPS and on another machine).">
                    <div className="h-10 flex items-center"><Switch checked={scheme === 'https'} onCheckedChange={(v) => setScheme(v ? 'https' : 'http')} /></div>
                </Field>
                <Field label="Public IP for players" hint="Shown as the server address. Leave empty to show the address above.">
                    <Input value={publicIp === '0.0.0.0' ? '' : publicIp} onChange={(e) => setPublicIp(e.target.value)} placeholder="203.0.113.5" />
                </Field>
                <Field label="Wings port"><Input inputMode="numeric" value={daemonPort} onChange={(e) => setDaemonPort(e.target.value.replace(/\D/g, ''))} /></Field>
                <Field label="SFTP port"><Input inputMode="numeric" value={sftpPort} onChange={(e) => setSftpPort(e.target.value.replace(/\D/g, ''))} /></Field>
                <Field label="RAM for servers" hint="How much of the machine's RAM running servers may use together."><SizeInput value={memory} onChange={setMemory} /></Field>
                <Field label="Storage for servers"><SizeInput value={disk} onChange={setDisk} /></Field>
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

export default function NodesPage() {
    const nodesSwr = useApi<NodeInfo[]>('/api/admin/nodes', { refreshInterval: 10000 });
    const [open, setOpen] = useState(false);
    const [, navigate] = useLocation();
    return (
        <div>
            <PageTitle title="Nodes" icon={<CpuIcon />}>
                <Button onClick={() => setOpen(true)}><PlusIcon className="size-4 mr-1" /> Add node</Button>
            </PageTitle>
            <p className="text-sm text-muted-foreground -mt-3 mb-5 max-w-3xl">
                A node is a machine that runs game servers with Wings. Add the machine here, then install Wings on it with the config the hub gives you.
            </p>
            {nodesSwr.isLoading ? (
                <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin" /></div>
            ) : !nodesSwr.data?.length ? (
                <Card><Empty icon={<CpuIcon />} title="No nodes yet">Add your first machine to start hosting servers.</Empty></Card>
            ) : (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {nodesSwr.data.map((n) => (
                        <Link key={n.id} href={`/admin/nodes/${n.id}`}>
                            <Card className="p-4 grid gap-3 hover:border-accent/60 transition-colors">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="font-semibold truncate">{n.name}</div>
                                        <div className="text-xs text-muted-foreground font-mono truncate">{n.scheme}://{n.fqdn}:{n.daemonPort}</div>
                                    </div>
                                    {!n.acceptsNew && <span className="text-[10px] font-semibold uppercase tracking-wider rounded bg-warning/20 text-warning-inline px-1.5 py-0.5 shrink-0">No new servers</span>}
                                </div>
                                <UsageBar label="RAM (running)" used={n.usage.memoryRunning} limit={n.memory} />
                                <UsageBar label="Storage" used={n.usage.disk} limit={n.disk} />
                                <div className="text-xs text-muted-foreground">{n.usage.servers} server(s) · {n.ports.free} of {n.ports.total} ports free</div>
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
                    <NodeForm submitLabel="Add node" onSaved={(n) => { setOpen(false); nodesSwr.mutate(); navigate(`/admin/nodes/${n.id}`); }} />
                    <DialogFooter />
                </DialogContent>
            </Dialog>
        </div>
    );
}
