import { useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeftIcon, CheckCircle2Icon, CopyIcon, Loader2Icon, PlusIcon, Trash2Icon, XCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { act, useApi } from "./api";
import { ConfirmButton, Field, UsageBar } from "./bits";
import { copyText } from "./bits";
import { NodeForm, type MachineInfo, type NodeInfo } from "./NodesPage";

type NodeDetail = NodeInfo & { allocations: { id: number, ip: string, port: number, serverId: number | null, serverName: string | null }[] };

const composeFile = `services:
  wings:
    image: ghcr.io/pelican/wings:latest
    restart: always
    network_mode: host
    tty: true
    environment:
      TZ: "UTC"
      WINGS_UID: 988
      WINGS_GID: 988
      WINGS_USERNAME: pelican
    volumes:
      - "/var/run/docker.sock:/var/run/docker.sock"
      - "/var/lib/docker/containers/:/var/lib/docker/containers/"
      - "/etc/pelican/:/etc/pelican/"
      - "/var/lib/pelican/:/var/lib/pelican/"
      - "/var/log/pelican/:/var/log/pelican/"
      - "/tmp/pelican/:/tmp/pelican/"
      - "/etc/ssl/certs:/etc/ssl/certs:ro"
      # for HTTPS with Let's Encrypt:
      #- "/etc/letsencrypt/:/etc/letsencrypt/"
`;

function CodeBlock({ code }: { code: string }) {
    return (
        <div className="relative">
            <pre className="rounded-md border bg-secondary/40 p-3 pr-12 text-xs font-mono overflow-x-auto whitespace-pre">{code}</pre>
            <Button size="icon" variant="ghost" className="absolute top-1.5 right-1.5 size-8" onClick={() => copyText(code)} aria-label="Copy">
                <CopyIcon className="size-4" />
            </Button>
        </div>
    );
}

export default function NodePage({ id }: { id: number }) {
    const [, navigate] = useLocation();
    const nodeSwr = useApi<NodeDetail>(`/hosting/nodes/${id}`);
    const statusSwr = useApi<{ online: boolean, version?: string, error?: string }>(`/hosting/nodes/${id}/status`, { refreshInterval: 10000 });
    const configSwr = useApi<{ yaml: string }>(`/hosting/nodes/${id}/config`);
    const machineSwr = useApi<MachineInfo>(statusSwr.data?.online ? `/hosting/nodes/${id}/machine` : null);
    const [ip, setIp] = useState('0.0.0.0');
    const [ports, setPorts] = useState('');
    const node = nodeSwr.data;
    if (nodeSwr.error) return <div className="py-16 text-center text-destructive-inline">{nodeSwr.error.message}</div>;
    if (!node) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin" /></div>;
    const status = statusSwr.data;

    const addPorts = async (e: React.FormEvent) => {
        e.preventDefault();
        const r = await act<{ added: number }>('POST', `/hosting/nodes/${id}/allocations`, { ip, ports });
        if (r) { setPorts(''); nodeSwr.mutate(); }
    };

    return (
        <div className="grid content-start gap-5 w-full px-2 md:px-0 mb-10">
            <div className="flex flex-wrap items-center gap-3">
                <Button variant="ghost" size="icon" asChild><Link href="/nodes" aria-label="Back"><ArrowLeftIcon className="size-5" /></Link></Button>
                <h1 className="text-2xl font-semibold mr-auto">{node.name}</h1>
                {!status ? <Loader2Icon className="size-4 animate-spin" /> : status.online ? (
                    <span className="flex items-center gap-1.5 text-sm text-success-inline"><CheckCircle2Icon className="size-4" /> Wings connected{status.version ? ` (${status.version})` : ''}</span>
                ) : (
                    <span className="flex items-center gap-1.5 text-sm text-destructive-inline"><XCircleIcon className="size-4" /> Wings not reachable</span>
                )}
            </div>
            {node.configOutdated && (
                <Card className="p-4 text-sm border-warning/60" data-testid="node-config-outdated">
                    gmAdmin's public address changed since this node was set up. Its Wings still talks to{' '}
                    <span className="font-mono">{node.configRemote}</span>. Copy the new config from the Install Wings tab
                    to the node's <span className="font-mono">/etc/pelican/config.yml</span> and restart Wings there.
                </Card>
            )}
            <div className="grid gap-4 md:grid-cols-3">
                <Card className="p-4"><UsageBar label="RAM (running servers)" used={node.usage.memoryRunning} limit={node.memory} /></Card>
                <Card className="p-4"><UsageBar label="Storage (all servers)" used={node.usage.disk} limit={node.disk} /></Card>
                <Card className="p-4">
                    {node.autoPorts ? (
                        <div className="grid gap-1 text-sm">
                            <span className="font-medium">Ports in use</span>
                            <span className="text-2xl font-semibold">{node.ports.total - node.ports.free}</span>
                            <span className="text-xs text-muted-foreground">Picked for each server, no fixed list.</span>
                        </div>
                    ) : <UsageBar label="Ports in use" used={node.ports.total - node.ports.free} limit={node.ports.total} format={String} />}
                </Card>
            </div>
            <Tabs defaultValue={status && !status.online ? 'install' : 'ports'}>
                <TabsList>
                    <TabsTrigger value="install">{node.local ? 'Wings' : 'Install Wings'}</TabsTrigger>
                    <TabsTrigger value="ports">Ports</TabsTrigger>
                    <TabsTrigger value="settings">Settings</TabsTrigger>
                </TabsList>
                <TabsContent value="install" className="mt-4">
                    {node.local ? (
                        <Card className="p-5 grid gap-3 text-sm">
                            <p>
                                This node is the machine gmAdmin runs on. Wings is built into gmAdmin and gmAdmin sets it up, so there's nothing to install.
                            </p>
                            {status && !status.online && (
                                <div className="rounded-md border border-warning/40 bg-warning/10 p-3">
                                    gmAdmin can't reach Wings right now: {status.error}. Check that the gmAdmin container has Docker's socket
                                    (<span className="font-mono">/var/run/docker.sock</span>), and look at Wings' log in <span className="font-mono">/var/log/pelican/wings.log</span> on this machine.
                                </div>
                            )}
                            <p className="text-muted-foreground">
                                Wings is made by the Pelican project (MIT licence). To host on more machines, add them as nodes; they get their own install steps.
                            </p>
                        </Card>
                    ) : (
                    <Card className="p-5 grid gap-4 text-sm">
                        {status && !status.online && (
                            <div className="rounded-md border border-warning/40 bg-warning/10 p-3">gmAdmin can't reach Wings on this node: {status.error}</div>
                        )}
                        <p>On the machine (Linux with Docker installed):</p>
                        <ol className="list-decimal pl-5 grid gap-3">
                            <li>
                                Save this as <span className="font-mono">/etc/pelican/config.yml</span>. It holds this node's secret token, so keep it private.
                                {configSwr.data ? <CodeBlock code={configSwr.data.yaml} /> : <Loader2Icon className="size-4 animate-spin" />}
                            </li>
                            <li>
                                Save this as <span className="font-mono">docker-compose.yml</span> (anywhere) and start it with <span className="font-mono">docker compose up -d</span>.
                                It runs Wings, and copies gmAdmin onto the machine for the servers' own panels (run <span className="font-mono">docker compose pull && docker compose up -d</span> again to update them):
                                <CodeBlock code={composeFile} />
                            </li>
                            <li>
                                Open the Wings port ({node.daemonPort}) for gmAdmin, and the game ports you add under Ports for players.
                                (On gmAdmin's own machine you don't need this: use gmAdmin's <span className="font-mono">docker-compose.yml</span> and "Use this machine" on the Nodes page.)
                                The status at the top turns green when gmAdmin reaches Wings.
                            </li>
                        </ol>
                        <p className="text-muted-foreground">
                            Wings is made by the Pelican project (MIT licence). gmAdmin talks to it the same way Pelican's panel does.
                        </p>
                    </Card>
                    )}
                </TabsContent>
                <TabsContent value="ports" className="mt-4 grid gap-4">
                    <Card className="p-5 grid gap-3">
                        <div>
                            <h2 className="font-semibold">Add ports</h2>
                            <p className="text-sm text-muted-foreground">
                                {node.autoPorts
                                    ? 'No ports are set, so each new server gets free ports picked for it (its game\'s usual port when it\'s free). Add ports here to limit servers to only those.'
                                    : 'Servers on this node only get these ports. Each server gets the ports its game needs. Remove the free ones to go back to picking ports automatically.'}
                            </p>
                        </div>
                        <form onSubmit={addPorts} className="grid gap-3 sm:grid-cols-[12rem_1fr_auto] items-end">
                            <Field label="IP" hint="0.0.0.0 = every IP of the machine."><Input value={ip} onChange={(e) => setIp(e.target.value)} /></Field>
                            <Field label="Ports" hint="Single ports and ranges, like 27015-27030, 25565."><Input value={ports} onChange={(e) => setPorts(e.target.value)} placeholder="27015-27030" required /></Field>
                            <Button type="submit" className="sm:mb-6"><PlusIcon className="size-4 mr-1" /> Add</Button>
                        </form>
                    </Card>
                    <Card className="overflow-hidden">
                        <div className="max-h-[28rem] overflow-y-auto">
                            {!node.allocations.length ? (
                                <div className="p-8 text-center text-sm text-muted-foreground">No ports yet.</div>
                            ) : node.allocations.map((a) => (
                                <div key={a.id} className="flex items-center gap-3 border-b last:border-b-0 px-4 py-1.5 text-sm">
                                    <span className="font-mono w-44">{a.ip}:{a.port}</span>
                                    <span className="grow text-muted-foreground truncate">{a.serverName ?? 'Free'}</span>
                                    {!a.serverId && (
                                        <Button size="icon" variant="ghost-destructive" className="size-8" aria-label={`Remove port ${a.port}`} onClick={async () => {
                                            if (await act('DELETE', `/hosting/nodes/${id}/allocations/${a.id}`)) nodeSwr.mutate();
                                        }}><Trash2Icon className="size-4" /></Button>
                                    )}
                                </div>
                            ))}
                        </div>
                    </Card>
                </TabsContent>
                <TabsContent value="settings" className="mt-4 grid gap-4">
                    <Card className="p-5"><NodeForm node={node} machine={machineSwr.data} submitLabel="Save" onSaved={() => { nodeSwr.mutate(); configSwr.mutate(); }} /></Card>
                    <Card className="p-5 flex flex-wrap items-center gap-4 border-destructive/40">
                        <div className="grow basis-64">
                            <div className="font-semibold">Remove node</div>
                            <p className="text-sm text-muted-foreground">Only possible when no servers are on it.</p>
                        </div>
                        <ConfirmButton
                            label="Remove node" icon={<Trash2Icon className="size-4 mr-1" />}
                            title={`Remove ${node.name}?`}
                            message="gmAdmin forgets this machine and its ports. Wings on the machine keeps running until you remove it there."
                            onConfirm={async () => { if (await act('DELETE', `/hosting/nodes/${id}`, undefined, 'Node removed')) navigate('/nodes'); }}
                        />
                    </Card>
                </TabsContent>
            </Tabs>
        </div>
    );
}
