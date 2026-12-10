import { useEffect, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useAuthedFetcher } from "@/hooks/fetch";
import { useGmPost } from "./api";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CheckRow } from "@/pages/billing/bits";

type BrowseItem = { id: string, title: string, previewUrl?: string, tags: string[], subscriptions?: number, children?: number };
type BrowseResp = { items: BrowseItem[], next: string | null, total: number, error?: string };

const workshopUrl = (id: string) => `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`;
const compact = new Intl.NumberFormat(undefined, { notation: 'compact' });

/**
 * Workshop & addons > Browse the Workshop: search the game's Workshop and subscribe the server to items
 */
export function WorkshopBrowse({ onServer, canManage, onAdded }: { onServer: Set<string>, canManage: boolean, onAdded: () => void }) {
    const fetcher = useAuthedFetcher();
    const post = useGmPost();
    const [q, setQ] = useState('');
    const [sort, setSort] = useState('subscribed');
    const [type, setType] = useState<'addons' | 'collections'>('addons');
    const [items, setItems] = useState<BrowseItem[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [state, setState] = useState<'loading' | 'more' | 'idle' | 'error'>('loading');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState<Record<string, boolean>>({});
    const [added, setAdded] = useState<Record<string, boolean>>({});
    //Subscribe asks first whether players download it, with Steam's type for it
    const [asking, setAsking] = useState<{ it: BrowseItem, type: string | null | undefined, players: boolean } | null>(null);
    const seq = useRef(0);

    const load = async (cursor: string | null) => {
        const mine = ++seq.current;
        setState(cursor ? 'more' : 'loading');
        try {
            const params = new URLSearchParams({ q, sort, type, ...(cursor ? { page: cursor } : {}) });
            const data = await fetcher<BrowseResp>(`/gmadmin/workshop/browse?${params}`);
            if (mine !== seq.current) return;
            if (data.error) { setError(data.error); return setState('error'); }
            setItems((old) => cursor ? [...old, ...data.items.filter((i) => !old.some((o) => o.id === i.id))] : data.items);
            setNext(data.next);
            setState('idle');
        } catch (e) {
            if (mine !== seq.current) return;
            setError((e as Error).message);
            setState('error');
        }
    };
    //a short wait after typing before searching
    useEffect(() => {
        const t = setTimeout(() => load(null), q ? 400 : 0);
        return () => clearTimeout(t);
    }, [q, sort, type]);

    const ask = async (it: BrowseItem) => {
        setAsking({ it, type: undefined, players: true });
        if (type === 'collections') return setAsking({ it, type: null, players: true });
        const d = await fetcher<{ type?: string | null }>(`/gmadmin/workshop/item?id=${it.id}`).catch(() => null);
        setAsking((a) => a && a.it.id === it.id ? { it, type: d?.type ?? null, players: d?.type !== 'Server content' } : a);
    };
    const subscribe = async (it: BrowseItem, players: boolean) => {
        setAsking(null);
        setBusy((b) => ({ ...b, [it.id]: true }));
        const resp = await post<{ added: number }>('/gmadmin/workshop/add', { input: it.id, clientDownload: players, download: false },
            type === 'collections' ? `Added the items of ${it.title}.` : `${it.title} is on the server's list.`);
        setBusy((b) => ({ ...b, [it.id]: false }));
        if (resp) { setAdded((a) => ({ ...a, [it.id]: true })); onAdded(); }
    };

    return (
        <div className="flex flex-col gap-3">
            <div className="flex gap-2 flex-wrap">
                <Input aria-label="Search the Workshop" placeholder="Search Garry's Mod Workshop" className="flex-1 min-w-[220px]" value={q} onChange={(e) => setQ(e.target.value)} />
                <select aria-label="Sort" className="h-10 rounded-md border bg-background px-3 text-sm" value={sort} onChange={(e) => setSort(e.target.value)}>
                    {/* the Workshop can't sort collections by subscribers */}
                    {type === 'addons' && <option value="subscribed">Most subscribed</option>}
                    <option value="recent">Most recent</option>
                    <option value="trend">Trending this week</option>
                </select>
                <select aria-label="Type" className="h-10 rounded-md border bg-background px-3 text-sm" value={type} onChange={(e) => { const t = e.target.value as 'addons' | 'collections'; setType(t); if (t === 'collections' && sort === 'subscribed') setSort('trend'); }}>
                    <option value="addons">Addons</option>
                    <option value="collections">Collections</option>
                </select>
            </div>
            {state === 'error' ? (
                <div className="rounded-xl border bg-card p-4 text-sm text-destructive-inline">{error}</div>
            ) : state === 'loading' ? (
                <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
            ) : !items.length ? (
                <div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">Nothing found.</div>
            ) : (
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))]">
                    {items.map((it) => {
                        const on = onServer.has(it.id) || added[it.id];
                        return (
                            <article key={it.id} className="rounded-xl border bg-card p-3 flex flex-col gap-2 min-w-0" data-ws={it.id}>
                                <a href={workshopUrl(it.id)} target="_blank" rel="noopener noreferrer" className="block aspect-video rounded-lg bg-muted overflow-hidden">
                                    {it.previewUrl && <img src={it.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" />}
                                </a>
                                <b className="text-sm leading-snug line-clamp-2 [overflow-wrap:anywhere]">{it.title}</b>
                                <div className="text-xs text-muted-foreground truncate">
                                    {[it.children !== undefined ? `${it.children} items` : it.tags.slice(0, 2).join(', '), it.subscriptions ? `${compact.format(it.subscriptions)} subscribers` : ''].filter(Boolean).join(' · ') || ' '}
                                </div>
                                <Button size="sm" variant="outline" disabled={!canManage || on || busy[it.id]} onClick={() => ask(it)}
                                    className={`mt-auto ${on ? 'disabled:opacity-100 bg-green-900 border-green-900 text-green-200' : ''}`}>
                                    {busy[it.id] ? <Loader2Icon className="size-4 animate-spin" /> : on ? 'On the server' : 'Subscribe'}
                                </Button>
                            </article>
                        );
                    })}
                </div>
            )}
            {state !== 'error' && next && items.length > 0 && (
                <Button variant="outline" className="self-center" disabled={state === 'more'} onClick={() => load(next)}>
                    {state === 'more' && <Loader2Icon className="size-4 mr-2 animate-spin" />}Show more
                </Button>
            )}
            <p className="text-xs text-muted-foreground m-0">Subscribe puts it on the server's Workshop list; it downloads at the next start.</p>
            <Dialog open={!!asking} onOpenChange={(o) => { if (!o) setAsking(null); }}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>Add {asking?.it.title}</DialogTitle>
                        <DialogDescription>{type === 'collections' ? 'Every item of the collection goes on the server\'s list.' : 'It goes on the server\'s Workshop list.'}</DialogDescription>
                    </DialogHeader>
                    {asking && <>
                        <div className="flex gap-3 items-center text-sm">
                            {asking.it.previewUrl && <img src={asking.it.previewUrl} alt="" className="w-24 h-[54px] rounded-lg object-cover" referrerPolicy="no-referrer" />}
                            <div>Workshop · {asking.it.id}{asking.type === undefined ? <><br /><Loader2Icon className="size-3.5 inline animate-spin" /></>
                                : asking.type ? <><br />Steam's type: <span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-secondary" data-ws-type>{asking.type}</span></> : null}</div>
                        </div>
                        <CheckRow checked={asking.players} onChange={(v) => setAsking({ ...asking, players: v })} title="Players download it"
                            hint="Players get it from the Workshop when they join. Turn it on if it has models, maps or sounds players need; only the server needs Lua-only addons." />
                    </>}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setAsking(null)}>Cancel</Button>
                        <Button disabled={!asking || asking.type === undefined} onClick={() => asking && subscribe(asking.it, asking.players)}>Add</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
