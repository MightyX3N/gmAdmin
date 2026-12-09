import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { DownloadIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading, Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import type { PluginsResp, InstalledPlugin } from '@/pages/gmadmin/PluginsPage';

const sourceTag = (p: InstalledPlugin) => p.source?.startsWith('verified:') ? 'Verified'
    : p.source?.startsWith('upload:') ? 'Uploaded' : p.source ? 'From a link' : 'Built in';

/**
 * Host area > Extensions: features added to gmAdmin itself (game plugins and mods are on each server's page)
 */
export default function HostExtensionsPage() {
    const swr = useApi<PluginsResp>('/gmadmin/plugins');
    const openConfirm = useOpenConfirmDialog();
    const [getOpen, setGetOpen] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [url, setUrl] = useState('');
    const [risk, setRisk] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const installed = swr.data?.installed ?? [];
    const installedIds = new Set(installed.map((p) => p.id));

    const run = async (key: string, path: string, body: unknown, msg: string) => {
        setBusy(key);
        const out = await act<{ error?: string }>('POST', path, body, msg);
        setBusy(null);
        if (out?.error) txToast.warning({ title: 'Installed with an error', msg: out.error });
        swr.mutate();
        return out;
    };
    const upload = async (f: File | undefined) => {
        if (fileRef.current) fileRef.current.value = '';
        if (!f) return;
        setBusy('__upload');
        try {
            const out = await api<{ id: string, error?: string }>('POST', `/gmadmin/plugins/upload?name=${encodeURIComponent(f.name)}`, await f.arrayBuffer(), { raw: true });
            txToast.success(`${out.id} installed.`);
            if (out.error) txToast.warning({ title: 'Installed with an error', msg: out.error });
        } catch (e) {
            txToast.error((e as Error).message);
        }
        setBusy(null);
        swr.mutate();
    };
    const remove = (p: InstalledPlugin) => openConfirm({
        title: `Remove ${p.name}?`, message: 'Its files are deleted. Its saved settings are kept.', actionLabel: 'Remove', confirmBtnVariant: 'destructive',
        onConfirm: async () => { await run(p.id, '/gmadmin/plugins/remove', { id: p.id }, `${p.name} removed.`); },
    });

    return <>
        <PageHeading
            title="Extensions"
            sub="Add features to gmAdmin itself. Game plugins and mods are on each server's own page."
            actions={<>
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => setGetOpen(true)}><PlusIcon className="size-4 mr-2" />Get extensions</Button>
                <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={busy === '__upload'}>{busy === '__upload' && <Loader2Icon className="size-4 mr-2 animate-spin" />}Upload</Button>
                <input ref={fileRef} type="file" accept=".zip" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
            </>}
        />
        {!swr.data ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div> : (
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))]">
                {installed.map((p) => (
                    <article key={p.id} className="rounded-xl border bg-card p-4 flex flex-col gap-2 min-w-0" data-ext={p.id}>
                        <div className="flex gap-2 items-start"><b className="flex-1 min-w-0 [overflow-wrap:anywhere]">{p.name}</b><Tag tone="blue">{sourceTag(p)}</Tag></div>
                        <div className="text-sm text-muted-foreground">{p.description || `Version ${p.version}`}</div>
                        {!!p.games?.length && <div className="text-xs text-muted-foreground">For {p.games.join(', ')} servers{p.forThisServer === false ? ' (its pages show on those servers)' : ''}</div>}
                        {p.error && <div className="text-sm text-destructive-inline">{p.error}</div>}
                        {!p.enabled && <div className="text-xs text-muted-foreground">Turned off</div>}
                        <div className="flex gap-2 flex-wrap mt-auto pt-1">
                            {p.pages[0] && p.enabled && p.loaded && <Link href={`/plugin/${p.id}/${p.pages[0].id}`} className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">Settings</Link>}
                            <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => run(p.id, `/gmadmin/plugins/${p.enabled ? 'disable' : 'enable'}`, { id: p.id }, p.enabled ? `${p.name} is off.` : `${p.name} is on.`)}>
                                {p.enabled ? 'Turn off' : 'Turn on'}
                            </Button>
                            <Button size="sm" variant="outline" className="text-destructive-inline" disabled={busy === p.id} onClick={() => remove(p)}>Remove</Button>
                        </div>
                    </article>
                ))}
                {!installed.length && <div className="text-sm text-muted-foreground">No extensions yet. Get some, or upload one.</div>}
            </div>
        )}
        <Dialog open={getOpen} onOpenChange={setGetOpen}>
            <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Get extensions</DialogTitle>
                    <DialogDescription>Verified extensions have been checked. Others run with full access to gmAdmin, so only add ones from people you trust.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]">
                    {(swr.data?.verified ?? []).map((v) => (
                        <div key={v.id} className="rounded-xl border p-3 flex flex-col gap-1.5" data-verified={v.id}>
                            <div className="flex gap-2 items-start"><b className="flex-1">{v.name}</b><Tag tone="blue">Verified</Tag></div>
                            <div className="text-xs text-muted-foreground">by {v.author ?? 'unknown'}</div>
                            <div className="text-sm text-muted-foreground flex-1">{v.description}</div>
                            <Button size="sm" variant="outline" className="self-start" disabled={!!busy} onClick={() => run(v.id, '/gmadmin/plugins/installVerified', { id: v.id }, `${v.name} installed.`)}>
                                {busy === v.id ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <DownloadIcon className="size-4 mr-2" />}{installedIds.has(v.id) ? 'Update' : 'Add'}
                            </Button>
                        </div>
                    ))}
                    {swr.data && !swr.data.verified.length && <div className="text-sm text-muted-foreground">The list of verified extensions couldn't be loaded.</div>}
                </div>
                <div className="flex flex-col gap-2 border-t pt-3">
                    <b className="text-sm">From a link</b>
                    <div className="flex gap-2 flex-wrap">
                        <Input aria-label="Extension link" className="flex-1 min-w-[220px]" placeholder="owner/repo or https://…/extension.zip" value={url} onChange={(e) => setUrl(e.target.value)} />
                        <Button variant="outline" disabled={!risk || !url.trim() || !!busy} onClick={async () => { if (await run('__url', '/gmadmin/plugins/installUrl', { url, acceptRisk: risk }, 'Extension added.')) setUrl(''); }}>
                            {busy === '__url' && <Loader2Icon className="size-4 mr-2 animate-spin" />}Add
                        </Button>
                    </div>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={risk} onChange={(e) => setRisk(e.target.checked)} />I trust whoever made it: it can read gmAdmin's settings and run commands.</label>
                </div>
            </DialogContent>
        </Dialog>
    </>;
}
