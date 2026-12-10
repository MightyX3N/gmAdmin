import { useState } from "react";
import { LockIcon, ExternalLinkIcon, Loader2Icon, PlusIcon, RefreshCwIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { PageHeading, Segmented } from "@/components/gm/bits";
import { WorkshopBrowse } from "./WorkshopBrowse";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import SwitchText from "@/components/SwitchText";
import { Switch } from "@/components/ui/switch";
import { useOpenConfirmDialog } from "@/hooks/dialogs";
import { useAdminPerms } from "@/hooks/auth";
import { txToast } from "@/components/TxToaster";
import { formatBytes, useGmGet, useGmPost } from "./api";
import { Link } from "wouter";
import { cn } from "@/lib/utils";

type WorkshopItem = {
    id: string;
    title: string;
    clientDownload: boolean;
    addedAt: number;
    addedBy: string;
    downloadedVersion?: number;
    downloadedAt?: number;
    fileName?: string;
    sizeBytes?: number;
    previewUrl?: string;
    lastError?: string;
    /** made mandatory by the host for the game */
    required?: string;
};
type WorkshopResp = {
    items: WorkshopItem[];
    autoUpdate: boolean;
    isBusy: boolean;
    busyText: string;
    log: string[];
    collection: { id: string | null, hasApiKey: boolean };
};
type CollectionResp = {
    items: { id: string, title: string, sizeBytes?: number, previewUrl?: string }[];
};

const workshopUrl = (id: string) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;

function ItemRow({ item, canManage, onRemove, onToggleClient, onUpdate }: {
    item: WorkshopItem;
    canManage: boolean;
    onRemove: (item: WorkshopItem) => void;
    onToggleClient: (item: WorkshopItem, value: boolean) => void;
    onUpdate: (item: WorkshopItem) => void;
}) {
    const status = item.lastError
        ? <span className="text-destructive-inline">Error: {item.lastError}</span>
        : item.downloadedAt
            ? <span>Installed {new Date(item.downloadedAt).toLocaleString()}</span>
            : <span className="text-warning-inline">Not downloaded yet</span>;
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 border-b last:border-b-0">
            {item.previewUrl
                ? <img src={item.previewUrl} alt="" className="size-12 rounded object-cover shrink-0 bg-muted" loading="lazy" referrerPolicy="no-referrer" />
                : <div className="size-12 rounded bg-muted shrink-0" />}
            <div className="min-w-0 grow basis-56">
                <a href={workshopUrl(item.id)} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline inline-flex items-center gap-1 max-w-full">
                    <span className="truncate">{item.title}</span>
                    <ExternalLinkIcon className="size-3.5 shrink-0 opacity-60" />
                </a>
                <div className="text-xs text-muted-foreground truncate">
                    <span className="font-mono">{item.id}</span>
                    {item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : ''} · {status}
                </div>
            </div>
            <label className="flex items-center gap-2 text-sm shrink-0 cursor-pointer" title="Players download it when they join (resource.AddWorkshop)">
                <Switch
                    checked={item.clientDownload}
                    onCheckedChange={(v) => onToggleClient(item, v)}
                    disabled={!canManage || !!item.required}
                />
                <UsersIcon className="size-4 opacity-70" />
                <span className="hidden sm:inline">Send to players</span>
            </label>
            {item.required && <span className="text-xs text-amber-300 inline-flex items-center gap-1 shrink-0" data-required><LockIcon className="size-3.5" />Mandatory (the host)</span>}
            {canManage && (
                <div className="flex gap-1 shrink-0">
                    <Button size="xs" variant="ghost" onClick={() => onUpdate(item)} title="Download again">
                        <RefreshCwIcon className="size-4" />
                    </Button>
                    {!item.required && <Button size="xs" variant="ghost-destructive" onClick={() => onRemove(item)} aria-label="Remove">
                        <Trash2Icon className="size-4" />
                    </Button>}
                </div>
            )}
        </div>
    );
}

export default function WorkshopPage() {
    const { hasPerm } = useAdminPerms();
    const canManage = hasPerm('commands.resources');
    const workshopSwr = useGmGet<WorkshopResp>('/gmadmin/workshop', 3_000);
    const collectionId = workshopSwr.data?.collection.id;
    const collectionSwr = useGmGet<CollectionResp>(collectionId ? `/gmadmin/workshop/collection?id=${collectionId}` : null);
    const post = useGmPost();
    const openConfirmDialog = useOpenConfirmDialog();
    const [input, setInput] = useState('');
    const [clientDownload, setClientDownload] = useState(true);
    const [isAdding, setIsAdding] = useState(false);
    const [showLog, setShowLog] = useState(false);
    const [tab, setTab] = useState<'mine' | 'browse'>('browse');

    const data = workshopSwr.data;

    const handleAdd = async () => {
        if (!input.trim()) return;
        setIsAdding(true);
        const resp = await post<{ added: number }>('/gmadmin/workshop/add', { input, clientDownload });
        setIsAdding(false);
        if (!resp) return;
        if (resp.added) {
            txToast.success({ title: `Added ${resp.added} item(s)`, msg: 'Downloading them now with SteamCMD.' });
            setShowLog(true);
        } else {
            txToast.info('Those items are already on the list.');
        }
        setInput('');
        workshopSwr.mutate();
    };

    const handleRemove = (item: WorkshopItem) => {
        openConfirmDialog({
            title: 'Remove Workshop item',
            message: <>Remove <strong>{item.title}</strong>? Its file is deleted from <span className="font-mono">garrysmod/addons</span>.</>,
            actionLabel: 'Remove',
            confirmBtnVariant: 'destructive',
            onConfirm: async () => {
                if (await post('/gmadmin/workshop/remove', { id: item.id }, 'Workshop item removed.')) workshopSwr.mutate();
            },
        });
    };
    const handleToggleClient = async (item: WorkshopItem, value: boolean) => {
        if (await post('/gmadmin/workshop/clientDownload', { id: item.id, value })) workshopSwr.mutate();
    };
    const handleUpdate = async (item?: WorkshopItem, force = false) => {
        const resp = await post('/gmadmin/workshop/update', { id: item?.id, force }, item ? `Downloading ${item.title}...` : 'Checking for updates...');
        if (resp) {
            setShowLog(true);
            workshopSwr.mutate();
        }
    };
    const handleAutoUpdate = async (value: boolean) => {
        if (await post('/gmadmin/workshop/autoUpdate', { value })) workshopSwr.mutate();
    };

    return (
        <div className="w-full flex flex-col gap-5">
            <PageHeading title="Workshop & addons" sub="Steam Workshop items for this server." />
            <Segmented label="Workshop" value={tab} onChange={setTab} options={[
                { id: 'mine', label: `On this server · ${data?.items.length ?? 0}` },
                { id: 'browse', label: 'Browse the Workshop' },
            ]} />
            {tab === 'browse' ? (
                <WorkshopBrowse onServer={new Set(data?.items.map((i) => i.id) ?? [])} canManage={canManage} onAdded={() => workshopSwr.mutate()} />
            ) : <>

            {/* Add items */}
            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="text-lg">Download into the server</CardTitle>
                    <p className="text-sm text-muted-foreground">
                        gmAdmin downloads these with SteamCMD straight into <span className="font-mono">garrysmod/addons</span>.
                        Paste Workshop links or IDs (several at once is fine). A collection link adds every item in it.
                    </p>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                    <div className="flex flex-wrap gap-2">
                        <Input
                            className="grow basis-72"
                            placeholder="https://steamcommunity.com/sharedfiles/filedetails/?id=123456789"
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') handleAdd(); }}
                            disabled={!canManage || isAdding}
                        />
                        <Button onClick={handleAdd} disabled={!canManage || isAdding || !input.trim()}>
                            {isAdding ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <PlusIcon className="size-4 mr-2" />}
                            Add
                        </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                        <label className="flex items-center gap-2 text-sm cursor-pointer">
                            <Switch checked={clientDownload} onCheckedChange={setClientDownload} disabled={!canManage} />
                            Players download them too (needed for models, maps and materials)
                        </label>
                    </div>
                </CardContent>
            </Card>

            {/* Status */}
            {data && (data.isBusy || showLog) && (
                <Card>
                    <CardContent className="pt-4">
                        <div className="flex items-center gap-2 mb-2 font-medium">
                            {data.isBusy && <Loader2Icon className="size-4 animate-spin" />}
                            {data.isBusy ? data.busyText || 'Working...' : 'Last download'}
                            <button className="ml-auto text-xs text-muted-foreground hover:underline" onClick={() => setShowLog(false)}>hide</button>
                        </div>
                        <pre className="text-xs bg-muted/50 rounded p-2 max-h-56 overflow-auto whitespace-pre-wrap">
                            {data.log.length ? data.log.join('\n') : 'Nothing yet.'}
                        </pre>
                    </CardContent>
                </Card>
            )}

            {/* Items */}
            <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-lg font-semibold">Items ({data?.items.length ?? 0})</h2>
                <div className="ml-auto flex flex-wrap items-center gap-3">
                    <SwitchText
                        checkedLabel="Update on start"
                        uncheckedLabel="Update on start"
                        checked={data?.autoUpdate ?? true}
                        onCheckedChange={handleAutoUpdate}
                        disabled={!canManage || !data}
                    />
                    <Button size="sm" variant="outline" disabled={!canManage || !data?.items.length || data?.isBusy} onClick={() => handleUpdate()}>
                        <RefreshCwIcon className="size-4 mr-2" /> Check for updates
                    </Button>
                </div>
            </div>
            <Card className="overflow-hidden">
                {workshopSwr.isLoading ? (
                    <div className="flex items-center justify-center p-10 text-muted-foreground">
                        <Loader2Icon className="size-6 animate-spin mr-2" /> Loading...
                    </div>
                ) : workshopSwr.error ? (
                    <div className="p-8 text-center text-destructive-inline">{workshopSwr.error.message}</div>
                ) : !data?.items.length ? (
                    <div className="p-8 text-center text-muted-foreground">No Workshop items yet. Add some above.</div>
                ) : data.items.map((item) => (
                    <ItemRow
                        key={item.id}
                        item={item}
                        canManage={canManage}
                        onRemove={handleRemove}
                        onToggleClient={handleToggleClient}
                        onUpdate={(i) => handleUpdate(i, true)}
                    />
                ))}
            </Card>

            {/* Collection */}
            <Card>
                <CardHeader className="pb-3">
                    <CardTitle className="text-lg">Workshop collection (the normal Garry's Mod way)</CardTitle>
                    <p className="text-sm text-muted-foreground">
                        The server downloads the collection itself with <span className="font-mono">+host_workshop_collection</span> and players get it automatically.
                        Set the collection ID in <Link href="/server/settings" className="text-accent hover:underline">Settings › Game</Link>, and the Steam Web API key in Host area › Settings.
                    </p>
                </CardHeader>
                <CardContent>
                    {!collectionId ? (
                        <div className="text-sm text-muted-foreground">No collection set.</div>
                    ) : (<>
                        <div className={cn("text-sm mb-3", !data?.collection.hasApiKey && "text-warning-inline")}>
                            Collection <a href={workshopUrl(collectionId)} target="_blank" rel="noopener noreferrer" className="font-mono text-accent hover:underline">{collectionId}</a>
                            {!data?.collection.hasApiKey && ' · No Steam Web API key set, the server will not download it.'}
                        </div>
                        {collectionSwr.isLoading ? (
                            <div className="text-sm text-muted-foreground flex items-center"><Loader2Icon className="size-4 animate-spin mr-2" /> Loading the collection...</div>
                        ) : collectionSwr.error ? (
                            <div className="text-sm text-destructive-inline">{collectionSwr.error.message}</div>
                        ) : (
                            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 16rem), 1fr))' }}>
                                {collectionSwr.data?.items.map((item) => (
                                    <a key={item.id} href={workshopUrl(item.id)} target="_blank" rel="noopener noreferrer"
                                        className="flex items-center gap-2 p-2 rounded border hover:bg-muted/50 min-w-0">
                                        {item.previewUrl
                                            ? <img src={item.previewUrl} alt="" className="size-9 rounded object-cover shrink-0" loading="lazy" referrerPolicy="no-referrer" />
                                            : <div className="size-9 rounded bg-muted shrink-0" />}
                                        <span className="text-sm truncate">{item.title}</span>
                                    </a>
                                ))}
                            </div>
                        )}
                    </>)}
                </CardContent>
            </Card>
            </>}
        </div>
    );
}
