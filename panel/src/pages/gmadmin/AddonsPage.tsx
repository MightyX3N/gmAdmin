import { useMemo, useState } from "react";
import { BoxIcon, Loader2Icon, PackageIcon, PowerIcon, PowerOffIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useOpenConfirmDialog } from "@/hooks/dialogs";
import { useAdminPerms } from "@/hooks/auth";
import { txToast } from "@/components/TxToaster";
import { cn } from "@/lib/utils";
import { formatBytes, useGmGet, useGmPost } from "./api";
import { Link } from "wouter";

type AddonEntry = {
    name: string;
    type: 'folder' | 'gma';
    enabled: boolean;
    title?: string;
    sizeBytes?: number;
    managedBy?: 'gmadmin' | 'plugin';
    workshopId?: string;
};
type AddonsResp = {
    addons: AddonEntry[];
    serverOnline: boolean;
};

function AddonRow({ addon, canManage, onAction }: { addon: AddonEntry, canManage: boolean, onAction: (action: string, addon: AddonEntry) => Promise<void> }) {
    const [busy, setBusy] = useState(false);
    const run = async (action: string) => {
        setBusy(true);
        await onAction(action, addon);
        setBusy(false);
    };
    const locked = !!addon.managedBy;
    return (
        <div className={cn(
            "flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 border-b last:border-b-0",
            !addon.enabled && "opacity-60",
        )}>
            <div className="flex items-center gap-3 grow min-w-0 basis-64">
                {addon.type === 'gma'
                    ? <PackageIcon className="size-5 shrink-0 text-info" />
                    : <BoxIcon className="size-5 shrink-0 text-accent" />}
                <div className="min-w-0">
                    <div className="font-medium truncate">{addon.title ?? addon.name}</div>
                    <div className="text-xs text-muted-foreground truncate">
                        <span className="font-mono">{addon.name}</span>
                        {addon.sizeBytes ? ` · ${formatBytes(addon.sizeBytes)}` : ''}
                        {addon.workshopId ? ' · Workshop' : ''}
                        {addon.managedBy === 'gmadmin' ? ' · gmAdmin companion' : ''}
                        {addon.managedBy === 'plugin' ? ' · from a gmAdmin plugin' : ''}
                    </div>
                </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
                {!addon.enabled && <span className="text-xs font-semibold tracking-wider text-warning-inline">DISABLED</span>}
                {canManage && !locked && (<>
                    {addon.enabled ? (
                        <Button size="xs" variant="outline-warning" disabled={busy} onClick={() => run('disable')}>
                            <PowerOffIcon className="size-3.5 mr-1" /> Disable
                        </Button>
                    ) : (
                        <Button size="xs" variant="outline-success" disabled={busy} onClick={() => run('enable')}>
                            <PowerIcon className="size-3.5 mr-1" /> Enable
                        </Button>
                    )}
                    <Button size="xs" variant="ghost-destructive" disabled={busy} onClick={() => run('delete')} aria-label="Delete">
                        <Trash2Icon className="size-4" />
                    </Button>
                </>)}
                {busy && <Loader2Icon className="size-4 animate-spin" />}
            </div>
        </div>
    );
}

export default function AddonsPage() {
    const { hasPerm } = useAdminPerms();
    const canManage = hasPerm('commands.resources');
    const addonsSwr = useGmGet<AddonsResp>('/gmadmin/addons', 15_000);
    const post = useGmPost();
    const openConfirmDialog = useOpenConfirmDialog();
    const [search, setSearch] = useState('');

    const filtered = useMemo(() => {
        const list = addonsSwr.data?.addons ?? [];
        const term = search.trim().toLowerCase();
        if (!term) return list;
        return list.filter((a) => a.name.toLowerCase().includes(term) || a.title?.toLowerCase().includes(term));
    }, [addonsSwr.data, search]);

    const enabledCount = addonsSwr.data?.addons.filter((a) => a.enabled).length ?? 0;
    const disabledCount = (addonsSwr.data?.addons.length ?? 0) - enabledCount;

    const doAction = async (action: string, addon: AddonEntry) => {
        const exec = async () => {
            const resp = await post<{ restartNeeded: boolean }>(`/gmadmin/addons/${action}`, { name: addon.name });
            if (resp) {
                txToast.success({
                    title: `Addon ${action === 'delete' ? 'deleted' : action + 'd'}`,
                    msg: resp.restartNeeded ? 'Restart the server for the change to take effect.' : addon.name,
                });
                addonsSwr.mutate();
            }
        };
        if (action === 'delete') {
            openConfirmDialog({
                title: 'Delete addon',
                message: <>Delete <strong>{addon.title ?? addon.name}</strong> from the server? This removes the files and can't be undone.</>,
                actionLabel: 'Delete',
                confirmBtnVariant: 'destructive',
                onConfirm: exec,
            });
        } else {
            await exec();
        }
    };

    return (
        <div className="w-full flex flex-col gap-4 px-2 md:px-0">
            <PageHeader title="Addons" icon={<BoxIcon />} />
            <div className="flex flex-wrap items-center gap-3">
                <div className="relative grow basis-60 max-w-xl">
                    <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                    <Input
                        className="pl-8"
                        placeholder="Search addons"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                </div>
                <div className="text-sm text-muted-foreground">
                    {enabledCount} enabled{disabledCount ? `, ${disabledCount} disabled` : ''}
                </div>
                <Link href="/server/workshop" className="text-sm text-accent hover:underline ml-auto">
                    Add Workshop addons →
                </Link>
            </div>
            <p className="text-sm text-muted-foreground -mt-1">
                Everything in <span className="font-mono">garrysmod/addons</span>. Disabled addons are moved to <span className="font-mono">garrysmod/addons_disabled</span>.
                Changes apply on the next server restart.
            </p>
            <Card className="overflow-hidden">
                {addonsSwr.isLoading ? (
                    <div className="flex items-center justify-center p-10 text-muted-foreground">
                        <Loader2Icon className="size-6 animate-spin mr-2" /> Loading addons...
                    </div>
                ) : addonsSwr.error ? (
                    <div className="p-8 text-center text-destructive-inline">{addonsSwr.error.message}</div>
                ) : !filtered.length ? (
                    <div className="p-8 text-center text-muted-foreground">
                        {search ? 'No addons match your search.' : 'No addons installed yet.'}
                    </div>
                ) : filtered.map((addon) => (
                    <AddonRow key={`${addon.enabled}-${addon.name}`} addon={addon} canManage={canManage} onAction={doAction} />
                ))}
            </Card>
        </div>
    );
}
