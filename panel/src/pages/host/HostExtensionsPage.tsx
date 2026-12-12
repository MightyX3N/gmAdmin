import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { switchServer } from '@/lib/currentServer';
import { DownloadIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading, Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import type { PluginsResp, InstalledPlugin } from '@/pages/gmadmin/PluginsPage';

type BuiltinResp = { credits: { on: boolean }, discord: { on: boolean, servers: { id: string, name: string, setUp: boolean }[] } };

const sourceTag = (p: InstalledPlugin) => p.source?.startsWith('verified:') ? 'Verified'
    : p.source?.startsWith('upload:') ? 'Uploaded' : p.source ? 'From a link' : 'Built in';

/**
 * Host area > Extensions: features added to gmAdmin itself (game plugins and mods are on each server's page)
 */
export default function HostExtensionsPage() {
    const swr = useApi<PluginsResp>('/gmadmin/plugins');
    const builtinSwr = useApi<BuiltinResp>('/hosting/extensions/builtin');
    const adds = useApi<{ adds: Record<string, string[]>, pages: { where: string, id: string, label: string, from: string }[] }>('/hosting/extensions/adds');
    const [discordOpen, setDiscordOpen] = useState(false);
    const builtin = builtinSwr.data;
    const toggleDiscord = async () => {
        if (!builtin) return;
        setBusy('__discord');
        const on = !builtin.discord.on;
        const out = await act<BuiltinResp>('POST', '/hosting/extensions/builtin/discord', { on }, on ? 'Discord status is on.' : 'Discord status is off for every server.');
        setBusy(null);
        if (out) builtinSwr.mutate(out, { revalidate: false });
    };
    const builtinCard = (key: string, name: string, desc: string, on: boolean, settings: () => void, toggle: React.ReactNode) => (
        <article className="rounded-xl border bg-card p-4 flex flex-col gap-2 min-w-0" data-ext={key}>
            <div className="flex gap-2 items-start"><b className="flex-1 min-w-0 [overflow-wrap:anywhere]">{name}</b><Tag tone="blue">Built in</Tag></div>
            <div className="text-sm text-muted-foreground">{desc}</div>
            {!on && <div className="text-xs text-muted-foreground">Turned off</div>}
            <div className="flex gap-2 flex-wrap mt-auto pt-1">
                <Button size="sm" variant="outline" onClick={settings}>Settings</Button>
                {toggle}
            </div>
        </article>
    );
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
                {builtinCard('shop', 'Shop', 'Plans people buy, with Stripe, PayPal and the credits wallet; extensions add more ways to pay', true, () => navigate('/host/shop'), <>
                    <div className="text-xs text-muted-foreground basis-full">Part of gmAdmin: open or close the shop in Shop → Ways to pay.</div>
                </>)}
                {installed.map((p) => (
                    <article key={p.id} className="rounded-xl border bg-card p-4 flex flex-col gap-2 min-w-0" data-ext={p.id}>
                        <div className="flex gap-2 items-start"><b className="flex-1 min-w-0 [overflow-wrap:anywhere]">{p.name}</b><Tag tone="blue">{sourceTag(p)}</Tag></div>
                        <div className="text-sm text-muted-foreground">{p.description || `Version ${p.version}`}</div>
                        {!!p.games?.length && <div className="text-xs text-muted-foreground">For {p.games.join(', ')} servers{p.forThisServer === false ? ' (its pages show on those servers)' : ''}</div>}
                        {p.error && <div className="text-sm text-destructive-inline">{p.error}</div>}
                        {!p.enabled && <div className="text-xs text-muted-foreground">Turned off</div>}
                        {!!adds.data?.adds[p.id]?.length && <ul className="text-xs text-muted-foreground m-0 pl-4" data-adds>{adds.data.adds[p.id].map((a) => <li key={a}>{a}</li>)}</ul>}
                        {(adds.data?.pages ?? []).filter((x) => x.from === p.id && x.where === 'host').map((x) => (
                            <Link key={x.id} href={`/plugin/${p.id}/${x.id}`} className="text-xs text-blue-300">{x.label}</Link>
                        ))}
                        <div className="flex gap-2 flex-wrap mt-auto pt-1">
                            {p.pages[0] && p.enabled && p.loaded && <Link href={`/plugin/${p.id}/${p.pages[0].id}`} className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">Settings</Link>}
                            <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => run(p.id, `/gmadmin/plugins/${p.enabled ? 'disable' : 'enable'}`, { id: p.id }, p.enabled ? `${p.name} is off.` : `${p.name} is on.`)}>
                                {p.enabled ? 'Turn off' : 'Turn on'}
                            </Button>
                            <Button size="sm" variant="outline" className="text-destructive-inline" disabled={busy === p.id} onClick={() => remove(p)}>Remove</Button>
                        </div>
                    </article>
                ))}
                {builtin && builtinCard('discord-status', 'Discord status', 'Server status in a Discord channel', builtin.discord.on, () => setDiscordOpen(true),
                    <Button size="sm" variant="outline" disabled={busy === '__discord'} onClick={toggleDiscord}>{busy === '__discord' && <Loader2Icon className="size-4 mr-2 animate-spin" />}{builtin.discord.on ? 'Turn off' : 'Turn on'}</Button>)}
            </div>
        )}
        <section className="rounded-xl border bg-card p-4 flex flex-col gap-3">
            <h2 className="m-0 text-base font-semibold">What an extension can add</h2>
            <ul className="text-sm m-0 pl-[18px] flex flex-col gap-1.5">
                {[['Ways to pay in the shop', 'api.shop.payments.register'], ['Shop events (paid, renewed, changed, failed, cancelled, refunded)', 'api.shop.on'], ['Ways to reach servers, apps and gmAdmin', 'api.tunnels.register'],
                    ['Things the Discord bot can send for apps', 'api.discord.register'], ['Pages in Host area', 'api.ui.register'], ['Players of apps (allowed or not, seen)', 'api.players.check'],
                    ['Steps in recipes', 'api.registerRecipeTask'], ['Games', 'api.registerGameAdapter']].map(([a, b]) => <li key={b}><b>{a}</b> · <code>{b}</code></li>)}
            </ul>
            <p className="text-xs text-muted-foreground m-0">One set of rules for every part, in docs/plugins.md. The gmAdmin-wide ones are for global extensions ("global": true in plugin.json).</p>
        </section>
        <Dialog open={discordOpen} onOpenChange={setDiscordOpen}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Discord status</DialogTitle>
                    <DialogDescription>Each server can post its status in a Discord channel with its own bot. Its owner sets it up in the server's Settings → Discord. Turned off here, no server has it.</DialogDescription>
                </DialogHeader>
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground"><th className="font-medium p-2 border-b">Server</th><th className="font-medium p-2 border-b">Discord</th><th className="border-b" /></tr></thead>
                        <tbody>
                            {(builtin?.discord.servers ?? []).map((sv) => (
                                <tr key={sv.id} className="border-b last:border-0" data-discord-server={sv.id}>
                                    <td className="p-2">{sv.name}</td>
                                    <td className="p-2"><Tag tone={sv.setUp ? 'green' : 'plain'}>{sv.setUp ? 'Set up' : 'Not set up'}</Tag></td>
                                    <td className="p-2 text-right"><Button size="sm" variant="outline" onClick={() => switchServer(sv.id, '/server/settings')}>Settings</Button></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </DialogContent>
        </Dialog>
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
