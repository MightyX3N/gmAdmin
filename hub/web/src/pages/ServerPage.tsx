import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import {
    ArrowLeftIcon, CopyIcon, ExternalLinkIcon, Loader2Icon, NetworkIcon,
    SaveIcon, ShieldOffIcon, Trash2Icon, WrenchIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { act, formatBytes, formatMb, useApi, type Server, type User } from "../api";
import { ConfirmButton, Field, SizeInput, StatusBadge, UsageBar } from "../components/bits";
import Console from "../components/Console";
import { VariableFields } from "./NewServerPage";
import { PowerButtons, copyText } from "./ServersPage";
import { useAuth } from "../main";

type Stats = {
    online: boolean;
    state: string;
    memoryBytes: number;
    memoryLimitBytes: number;
    cpu: number;
    diskBytes: number;
    uptime: number;
    rx: number;
    tx: number;
    error?: string;
};

const formatUptime = (ms: number) => {
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
};

function SettingsTab({ server, onSaved }: { server: Server, onSaved: () => void }) {
    const { user } = useAuth();
    const [name, setName] = useState(server.name);
    const [memory, setMemory] = useState<number | null>(server.memory);
    const [disk, setDisk] = useState<number | null>(server.disk);
    const [cpu, setCpu] = useState(String(server.cpu));
    const [env, setEnv] = useState<Record<string, string>>(Object.fromEntries(server.variables.map((v) => [v.env, v.value])));
    const [busy, setBusy] = useState(false);
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const ok = await act('PATCH', `/api/client/servers/${server.id}`, { name, memory, disk, cpu: Number(cpu) || 0, environment: env }, 'Saved. RAM and CPU changes apply right away, the game settings on the next start.');
        setBusy(false);
        if (ok) onSaved();
    };
    return (
        <form onSubmit={save} className="grid gap-5">
            <Card className="p-5 grid gap-4">
                <h2 className="font-semibold">Server</h2>
                <Field label="Name"><Input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></Field>
                <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="RAM"><SizeInput value={memory} onChange={setMemory} /></Field>
                    <Field label="Storage"><SizeInput value={disk} onChange={setDisk} /></Field>
                    <Field label="CPU limit (%)" hint="100% = 1 core, 0 = no limit.">
                        <Input inputMode="numeric" value={cpu} onChange={(e) => setCpu(e.target.value.replace(/\D/g, ''))} />
                    </Field>
                </div>
            </Card>
            {server.variables.length > 0 && (
                <Card className="p-5 grid gap-4">
                    <h2 className="font-semibold">Game settings</h2>
                    <VariableFields
                        variables={server.variables}
                        values={env}
                        editableOnly={!user?.isAdmin}
                        onChange={(k, v) => setEnv((p) => ({ ...p, [k]: v }))}
                    />
                </Card>
            )}
            <div className="flex justify-end">
                <Button type="submit" disabled={busy}>
                    {busy ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <SaveIcon className="size-4 mr-2" />} Save
                </Button>
            </div>
        </form>
    );
}

export default function ServerPage({ id }: { id: number }) {
    const { user } = useAuth();
    const [, navigate] = useLocation();
    const serverSwr = useApi<Server>(`/api/client/servers/${id}`, { refreshInterval: 5000 });
    const statsSwr = useApi<Stats>(`/api/client/servers/${id}/stats`, { refreshInterval: 4000 });
    const meSwr = useApi<{ user: User }>('/api/client/me', { refreshInterval: 10000 });
    const [liveStats, setLiveStats] = useState<any>(null);
    const server = serverSwr.data;
    const refresh = () => { serverSwr.mutate(); statsSwr.mutate(); meSwr.mutate(); };
    useEffect(() => { setLiveStats(null); }, [id]);

    if (serverSwr.error) {
        return <div className="py-16 text-center text-destructive-inline">{serverSwr.error.message}</div>;
    }
    if (!server) {
        return <div className="flex justify-center py-16 text-muted-foreground"><Loader2Icon className="size-6 animate-spin" /></div>;
    }
    const stats = statsSwr.data;
    const memBytes = liveStats?.memory_bytes ?? stats?.memoryBytes ?? 0;
    const cpuNow = liveStats?.cpu_absolute ?? stats?.cpu ?? 0;
    const diskBytes = liveStats?.disk_bytes ?? stats?.diskBytes ?? 0;
    const running = server.state !== 'offline';
    const isOwner = server.owner?.id === user?.id;

    return (
        <div className="grid gap-5">
            <div className="flex flex-wrap items-start gap-3">
                <Button variant="ghost" size="icon" asChild><Link href="/" aria-label="Back"><ArrowLeftIcon className="size-5" /></Link></Button>
                <div className="min-w-0 grow basis-64">
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="text-2xl font-semibold truncate">{server.name}</h1>
                        <StatusBadge server={server} />
                    </div>
                    <div className="text-sm text-muted-foreground mt-1 flex flex-wrap gap-x-3">
                        <span>{server.game?.name}</span>
                        {!isOwner && server.owner && <span>Owner: {server.owner.username}</span>}
                        {user?.isAdmin && server.node && <span>Node: {server.node.name}</span>}
                    </div>
                </div>
                <div className="flex flex-wrap gap-2">
                    {server.hasPanel && (
                        <Button variant="secondary" disabled={!!server.status || server.state === 'offline'} title={server.state === 'offline' ? 'Start the server first' : undefined} onClick={async () => {
                            //open the tab right away (pop-up blockers), then send it to the sign-in link
                            const tab = window.open('', '_blank');
                            const r = await act<{ url: string }>('POST', `/api/client/servers/${server.id}/panel-link`);
                            if (r && tab) tab.location.href = r.url;
                            else tab?.close();
                        }}><ExternalLinkIcon className="size-4 mr-1" /> Open gmAdmin panel</Button>
                    )}
                    <PowerButtons server={server} onDone={refresh} />
                </div>
            </div>

            {server.status === 'install_failed' && (
                <Card className="p-4 border-destructive/50 bg-destructive/10 text-sm">
                    The install failed. Check the console output below, then use <strong>Reinstall</strong> in the Danger zone tab.
                </Card>
            )}
            {server.status === 'suspended' && (
                <Card className="p-4 border-warning/50 bg-warning/10 text-sm">This server is suspended by the host. It can't be started.</Card>
            )}

            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <Card className="p-4 grid gap-1">
                    <span className="text-xs text-muted-foreground flex items-center gap-1"><NetworkIcon className="size-3.5" /> Address</span>
                    {server.address ? (
                        <button className="font-mono text-left flex items-center gap-2 hover:text-accent" onClick={() => copyText(server.address!)}>
                            <span className="truncate">{server.address}</span><CopyIcon className="size-3.5 shrink-0" />
                        </button>
                    ) : <span className="text-muted-foreground">None</span>}
                    {server.ports.length > 1 && <span className="text-xs text-muted-foreground">Also ports {server.ports.slice(1).join(', ')}</span>}
                </Card>
                <Card className="p-4">
                    <UsageBar label="RAM" used={Math.round(memBytes / 1024 / 1024)} limit={server.memory} format={(n) => formatMb(n)} hint={running && stats?.uptime ? `Up ${formatUptime(liveStats?.uptime ?? stats.uptime)}` : undefined} />
                </Card>
                <Card className="p-4">
                    <UsageBar label="CPU" used={Math.round(cpuNow)} limit={server.cpu || null} format={(n) => `${n}%`} hint={server.cpu ? undefined : 'No CPU limit'} />
                </Card>
                <Card className="p-4">
                    <UsageBar label="Storage" used={Math.round(diskBytes / 1024 / 1024)} limit={server.disk} format={(n) => formatMb(n)} hint={formatBytes(diskBytes) + ' used'} />
                </Card>
            </div>
            {stats && !stats.online && (
                <div className="text-sm text-warning-inline">The node didn't answer: {stats.error}</div>
            )}

            <Tabs defaultValue="console">
                <TabsList>
                    <TabsTrigger value="console">Console</TabsTrigger>
                    <TabsTrigger value="settings">Settings</TabsTrigger>
                    <TabsTrigger value="danger">Danger zone</TabsTrigger>
                </TabsList>
                <TabsContent value="console" className="mt-4">
                    <Console
                        serverId={server.id}
                        canSend={running && !server.status}
                        events={{
                            onStatus: () => refresh(),
                            onStats: (s) => setLiveStats(s),
                        }}
                    />
                </TabsContent>
                <TabsContent value="settings" className="mt-4">
                    <SettingsTab key={server.id} server={server} onSaved={refresh} />
                </TabsContent>
                <TabsContent value="danger" className="mt-4 grid gap-4">
                    <Card className="p-5 flex flex-wrap items-center gap-4">
                        <div className="grow basis-64">
                            <div className="font-semibold">Reinstall</div>
                            <p className="text-sm text-muted-foreground">Runs the game's install again. Some games overwrite their files when they reinstall, so download anything you want to keep first.</p>
                        </div>
                        <ConfirmButton
                            label="Reinstall" icon={<WrenchIcon className="size-4 mr-1" />}
                            title={`Reinstall ${server.name}?`}
                            message="The server is stopped and the game's install runs again."
                            onConfirm={async () => { if (await act('POST', `/api/client/servers/${server.id}/reinstall`, {}, 'Reinstalling')) refresh(); }}
                        />
                    </Card>
                    {user?.isAdmin && (
                        <Card className="p-5 flex flex-wrap items-center gap-4">
                            <div className="grow basis-64">
                                <div className="font-semibold">{server.status === 'suspended' ? 'Unsuspend' : 'Suspend'}</div>
                                <p className="text-sm text-muted-foreground">A suspended server is stopped and can't be started by its owner.</p>
                            </div>
                            <Button variant="outline-warning" onClick={async () => {
                                if (await act('POST', `/api/admin/servers/${server.id}/suspend`, { suspended: server.status !== 'suspended' })) refresh();
                            }}><ShieldOffIcon className="size-4 mr-1" />{server.status === 'suspended' ? 'Unsuspend' : 'Suspend'}</Button>
                        </Card>
                    )}
                    <Card className="p-5 flex flex-wrap items-center gap-4 border-destructive/40">
                        <div className="grow basis-64">
                            <div className="font-semibold">Delete server</div>
                            <p className="text-sm text-muted-foreground">Deletes the server and all its files. This can't be undone.</p>
                        </div>
                        <ConfirmButton
                            label="Delete server" icon={<Trash2Icon className="size-4 mr-1" />}
                            title={`Delete ${server.name}?`}
                            message="The server and all its files are deleted for good."
                            confirmText={server.name}
                            onConfirm={async () => {
                                if (await act('DELETE', `/api/client/servers/${server.id}`, undefined, 'Server deleted')) navigate('/');
                            }}
                        />
                    </Card>
                </TabsContent>
            </Tabs>
        </div>
    );
}
