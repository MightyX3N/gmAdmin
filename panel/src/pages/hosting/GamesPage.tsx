import { LibraryTabs } from "@/pages/apps/HostAppsPage";
import { navigate } from 'wouter/use-browser-location';
import { useMemo, useRef, useState } from "react";
import { GamepadIcon, LibraryIcon, Loader2Icon, PencilIcon, SearchIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { txToast } from "@/components/TxToaster";
const toast = Object.assign((m: string, _o?: unknown) => { txToast.info(m); }, {
    success: (m: string) => txToast.success(m),
    error: (m: string, _o?: unknown) => txToast.error({ title: "Error", msg: m }),
});
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, api, formatMb, useApi, type Game } from "./api";
import { ConfirmButton, Empty, Field, SizeInput, PageTitle } from "./bits";

type LibraryEntry = { file: string, name: string, category: string, description: string, uuid: string, minMemory?: number, minDisk?: number, installed: boolean };

function LibraryDialog({ open, onClose, onImported }: { open: boolean, onClose: () => void, onImported: () => void }) {
    const libSwr = useApi<LibraryEntry[]>(open ? '/hosting/games/library' : null);
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState('');
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const list = libSwr.data ?? [];
    const categories = useMemo(() => [...new Set(list.map((e) => e.category))], [list]);
    const filtered = list.filter((e) => (!category || e.category === category)
        && (!search.trim() || `${e.name} ${e.description}`.toLowerCase().includes(search.trim().toLowerCase())));
    const toggle = (f: string) => setPicked((p) => { const n = new Set(p); n.has(f) ? n.delete(f) : n.add(f); return n; });
    const importNow = async () => {
        setBusy(true);
        const r = await act<{ imported: number }>('POST', '/hosting/games/library/import', { files: [...picked] });
        setBusy(false);
        if (r) {
            toast.success(`Added ${r.imported} game(s)`);
            setPicked(new Set());
            onImported();
            onClose();
        }
    };
    return (
        <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-4xl h-[min(90dvh,860px)] flex flex-col">
                <DialogHeader>
                    <DialogTitle>Add games from the library</DialogTitle>
                    <DialogDescription>
                        {list.length} games from the Pelican egg collections (MIT). Minimum RAM and storage are filled in where the game's own docs state them, and gmAdmin shows what servers really use; you can change them after.
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-wrap gap-2">
                    <div className="relative grow basis-60">
                        <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                        <Input className="pl-8" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
                    </div>
                    {['', ...categories].map((c) => (
                        <Button key={c || 'all'} size="sm" variant={category === c ? 'default' : 'outline'} onClick={() => setCategory(c)}>{c || 'All'}</Button>
                    ))}
                </div>
                <div className="grow overflow-y-auto border rounded-md">
                    {libSwr.isLoading ? <div className="flex justify-center py-10"><Loader2Icon className="size-5 animate-spin" /></div> : filtered.map((e) => (
                        <label key={e.file} className="flex items-start gap-3 px-3 py-2 border-b last:border-b-0 hover:bg-secondary/30 cursor-pointer">
                            <Checkbox className="mt-1" checked={picked.has(e.file)} onCheckedChange={() => toggle(e.file)} disabled={e.installed} aria-label={`Pick ${e.name}`} />
                            <div className="min-w-0 grow">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{e.name}</span>
                                    <span className="text-xs text-muted-foreground">{e.category}</span>
                                    {e.installed && <span className="text-[10px] font-semibold uppercase tracking-wider rounded bg-success/20 text-success-inline px-1.5 py-0.5">Added</span>}
                                </div>
                                <div className="text-xs text-muted-foreground line-clamp-1">{e.description}</div>
                            </div>
                            <div className="text-xs text-muted-foreground text-right shrink-0 hidden sm:block">
                                {e.minMemory ? `${formatMb(e.minMemory)} RAM` : ''}{e.minMemory && e.minDisk ? ' · ' : ''}{e.minDisk ? `${formatMb(e.minDisk)}` : ''}
                            </div>
                        </label>
                    ))}
                </div>
                <DialogFooter className="gap-2 items-center">
                    <span className="text-sm text-muted-foreground mr-auto">{picked.size} picked</span>
                    <Button variant="outline" onClick={onClose}>Cancel</Button>
                    <Button onClick={importNow} disabled={!picked.size || busy}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Add {picked.size || ''} game{picked.size === 1 ? '' : 's'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function GameDialog({ game, onClose, onSaved }: { game: Game | null, onClose: () => void, onSaved: () => void }) {
    const [state, setState] = useState<any>(null);
    if (game && (!state || state.id !== game.id)) {
        setState({
            id: game.id, name: game.name, category: game.category, enabled: game.enabled,
            minMemory: game.minSet.memory, minDisk: game.minSet.disk, minCpu: game.minSet.cpu === null ? '' : String(game.minSet.cpu),
            portsNeeded: String(game.portsNeeded), gmadminPanel: game.gmadminPanel,
        });
    }
    const [busy, setBusy] = useState(false);
    if (!game || !state) return null;
    const set = (k: string, v: unknown) => setState((s: any) => ({ ...s, [k]: v }));
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const ok = await act('PATCH', `/hosting/games/${game.id}`, {
            name: state.name, category: state.category, enabled: state.enabled,
            minMemory: state.minMemory, minDisk: state.minDisk, minCpu: state.minCpu === '' ? null : Number(state.minCpu),
            portsNeeded: Number(state.portsNeeded) || 1, gmadminPanel: state.gmadminPanel,
        }, 'Game saved');
        setBusy(false);
        if (ok) { onSaved(); onClose(); }
    };
    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
                <form onSubmit={save} className="grid gap-4">
                    <DialogHeader><DialogTitle>{game.name}</DialogTitle><DialogDescription>{game.source || 'Uploaded egg'}{game.author ? ` · by ${game.author}` : ''}</DialogDescription></DialogHeader>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Name"><Input value={state.name} onChange={(e) => set('name', e.target.value)} /></Field>
                        <Field label="Category"><Input value={state.category} onChange={(e) => set('category', e.target.value)} /></Field>
                        <Field label="Minimum RAM" hint={game.measured?.memory ? `Empty = no minimum. Servers of this game used up to ${formatMb(game.measured.memory)} here.` : 'Empty = no minimum.'}><SizeInput value={state.minMemory} onChange={(v) => set('minMemory', v)} allowEmpty placeholder="Not known" /></Field>
                        <Field label="Minimum storage" hint={game.measured?.disk ? `Empty = no minimum. Servers of this game used up to ${formatMb(game.measured.disk)} here.` : 'Empty = no minimum.'}><SizeInput value={state.minDisk} onChange={(v) => set('minDisk', v)} allowEmpty placeholder="Not known" /></Field>
                        <Field label="Minimum CPU (%)" hint="Empty = none."><Input inputMode="numeric" value={state.minCpu} onChange={(e) => set('minCpu', e.target.value.replace(/\D/g, ''))} /></Field>
                        <Field label="Ports each server gets" hint="Most games need 1; some need more (like query or RCON ports)."><Input inputMode="numeric" value={state.portsNeeded} onChange={(e) => set('portsNeeded', e.target.value.replace(/\D/g, ''))} /></Field>
                    </div>
                    <label className="flex items-center justify-between gap-3 text-sm">
                        <span><span className="font-medium">Available</span><br /><span className="text-muted-foreground">Off: hidden from customers; existing servers keep working.</span></span>
                        <Switch checked={state.enabled} onCheckedChange={(v) => set('enabled', v)} />
                    </label>
                    <label className="flex items-center justify-between gap-3 text-sm">
                        <span><span className="font-medium">gmAdmin panel</span><br /><span className="text-muted-foreground">Each server of this game gets its own gmAdmin panel.</span></span>
                        <Switch checked={state.gmadminPanel} onCheckedChange={(v) => set('gmadminPanel', v)} />
                    </label>
                    <details className="text-sm">
                        <summary className="cursor-pointer text-muted-foreground">Startup command</summary>
                        <pre className="mt-2 rounded-md border bg-secondary/40 p-3 text-xs font-mono whitespace-pre-wrap break-all">{game.startup}</pre>
                    </details>
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                        <Button type="submit" disabled={busy}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export default function GamesPage() {
    const gamesSwr = useApi<Game[]>('/hosting/games');
    const [libOpen, setLibOpen] = useState(false);
    const [editing, setEditing] = useState<Game | null>(null);
    const [search, setSearch] = useState('');
    const fileRef = useRef<HTMLInputElement>(null);
    const list = (gamesSwr.data ?? []).filter((g) => !search.trim() || g.name.toLowerCase().includes(search.trim().toLowerCase()));

    const upload = async (file: File | undefined) => {
        if (!file) return;
        try {
            const g = await api<Game>('POST', '/hosting/games/import', { egg: await file.text(), fileName: file.name });
            toast.success(`Added ${g.name}`);
            gamesSwr.mutate();
        } catch (error) {
            toast.error((error as Error).message);
        }
    };

    return (
        <div className="w-full px-2 md:px-0 mb-10">
            <PageTitle title="Games" icon={<GamepadIcon />}>
                <Button variant="outline" onClick={() => fileRef.current?.click()}><UploadIcon className="size-4 mr-1" /> Upload egg</Button>
                <Button onClick={() => setLibOpen(true)}><LibraryIcon className="size-4 mr-1" /> Add from library</Button>
                <input ref={fileRef} type="file" accept=".json,.yaml,.yml" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
            </PageTitle>
            <div className="mb-4"><LibraryTabs value="games" /></div>
            <p className="text-sm text-muted-foreground mb-4 max-w-3xl">
                The games customers can create servers of. Games are Pterodactyl/Pelican eggs, so any egg works. Set the minimum resources each game needs.
            </p>
            {!!gamesSwr.data?.length && (
                <div className="relative max-w-md mb-4">
                    <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                    <Input className="pl-8" placeholder="Search games" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
            )}
            {gamesSwr.isLoading ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin" /></div>
                : !gamesSwr.data?.length ? (
                    <Card><Empty icon={<GamepadIcon />} title="No games yet">
                        <Button className="mt-2" onClick={() => setLibOpen(true)}><LibraryIcon className="size-4 mr-1" /> Add games from the library</Button>
                    </Empty></Card>
                ) : (
                    <Card className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead className="text-left text-xs text-muted-foreground border-b">
                                <tr>
                                    <th className="p-3 font-semibold">Game</th>
                                    <th className="p-3 font-semibold hidden md:table-cell">Minimum</th>
                                    <th className="p-3 font-semibold hidden md:table-cell">Servers</th>
                                    <th className="p-3 font-semibold">Available</th>
                                    <th className="p-3" />
                                </tr>
                            </thead>
                            <tbody>
                                {list.map((g) => (
                                    <tr key={g.id} className="border-b last:border-b-0 hover:bg-secondary/30">
                                        <td className="p-3"><a href={`/host/library/${g.id}`} onClick={(e) => { e.preventDefault(); navigate(`/host/library/${g.id}`); }} className="font-medium hover:underline">{g.name}</a><div className="text-xs text-muted-foreground">{g.category}</div></td>
                                        <td className="p-3 hidden md:table-cell text-muted-foreground">
                                            {g.minimums.memory || g.minimums.disk
                                                ? <>{g.minimums.memory ? `${formatMb(g.minimums.memory)} RAM` : 'RAM not known'} · {g.minimums.disk ? formatMb(g.minimums.disk) : 'storage not known'}{g.minimums.cpu ? ` · ${g.minimums.cpu}% CPU` : ''}</>
                                                : 'Not known'}
                                            {g.measured && <div className="text-xs">used up to {g.measured.memory ? formatMb(g.measured.memory) : '?'} RAM · {g.measured.disk ? formatMb(g.measured.disk) : '?'} here</div>}
                                        </td>
                                        <td className="p-3 hidden md:table-cell">{g.serverCount}</td>
                                        <td className="p-3">
                                            <Switch checked={g.enabled} aria-label={`${g.name} available`} onCheckedChange={async (v) => {
                                                if (await act('PATCH', `/hosting/games/${g.id}`, { enabled: v })) gamesSwr.mutate();
                                            }} />
                                        </td>
                                        <td className="p-3 text-right whitespace-nowrap">
                                            <Button size="sm" variant="outline" className="mr-1" onClick={() => navigate(`/host/library/${g.id}`)}>Players &amp; plugins</Button>
                                            <Button size="icon" variant="ghost" aria-label={`Edit ${g.name}`} onClick={() => setEditing(g)}><PencilIcon className="size-4" /></Button>
                                            <ConfirmButton
                                                label="Remove game" size="icon" variant="ghost-destructive" ariaLabel={`Remove ${g.name}`}
                                                icon={<Trash2Icon className="size-4" />}
                                                title={`Remove ${g.name}?`}
                                                message="It disappears from the game list. Games that still have servers can't be removed (turn them off instead)."
                                                onConfirm={async () => { if (await act('DELETE', `/hosting/games/${g.id}`, undefined, `Removed ${g.name}`)) gamesSwr.mutate(); }}
                                            />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </Card>
                )}
            <LibraryDialog open={libOpen} onClose={() => setLibOpen(false)} onImported={() => gamesSwr.mutate()} />
            <GameDialog game={editing} onClose={() => setEditing(null)} onSaved={() => gamesSwr.mutate()} />
        </div>
    );
}
