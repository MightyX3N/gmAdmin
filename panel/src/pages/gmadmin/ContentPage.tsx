import { LockIcon } from 'lucide-react';
import { useEffect, useState } from "react";
import { DownloadIcon, Loader2Icon, PackageIcon, PlugIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { txToast } from "@/components/TxToaster";
import { api, useApi } from "@/pages/hosting/api";
import { ConfirmButton, Empty, PageTitle } from "@/pages/hosting/bits";

export type ContentInfo = {
    kinds: { id: 'plugins' | 'mods', label: string, folder: string, loaders: string[] }[];
    mcVersion?: string | null;
    installed?: Record<string, { file: string, title: string | null, version: string | null, projectId: string | null, required?: boolean }[]>;
    required?: { title: string, versions: string, fits: boolean }[];
    mcVersion?: string | null;
    canManage?: boolean;
};
type Hit = { id: string, slug: string, title: string, description: string, author: string, downloads: number, icon: string | null };

const shortNum = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);

/**
 * Mods or plugins from Modrinth, for servers whose game takes them (Minecraft)
 */
export default function ContentPage({ kind }: { kind: 'plugins' | 'mods' }) {
    const info = useApi<ContentInfo>('/gmadmin/content');
    const k = info.data?.kinds.find((x) => x.id === kind);
    const [q, setQ] = useState('');
    const [version, setVersion] = useState('');
    const [hits, setHits] = useState<Hit[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    useEffect(() => { if (info.data?.mcVersion && !version) setVersion(info.data.mcVersion); }, [info.data?.mcVersion]);

    const search = async () => {
        setSearching(true);
        try {
            const out = await api<{ hits: Hit[] }>('GET', `/gmadmin/content/search?${new URLSearchParams({ kind, q, version })}`);
            setHits(out.hits);
        } catch (error) {
            txToast.error({ title: 'Search failed', msg: (error as Error).message });
        } finally {
            setSearching(false);
        }
    };
    //the most downloaded ones to start with
    useEffect(() => { if (k && hits === null && (version || info.data?.mcVersion === null)) search(); }, [k, version]);

    const install = async (h: Hit) => {
        setBusy(h.id);
        try {
            const out = await api<any>('POST', '/gmadmin/content/install', { kind, projectId: h.id, version });
            txToast.success(`${h.title} installed${out.restartNeeded ? '. Restart the server to load it.' : '.'}`);
            info.mutate();
        } catch (error) {
            txToast.error({ title: `Could not install ${h.title}`, msg: (error as Error).message });
        } finally {
            setBusy(null);
        }
    };

    if (info.isLoading) return <div className="p-8 flex justify-center"><Loader2Icon className="animate-spin" /></div>;
    const Icon = kind === 'plugins' ? PlugIcon : PackageIcon;
    if (!k) {
        return <div className="w-full px-2 md:px-0">
            <PageTitle title={kind === 'plugins' ? 'Plugins' : 'Mods'} icon={<Icon />} />
            <Empty icon={<Icon />} title="Not for this server">This server's game doesn't take {kind} from Modrinth.</Empty>
        </div>;
    }
    const installed = info.data?.installed?.[kind] ?? [];
    const installedIds = new Set(installed.map((i) => i.projectId).filter(Boolean));

    return (
        <div className="w-full px-2 md:px-0 space-y-4 mb-10" data-testid="content-page">
            <PageTitle title={k.label} icon={<Icon />} />
            <Card className="p-4 grid gap-2">
                <div className="font-medium">Installed ({installed.length})</div>
                {!installed.length && <p className="text-sm text-muted-foreground">Nothing in <span className="font-mono">{k.folder}/</span> yet.</p>}
                {(info.data?.required ?? []).filter((r) => !r.fits).map((r) => (
                    <p key={r.title} className="text-sm text-muted-foreground m-0">
                        <LockIcon className="size-3.5 inline mr-1" />The host requires {r.title} for {r.versions}. This server runs {info.data?.mcVersion ?? 'another version'}, so it doesn't get it.
                    </p>
                ))}
                {installed.map((i) => (
                    <div key={i.file} className="flex items-center gap-3 text-sm border-t pt-2" data-installed={i.file}>
                        <div className="grow min-w-0">
                            <div className="font-medium truncate">{i.title ?? i.file}{i.required && <span className="ml-2 inline-flex items-center gap-1 text-xs font-semibold px-2 py-[2px] rounded-full bg-amber-950 text-amber-300"><LockIcon className="size-3" />Required by host</span>}</div>
                            <div className="text-xs text-muted-foreground truncate">{i.version ? `${i.version} · ` : ''}{k.folder}/{i.file}</div>
                        </div>
                        {i.required ? <span className="text-xs text-muted-foreground">Can't be removed</span> : info.data?.canManage && (
                            <ConfirmButton label="Remove" size="sm" icon={<Trash2Icon className="mr-2 h-4 w-4" />}
                                title={`Remove ${i.title ?? i.file}?`} message="The file is deleted. Restart the server for it to unload."
                                onConfirm={async () => {
                                    try {
                                        await api('POST', '/gmadmin/content/remove', { kind, file: i.file });
                                        info.mutate();
                                    } catch (error) {
                                        txToast.error({ title: 'Error', msg: (error as Error).message });
                                    }
                                }} />
                        )}
                    </div>
                ))}
            </Card>

            {info.data?.canManage && (
                <Card className="p-4 grid gap-3">
                    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
                        <Input className="grow basis-60" placeholder={`Search ${k.label.toLowerCase()} on Modrinth`} value={q} onChange={(e) => setQ(e.target.value)} data-testid="content-search" />
                        <Input className="w-36" placeholder="Minecraft version" value={version} onChange={(e) => setVersion(e.target.value.trim())} title="Only show ones made for this version" />
                        <Button type="submit" variant="outline" disabled={searching}>
                            {searching ? <Loader2Icon className="mr-2 h-4 w-4 animate-spin" /> : <SearchIcon className="mr-2 h-4 w-4" />}Search
                        </Button>
                    </form>
                    <p className="text-xs text-muted-foreground">
                        From Modrinth, for {k.loaders.join(' / ')}{version ? ` on Minecraft ${version}` : ''}. Files are made by their authors: install what you trust.
                    </p>
                    {hits === null ? null : !hits.length ? (
                        <p className="text-sm text-muted-foreground">Nothing found.</p>
                    ) : (
                        <div className="grid gap-2 sm:grid-cols-2">
                            {hits.map((h) => (
                                <div key={h.id} className="flex gap-3 rounded-md border p-3" data-hit={h.slug}>
                                    {h.icon ? <img src={h.icon} alt="" className="size-12 rounded-md shrink-0 object-cover" loading="lazy" />
                                        : <div className="size-12 rounded-md bg-secondary shrink-0" />}
                                    <div className="grow min-w-0">
                                        <div className="flex items-start gap-2">
                                            <a href={`https://modrinth.com/project/${h.slug}`} target="_blank" rel="noreferrer" className="font-medium hover:underline grow truncate">{h.title}</a>
                                            <span className="text-xs text-muted-foreground shrink-0">{shortNum(h.downloads)}</span>
                                        </div>
                                        <p className="text-xs text-muted-foreground line-clamp-2">{h.description}</p>
                                        <div className="flex items-center justify-between mt-1.5">
                                            <span className="text-xs text-muted-foreground truncate">by {h.author}</span>
                                            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => install(h)} data-testid={`install-${h.slug}`}>
                                                {busy === h.id ? <Loader2Icon className="mr-2 h-4 w-4 animate-spin" /> : <DownloadIcon className="mr-2 h-4 w-4" />}
                                                {installedIds.has(h.id) ? 'Update' : 'Install'}
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </Card>
            )}
        </div>
    );
}
