import { useState } from "react";
import { AlertTriangleIcon, BadgeCheckIcon, DownloadIcon, ExternalLinkIcon, Loader2Icon, PlugIcon, PowerIcon, PowerOffIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useOpenConfirmDialog } from "@/hooks/dialogs";
import { useAdminPerms } from "@/hooks/auth";
import { txToast } from "@/components/TxToaster";
import { useGmGet, useGmPost } from "./api";
import { Link } from "wouter";
import { cn } from "@/lib/utils";

export type InstalledPlugin = {
    id: string;
    name: string;
    version: string;
    description?: string;
    author?: string;
    homepage?: string;
    enabled: boolean;
    loaded: boolean;
    /** false: not for the game of the server this tab looks at */
    forThisServer?: boolean;
    games?: string[];
    error?: string;
    source?: string;
    pages: { id: string, title: string, path: string, permission?: string }[];
    hasGmodAddon: boolean;
};
type VerifiedPlugin = {
    id: string;
    name: string;
    description?: string;
    author?: string;
    homepage?: string;
    repo: string;
};
export type PluginsResp = {
    installed: InstalledPlugin[];
    verified: VerifiedPlugin[];
    isBusy: boolean;
};

export default function PluginsPage() {
    const { hasPerm } = useAdminPerms();
    const canManage = hasPerm('all_permissions');
    const pluginsSwr = useGmGet<PluginsResp>('/gmadmin/plugins');
    const post = useGmPost();
    const openConfirmDialog = useOpenConfirmDialog();
    const [busyId, setBusyId] = useState<string | null>(null);
    const [url, setUrl] = useState('');
    const [acceptRisk, setAcceptRisk] = useState(false);

    const installed = pluginsSwr.data?.installed ?? [];
    const installedIds = new Set(installed.map((p) => p.id));

    const run = async (id: string, path: string, body: any, success: string) => {
        setBusyId(id);
        const resp = await post<any>(path, body);
        setBusyId(null);
        if (!resp) return;
        if (resp.error) {
            txToast.warning({ title: 'Installed with an error', msg: resp.error });
        } else {
            txToast.success(success);
        }
        pluginsSwr.mutate();
        //The sidebar lists plugin pages, reload it
        window.dispatchEvent(new Event('gmadmin:pluginsChanged'));
    };

    const installVerified = (p: VerifiedPlugin) => run(p.id, '/gmadmin/plugins/installVerified', { id: p.id }, `${p.name} installed.`);
    const installUrl = () => run('__url', '/gmadmin/plugins/installUrl', { url, acceptRisk }, 'Plugin installed.').then(() => setUrl(''));
    const remove = (p: InstalledPlugin) => openConfirmDialog({
        title: 'Remove plugin',
        message: <>Remove <strong>{p.name}</strong>? Its files are deleted. Its saved data in txData is kept.</>,
        actionLabel: 'Remove',
        confirmBtnVariant: 'destructive',
        onConfirm: () => run(p.id, '/gmadmin/plugins/remove', { id: p.id }, `${p.name} removed.`),
    });

    return (
        <div className="w-full flex flex-col gap-4 px-2 md:px-0">
            <PageHeader title="Plugins" icon={<PlugIcon />} />
            <p className="text-sm text-muted-foreground">
                Plugins add pages, settings and support for other games. Read <a className="text-accent hover:underline" href="https://github.com/MightyX3N/gmAdmin/blob/main/docs/plugins.md" target="_blank" rel="noopener noreferrer">docs/plugins.md</a> to make your own.
            </p>

            {/* Installed */}
            <h2 className="text-lg font-semibold">Installed</h2>
            <Card className="overflow-hidden">
                {pluginsSwr.isLoading ? (
                    <div className="flex items-center justify-center p-8 text-muted-foreground">
                        <Loader2Icon className="size-6 animate-spin mr-2" /> Loading...
                    </div>
                ) : !installed.length ? (
                    <div className="p-8 text-center text-muted-foreground">No plugins installed.</div>
                ) : installed.map((p) => (
                    <div key={p.id} className={cn("flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 border-b last:border-b-0", !p.enabled && 'opacity-60')}>
                        <div className="grow basis-64 min-w-0">
                            <div className="font-medium">
                                {p.name} <span className="text-muted-foreground font-normal text-sm">v{p.version}</span>
                                {p.source?.startsWith('verified:') && <BadgeCheckIcon className="inline size-4 ml-1.5 text-success-inline align-text-bottom" />}
                            </div>
                            {p.description && <div className="text-sm text-muted-foreground">{p.description}</div>}
                            <div className="text-xs text-muted-foreground mt-1">
                                {p.author ? `by ${p.author}` : ''}{p.source ? ` · ${p.source}` : ''}
                                {p.pages.length ? <> · pages: {p.pages.map((pg, i) => (
                                    <span key={pg.id}>{i ? ', ' : ''}<Link className="text-accent hover:underline" href={`/plugin/${p.id}/${pg.id}`}>{pg.title}</Link></span>
                                ))}</> : null}
                                {p.hasGmodAddon ? ' · includes a GMod addon (installed on server start)' : ''}
                            </div>
                            {p.error && <div className="text-sm text-destructive-inline mt-1">Error: {p.error}</div>}
                        </div>
                        {canManage && (
                            <div className="flex flex-wrap gap-2 shrink-0">
                                {p.enabled ? (
                                    <Button size="xs" variant="outline-warning" disabled={busyId === p.id} onClick={() => run(p.id, '/gmadmin/plugins/disable', { id: p.id }, `${p.name} disabled.`)}>
                                        <PowerOffIcon className="size-3.5 mr-1" /> Disable
                                    </Button>
                                ) : (
                                    <Button size="xs" variant="outline-success" disabled={busyId === p.id} onClick={() => run(p.id, '/gmadmin/plugins/enable', { id: p.id }, `${p.name} enabled.`)}>
                                        <PowerIcon className="size-3.5 mr-1" /> Enable
                                    </Button>
                                )}
                                <Button size="xs" variant="ghost" title="Reload" disabled={busyId === p.id || !p.enabled} onClick={() => run(p.id, '/gmadmin/plugins/reload', { id: p.id }, `${p.name} reloaded.`)}>
                                    <RotateCcwIcon className="size-4" />
                                </Button>
                                <Button size="xs" variant="ghost-destructive" aria-label="Remove" disabled={busyId === p.id} onClick={() => remove(p)}>
                                    <Trash2Icon className="size-4" />
                                </Button>
                            </div>
                        )}
                    </div>
                ))}
            </Card>

            {/* Verified */}
            <h2 className="text-lg font-semibold flex items-center gap-2"><BadgeCheckIcon className="size-5 text-success-inline" /> Verified plugins</h2>
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 20rem), 1fr))' }}>
                {(pluginsSwr.data?.verified ?? []).map((p) => (
                    <Card key={p.id} className="flex flex-col">
                        <CardHeader className="pb-2">
                            <CardTitle className="text-base">{p.name}</CardTitle>
                            <div className="text-xs text-muted-foreground">by {p.author ?? 'unknown'} · {p.repo}</div>
                        </CardHeader>
                        <CardContent className="flex flex-col gap-3 grow">
                            <p className="text-sm text-muted-foreground grow">{p.description}</p>
                            <div className="flex flex-wrap gap-2">
                                <Button size="sm" disabled={!canManage || busyId === p.id} onClick={() => installVerified(p)}>
                                    {busyId === p.id ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <DownloadIcon className="size-4 mr-2" />}
                                    {installedIds.has(p.id) ? 'Update' : 'Install'}
                                </Button>
                                {p.homepage && (
                                    <Button size="sm" variant="ghost" asChild>
                                        <a href={p.homepage} target="_blank" rel="noopener noreferrer"><ExternalLinkIcon className="size-4 mr-2" /> Page</a>
                                    </Button>
                                )}
                            </div>
                        </CardContent>
                    </Card>
                ))}
                {pluginsSwr.data && !pluginsSwr.data.verified.length && (
                    <div className="text-sm text-muted-foreground">The verified list could not be loaded.</div>
                )}
            </div>

            {/* From URL */}
            <Card className="border-warning/60">
                <CardHeader className="pb-3">
                    <CardTitle className="text-lg flex items-center gap-2"><AlertTriangleIcon className="size-5 text-warning-inline" /> Install from a link</CardTitle>
                    <p className="text-sm text-muted-foreground">
                        A GitHub <span className="font-mono">owner/repo</span> (uses the plugin zip of its latest release) or an https link to a plugin <span className="font-mono">.zip</span>.
                    </p>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                    <div className="text-sm rounded-md border border-warning/50 bg-warning-hint p-3">
                        <strong>Warning:</strong> a plugin runs with full access to gmAdmin and the server files (it can read your settings, tokens and passwords hashes, and run commands).
                        Only install plugins from people you trust. Verified plugins above have been checked.
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Input
                            className="grow basis-72"
                            placeholder="owner/repo or https://.../plugin.zip"
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            disabled={!canManage}
                        />
                        <Button
                            variant="outline-warning"
                            disabled={!canManage || !acceptRisk || !url.trim() || busyId === '__url'}
                            onClick={installUrl}
                        >
                            {busyId === '__url' ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <DownloadIcon className="size-4 mr-2" />}
                            Install
                        </Button>
                    </div>
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <Checkbox checked={acceptRisk} onCheckedChange={(v) => setAcceptRisk(v === true)} disabled={!canManage} />
                        I understand the risk and trust the author of this plugin.
                    </label>
                </CardContent>
            </Card>
        </div>
    );
}
