import { useEffect, useState } from "react";
import { Loader2Icon, RotateCcwIcon, SaveIcon, ServerCogIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { act, minText, useApi, type PoolInfo, type Server } from "./api";
const capFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
import { ConfirmButton, Empty, Field, PageTitle, PoolBars, SizeInput, StatusBadge, copyText } from "./bits";
import { VariableFields } from "./NewServerPage";
import { MoveCard, type MoveInfo } from "@/pages/billing/MoveCard";
import { ItemPoolCard, TransferItemDialog, usePools, type ItemPool } from "@/pages/billing/Pools";

type NodeServerResp = {
    server: Server | null;
    minimums?: { memory: number | null, disk: number | null, cpu: number } | null;
    measured?: { memory: number | null, disk: number | null, servers: number } | null;
    images?: Record<string, string>;
    canManage?: boolean;
    /** the owner's pool (hosting) */
    pool?: PoolInfo | null;
    /** its node class and where it can move */
    move?: MoveInfo | null;
    /** the pool it is in (its owner's main pool or an extra pool) */
    poolInfo?: ItemPool | null;
};

/**
 * What the current server gets on its node: name, RAM, storage, CPU, startup values, image, and reinstalling
 */
export default function NodeServerPage() {
    const swr = useApi<NodeServerResp>('/gmadmin/node-server', { refreshInterval: 5000 });
    const pools = usePools();
    const server = swr.data?.server;
    const [name, setName] = useState('');
    const [memory, setMemory] = useState<number | null>(0);
    const [disk, setDisk] = useState<number | null>(0);
    const [cpu, setCpu] = useState('0');
    const [image, setImage] = useState('');
    const [env, setEnv] = useState<Record<string, string>>({});
    const [ports, setPorts] = useState('');
    const [saving, setSaving] = useState(false);
    const [transfer, setTransfer] = useState(false);
    const [loadedFor, setLoadedFor] = useState<number | null>(null);

    //fill the form once per server (refreshes shouldn't overwrite what's being typed)
    useEffect(() => {
        if (!server || loadedFor === server.id) return;
        setLoadedFor(server.id);
        setName(server.name);
        setMemory(server.memory);
        setDisk(server.disk);
        setCpu(String(server.cpu));
        setImage(server.image);
        setEnv(Object.fromEntries(server.variables.map((v) => [v.env, v.value])));
        setPorts(server.ports.join(', '));
    }, [server]);

    if (swr.isLoading) return <div className="p-8 flex justify-center"><Loader2Icon className="animate-spin" /></div>;
    if (!server) {
        return <div className="w-full px-2 md:px-0">
            <PageTitle title="Node settings" icon={<ServerCogIcon />} />
            <Empty icon={<ServerCogIcon />} title="gmAdmin runs this server itself">
                These settings are for servers that run on a node.
            </Empty>
        </div>;
    }
    const canManage = !!swr.data?.canManage;
    const min = swr.data?.minimums;
    const images = Object.entries(swr.data?.images ?? {});
    const installing = server.status === 'installing';

    const save = async () => {
        setSaving(true);
        const out = await act('POST', '/gmadmin/node-server', {
            name, memory, disk, cpu: Number(cpu) || 0, image, environment: env, ports,
        }, 'Saved.');
        setSaving(false);
        if (out) {
            setLoadedFor(null);
            swr.mutate();
        }
    };
    const reinstall = async () => {
        const out = await act('POST', '/gmadmin/node-server/reinstall', {}, 'Reinstalling. The output shows in the Live Console.');
        if (out) swr.mutate();
    };

    return (
        <div className="w-full px-2 md:px-0 space-y-4" data-testid="node-server-page">
            <PageTitle title="Node settings" icon={<ServerCogIcon />} />
            <Card className="p-4 grid gap-3 sm:grid-cols-3">
                <div>
                    <div className="text-xs text-muted-foreground">Node</div>
                    <div className="font-medium">{server.node?.name ?? 'Unknown'}</div>
                </div>
                <div>
                    <div className="text-xs text-muted-foreground">Address for players</div>
                    {server.address
                        ? <button className="font-mono text-left hover:underline" onClick={() => copyText(server.address!)} title="Copy">{server.address}</button>
                        : <div className="font-medium">None</div>}
                </div>
                <div>
                    <div className="text-xs text-muted-foreground">Game</div>
                    <div className="flex items-center gap-2 font-medium">
                        {server.game?.name ?? 'Unknown'} <StatusBadge server={server} />
                    </div>
                </div>
            </Card>

            {swr.data?.poolInfo && swr.data.pool && canManage && pools.data && (pools.data.pools.length > 0 || swr.data.poolInfo.poolId !== null) && (
                <ItemPoolCard kind="server" id={server.uuid} info={swr.data.poolInfo} pools={pools.data} onDone={() => { swr.mutate(); pools.mutate(); }} />
            )}
            {swr.data?.move && canManage && (swr.data.move.to.length > 0 || swr.data.move.state) && (
                <MoveCard move={swr.data.move} kind="server" path="/gmadmin/node-server/move" onChanged={() => swr.mutate()} />
            )}
            {swr.data?.pool && (
                <Card className="p-4 grid gap-2">
                    <div className="text-sm font-medium">Your pool</div>
                    <PoolBars pool={swr.data.pool} />
                </Card>
            )}
            <Card className="p-4 grid gap-4">
                <Field label="Name">
                    <Input value={name} disabled={!canManage} onChange={(e) => setName(e.target.value)} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="RAM" hint={<>{capFirst(minText(min?.memory, swr.data?.measured?.memory))}.</>}>
                        <SizeInput value={memory} onChange={setMemory} />
                    </Field>
                    <Field label="Storage" hint={<>{capFirst(minText(min?.disk, swr.data?.measured?.disk))}.</>}>
                        <SizeInput value={disk} onChange={setDisk} />
                    </Field>
                    <Field label="CPU (%)" hint="100 is one core. 0 means no limit.">
                        <Input inputMode="numeric" value={cpu} disabled={!canManage} onChange={(e) => setCpu(e.target.value)} />
                    </Field>
                </div>
                <Field label="Ports" hint={<>Players need these open in the firewall/router (TCP and UDP). Change them to use other ones; the first is the game's port.</>}>
                    <Input value={ports} disabled={!canManage} onChange={(e) => setPorts(e.target.value)} data-testid="node-server-ports" />
                </Field>
                {images.length > 1 && (
                    <Field label="Image" hint="The container image the server runs in.">
                        <select
                            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                            value={image}
                            disabled={!canManage}
                            onChange={(e) => setImage(e.target.value)}
                        >
                            {images.map(([label, img]) => <option key={img} value={img}>{label}</option>)}
                        </select>
                    </Field>
                )}
                <VariableFields
                    variables={server.variables}
                    values={env}
                    onChange={(k, v) => setEnv((e) => ({ ...e, [k]: v }))}
                    editableOnly={!canManage}
                />
                <div className="flex flex-wrap gap-2 justify-end">
                    <Button onClick={save} disabled={!canManage || saving} data-testid="node-server-save">
                        {saving ? <Loader2Icon className="mr-2 h-4 w-4 animate-spin" /> : <SaveIcon className="mr-2 h-4 w-4" />}Save
                    </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                    RAM, storage and CPU apply right away. Ports, startup values and the image apply the next time the server starts.
                </p>
            </Card>

            <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div className="font-medium">Reinstall</div>
                    <p className="text-sm text-muted-foreground">
                        Stops the server and runs the game's install script again. Your own files are usually kept, but the
                        install script can overwrite game files.
                    </p>
                </div>
                {installing
                    ? <Button variant="outline" disabled><Loader2Icon className="mr-2 h-4 w-4 animate-spin" />Installing</Button>
                    : canManage && <ConfirmButton
                        label="Reinstall"
                        icon={<RotateCcwIcon className="mr-2 h-4 w-4" />}
                        title="Reinstall this server?"
                        message="The server stops, and the game's install script runs again."
                        onConfirm={reinstall}
                    />}
            </Card>
            {swr.data?.poolInfo && swr.data.pool && canManage && (
                <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <div className="font-medium">Transfer</div>
                        <p className="text-sm text-muted-foreground">Give this server to another account. It becomes theirs when they accept.</p>
                    </div>
                    <Button variant="outline" onClick={() => setTransfer(true)}>Transfer</Button>
                </Card>
            )}
            {transfer && <TransferItemDialog kind="server" id={server.uuid} name={server.name} onClose={(done) => { setTransfer(false); if (done) swr.mutate(); }} />}
        </div>
    );
}
