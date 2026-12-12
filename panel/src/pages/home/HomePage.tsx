import { AlertTriangleIcon, ChevronLeftIcon, ChevronRightIcon, Loader2Icon, PlayIcon, PlusIcon, SearchIcon, ServerIcon, SlidersHorizontalIcon, SquareIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { switchServer } from '@/lib/currentServer';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { inLists, useServersList, type AppSummary, type ServerSummary } from '@/pages/gmadmin/ServersPage';
import { Meter, PageHeading, pillKindOf, Segmented, StackTable, StatusPill, Tag } from '@/components/gm/bits';
import { GameTile } from '@/components/gm/GameTile';
import { gb, poolMeters, usedOf, type Pool } from '@/pages/pools/poolsApi';
import { cn } from '@/lib/utils';

/** Opens a server's panel (its dashboard, or the page given) */
export const openServer = (id: string, page = '/server') => switchServer(id, page);

type Item = (ServerSummary | AppSummary) & {
    icon?: string | null; memoryUsed?: number | null; detail?: string | null; recipeGroup?: string | null;
    plan?: { name: string, poolId?: number, paused?: boolean } | null; kindName?: string; appId?: string;
};
const isApp = (s: Item): s is AppSummary & Item => 'appId' in s && !!s.appId;
const gameName = (s: Item) => (isApp(s) ? s.kindName ?? 'App' : s.game ?? 'Not set up');
/** Needs someone: waiting for its EULA, stopped starting, crashed, the install failed */
const needsYou = (s: Item) => ['eula', 'crashloop', 'failed', 'crashed', 'offline', 'port'].includes(pillKindOf(s));
const whyText = (s: Item) => {
    const k = pillKindOf(s);
    const pt = (s as { portTaken?: { port: number, by: string } }).portTaken;
    if (k === 'port' && pt) return `can't start: port ${pt.port} is used by something else (${pt.by})`;
    return k === 'eula' ? 'is waiting for its EULA' : k === 'crashloop' ? 'stopped starting (it kept crashing)' : k === 'failed' ? 'didn\'t install' : k === 'crashed' ? 'stopped unexpectedly' : 'isn\'t answering';
};
const playersOf = (s: Item) => (isApp(s) ? '—' : s.running ? `${s.players}${s.maxPlayers ? ` / ${s.maxPlayers}` : ''}` : '—');

/** Start and Stop from Home */
function usePower(server: Item, onChange: () => void) {
    const [busy, setBusy] = useState(false);
    const power = async (action: 'start' | 'stop') => {
        setBusy(true);
        try {
            //the request goes to this server, whichever server the tab looks at (an app: its own address)
            const resp = isApp(server)
                ? await api<{ msg?: string }>('POST', `/gmadmin/apps/${server.appId}/${action}`, {})
                : await api<{ msg?: string }>('POST', '/fxserver/controls', { action }, { server: server.id });
            txToast.success(resp?.msg ?? (action === 'start' ? 'Started.' : 'Stopped.'));
            onChange();
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const canStart = !busy && !server.install && !(isApp(server) && ['installing', 'removing', 'updating'].includes(server.appState)) && !server.plan?.paused;
    return { busy, power, canStart };
}
const openItem = (s: Item) => (isApp(s) ? navigate(`/app/${s.appId}`) : openServer(s.id));

function MemoryMeter({ s, label = 'Memory' }: { s: Item, label?: string }) {
    const total = s.resources?.memory ?? null;
    const used = s.memoryUsed ?? 0;
    if (!total) return null;
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <div className="text-xs flex justify-between gap-1.5">{label && <span className="text-muted-foreground">{label}</span>}<span>{usedOf(used, total)} of {gb(total)}</span></div>
            <Meter pct={Math.round(used / total * 100)} />
        </div>
    );
}

function ServerCard({ s, onChange }: { s: Item, onChange: () => void }) {
    const { busy, power, canStart } = usePower(s, onChange);
    const app = isApp(s);
    return (
        <article className="rounded-xl border bg-card p-4 flex flex-col gap-3 min-w-0" data-server={s.name}>
            <div className="flex gap-3 items-start">
                <GameTile name={gameName(s)} icon={s.icon} />
                <div className="flex-1 min-w-0">
                    <h3 className="m-0 text-base font-semibold truncate">{s.name}</h3>
                    <div className="text-xs text-muted-foreground truncate">{gameName(s)}{s.detail ? ` · ${s.detail}` : ''}{app ? ' · app' : ''}</div>
                </div>
                <StatusPill server={s} />
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
                <div><div className="text-xs text-muted-foreground">{app ? 'Users' : 'Players'}</div>{playersOf(s)}</div>
                <div className="min-w-0"><div className="text-xs text-muted-foreground">Address</div>
                    <span className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{s.address ?? '—'}</span>
                </div>
            </div>
            <MemoryMeter s={s} />
            <div className="flex gap-2 flex-wrap items-center">
                <Button onClick={() => openItem(s)}>Open</Button>
                {s.canControl === false ? null : s.running
                    ? <Button variant="outline" disabled={busy} onClick={() => power('stop')}><SquareIcon className="size-4 mr-2" />Stop</Button>
                    : <Button variant="outline" disabled={!canStart} onClick={() => power('start')}><PlayIcon className="size-4 mr-2" />Start</Button>}
                <span className="flex-1" />
                {s.recipeGroup && <Tag tone="blue">{s.recipeGroup}</Tag>}
                {s.plan?.name && <Tag>{s.plan.name}</Tag>}
                {s.hostServer && <Tag tone="amber">Host server</Tag>}
            </div>
        </article>
    );
}

function ServerRow({ s, onChange }: { s: Item, onChange: () => void }) {
    const { busy, power, canStart } = usePower(s, onChange);
    const app = isApp(s);
    return (
        <tr data-server={s.name}>
            <td>
                <div className="flex gap-2.5 items-center min-w-0">
                    <GameTile name={gameName(s)} icon={s.icon} size={32} />
                    <div className="min-w-0"><button type="button" className="font-semibold hover:underline text-left" onClick={() => openItem(s)}>{s.name}</button>
                        <div className="text-xs text-muted-foreground">{gameName(s)}{app ? ' · app' : ''}</div></div>
                </div>
            </td>
            <td><StatusPill server={s} /></td>
            <td>{s.plan?.name ?? (s.hostServer ? 'Host server' : '—')}</td>
            <td><code className="text-[12.5px] [overflow-wrap:anywhere]">{s.address ?? '—'}</code></td>
            <td><div className="min-w-[110px]"><MemoryMeter s={s} label="" /></div></td>
            <td>{playersOf(s)}</td>
            <td>
                <div className="flex gap-1.5">
                    <Button variant="outline" size="sm" onClick={() => openItem(s)}>Open</Button>
                    {s.canControl === false ? null : s.running
                        ? <Button variant="outline" size="sm" aria-label={`Stop ${s.name}`} disabled={busy} onClick={() => power('stop')}><SquareIcon className="size-4" /></Button>
                        : <Button variant="outline" size="sm" aria-label={`Start ${s.name}`} disabled={!canStart} onClick={() => power('start')}><PlayIcon className="size-4" /></Button>}
                </div>
            </td>
        </tr>
    );
}

/** The limits of each pool (memory, disk, servers and apps, ports), with its Ports and Change plan */
function PoolLimits({ pools, shop }: { pools: Pool[], shop: boolean }) {
    const [at, setAt] = useState(0);
    const withLimits = pools.filter((p) => poolMeters(p).length);
    if (!withLimits.length) return null;
    const card = (p: Pool, compact = false) => (
        <div key={p.id} className="rounded-xl border bg-card p-3.5 flex flex-col gap-2.5 min-w-0" data-pool={p.label}>
            <div className="flex gap-2 items-center flex-wrap">
                <b>{p.label}</b><span className="text-xs text-muted-foreground">{p.plan}{p.node ? ` · ${p.node.name}` : ''}</span>
                {p.status !== 'active' && <Tag tone="amber">{p.status === 'paused' ? 'Paused: not paid' : 'Moving'}</Tag>}
                <span className="flex-1" />
                {compact && withLimits.length > 1
                    ? <button type="button" className="text-xs text-muted-foreground" onClick={() => setAt((at + 1) % withLimits.length)}>{at + 1} of {withLimits.length} pools ›</button>
                    : <>
                        <Link href={`/account/pools/${p.id}/ports`} className="text-sm text-blue-300 hover:underline">Ports</Link>
                        {shop && p.sub && <Link href={`/account/plans/${p.sub.id}/change`} className="text-sm text-blue-300 hover:underline">Change plan</Link>}
                    </>}
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]">
                {poolMeters(p).slice(0, compact ? 3 : 4).map((m) => (
                    <div key={m.label} className="flex flex-col gap-1 min-w-0">
                        <div className="text-xs flex justify-between gap-1.5"><span className="text-muted-foreground">{m.label}</span><span>{m.used} of {m.total}</span></div>
                        <Meter pct={m.pct} />
                    </div>
                ))}
            </div>
        </div>
    );
    return <>
        <section aria-label="Your limits" className="hidden sm:grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))]">{withLimits.map((p) => card(p))}</section>
        <section aria-label="Your limits" className="sm:hidden">{card(withLimits[Math.min(at, withLimits.length - 1)], true)}</section>
    </>;
}

type View = 'cards' | 'list';
const CARD_MIN = 300;
const GAP = 16;

/** How many fit on a page: the columns that fit the width, times the rows that fit the screen's height (list: rows) */
function usePageSize(view: View, ref: React.RefObject<HTMLDivElement | null>) {
    const [size, setSize] = useState(8);
    useLayoutEffect(() => {
        const measure = () => {
            const w = ref.current?.clientWidth ?? window.innerWidth;
            const h = window.innerHeight;
            if (view === 'list') {
                setSize(Math.max(6, Math.floor((h - 260) / 58)));
            } else {
                const cols = Math.max(1, Math.floor((w + GAP) / (CARD_MIN + GAP)));
                const rows = Math.max(2, Math.floor((h - 260) / 250));
                setSize(cols * rows);
            }
        };
        measure();
        const ro = new ResizeObserver(measure);
        if (ref.current) ro.observe(ref.current);
        window.addEventListener('resize', measure);
        return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
    }, [view, ref]);
    return size;
}

/**
 * Home: your servers and apps, the limits of your pools, and what needs you. Search, filters, paging and
 * Cards/List show once there are more than fit on one page.
 */
export default function HomePage() {
    const swr = useServersList(5000);
    const poolsSwr = useApi<{ pools: Pool[] }>('/gmadmin/pools', { refreshInterval: 15000 });
    const acct = useApi<{ shop?: boolean }>('/gmadmin/account');
    const prefs = useApi<{ homeView: View }>('/gmadmin/prefs');
    const [view, setView] = useState<View>('cards');
    useEffect(() => { if (prefs.data?.homeView) setView(prefs.data.homeView); }, [prefs.data?.homeView]);
    const changeView = (v: View) => {
        setView(v);
        api('PUT', '/gmadmin/prefs', { homeView: v }).catch(() => { });
    };
    const [q, setQ] = useState('');
    const [kind, setKind] = useState<'all' | 'games' | 'apps'>('all');
    const [status, setStatus] = useState<'any' | 'online' | 'offline' | 'attention'>('any');
    const [pool, setPool] = useState<string>('all');
    const [page, setPage] = useState(0);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const wrapRef = useRef<HTMLDivElement>(null);
    const pageSize = usePageSize(view, wrapRef);

    const items: Item[] = useMemo(() => [...inLists(swr.data?.servers ?? []), ...inLists(swr.data?.apps ?? [])] as Item[], [swr.data]);
    const waiting = items.filter(needsYou);
    const pools = poolsSwr.data?.pools ?? [];
    const poolNames = [...new Set(items.map((s) => s.plan?.name).filter(Boolean))] as string[];
    const shown = items.filter((s) => {
        if (q && !`${s.name} ${gameName(s)} ${s.address ?? ''}`.toLowerCase().includes(q.toLowerCase())) return false;
        if (kind === 'games' && isApp(s)) return false;
        if (kind === 'apps' && !isApp(s)) return false;
        if (status === 'online' && !s.running) return false;
        if (status === 'offline' && s.running) return false;
        if (status === 'attention' && !needsYou(s)) return false;
        if (pool !== 'all' && s.plan?.name !== pool) return false;
        return true;
    });
    //the tools only once there are more than fit on one page
    const many = items.length > pageSize;
    const pages = Math.max(1, Math.ceil(shown.length / pageSize));
    const at = Math.min(page, pages - 1);
    const onPage = many ? shown.slice(at * pageSize, at * pageSize + pageSize) : shown;
    useEffect(() => { setPage(0); }, [q, kind, status, pool]);
    const refresh = () => swr.mutate();

    const tools = many && (
        <div className="flex gap-2 flex-wrap items-center">
            <div className="relative flex-[1_1_240px] max-w-[380px]">
                <SearchIcon className="size-4 absolute left-2.5 top-3 text-muted-foreground" />
                <input aria-label="Search" placeholder="Search name, game or address" value={q} onChange={(e) => setQ(e.target.value)}
                    className="w-full h-10 rounded-md border bg-background pl-8 pr-3 text-sm" />
            </div>
            <button type="button" aria-label="Filters" className="sm:hidden h-10 w-11 inline-flex items-center justify-center rounded-md border" onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontalIcon className="size-4" /></button>
            <div className={cn('gap-2 flex-wrap items-center', filtersOpen ? 'flex' : 'hidden sm:flex')}>
                <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as any)} className="h-10 rounded-md border bg-background px-2 text-sm">
                    <option value="all">Games and apps</option><option value="games">Games</option><option value="apps">Apps</option>
                </select>
                <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as any)} className="h-10 rounded-md border bg-background px-2 text-sm">
                    <option value="any">Any status</option><option value="online">Online</option><option value="offline">Offline</option><option value="attention">Needs attention</option>
                </select>
                {poolNames.length > 1 && (
                    <select aria-label="Pool" value={pool} onChange={(e) => setPool(e.target.value)} className="h-10 rounded-md border bg-background px-2 text-sm">
                        <option value="all">All pools</option>{poolNames.map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                )}
            </div>
            <span className="flex-1" />
            <span className="hidden sm:block"><Segmented label="View" value={view} onChange={changeView} options={[{ id: 'cards', label: 'Cards' }, { id: 'list', label: 'List' }]} /></span>
        </div>
    );

    return <div ref={wrapRef} className="flex flex-col gap-4 min-w-0">
        <PageHeading
            title="Home"
            sub="Your servers and apps."
            actions={swr.data?.canCreate ? <Button onClick={() => navigate('/servers/new')}><PlusIcon className="size-4 mr-2" />Add server</Button> : null}
        />
        <PoolLimits pools={pools} shop={!!acct.data?.shop} />
        {waiting.length > 0 && (
            <div className="rounded-xl border border-amber-800 bg-amber-950/50 p-4 flex gap-3 items-center flex-wrap" data-testid="needs-you">
                <AlertTriangleIcon className="size-5 text-amber-300 shrink-0" />
                <div className="flex-1 min-w-[220px]"><b>{waiting.length === 1 ? '1 needs you.' : `${waiting.length} need you.`}</b>{' '}
                    <span className="text-sm">{waiting.map((s) => `${s.name} ${whyText(s)}`).join(' · ')}.</span></div>
                {waiting.length === 1
                    ? <Button variant="outline" onClick={() => (isApp(waiting[0]) ? navigate(`/app/${waiting[0].appId}`) : openServer(waiting[0].id, '/server/console'))}>{pillKindOf(waiting[0]) === 'eula' ? 'Review and accept' : 'Open'}</Button>
                    : <Button variant="outline" onClick={() => { setStatus('attention'); setFiltersOpen(true); }}>Show them</Button>}
            </div>
        )}
        {tools}
        {!swr.data ? (
            <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>
        ) : !items.length ? (
            <div className="rounded-xl border bg-card p-10 flex flex-col items-center gap-3 text-center">
                <ServerIcon className="size-10 text-muted-foreground" />
                <b>No servers yet</b>
                <span className="text-sm text-muted-foreground">{swr.data.canCreate ? 'Add one to get started.' : 'Servers shared with you show up here.'}</span>
                {swr.data.canCreate && <Button onClick={() => navigate('/servers/new')}><PlusIcon className="size-4 mr-2" />Add server</Button>}
            </div>
        ) : !shown.length ? (
            <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground text-center">Nothing matches. <button type="button" className="underline" onClick={() => { setQ(''); setKind('all'); setStatus('any'); setPool('all'); }}>Show everything</button></div>
        ) : view === 'list' && many ? (
            <section className="rounded-xl border bg-card p-4 min-w-0">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>Name</th><th>Status</th><th>Pool</th><th>Address</th><th>Memory</th><th>Players or users</th><th /></tr></thead>
                        <tbody>{onPage.map((s) => <ServerRow key={s.id} s={s} onChange={refresh} />)}</tbody>
                    </table>
                </StackTable>
            </section>
        ) : (
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))]">
                {onPage.map((s) => <ServerCard key={s.id} s={s} onChange={refresh} />)}
            </div>
        )}
        {many && pages > 1 && (
            <nav aria-label="Pages" className="flex gap-1.5 items-center justify-center flex-wrap">
                <span className="text-sm text-muted-foreground mr-2">{at * pageSize + 1}–{Math.min(shown.length, at * pageSize + pageSize)} of {shown.length}</span>
                <Button variant="outline" size="sm" aria-label="Previous page" disabled={at === 0} onClick={() => setPage(at - 1)}><ChevronLeftIcon className="size-4" /></Button>
                {Array.from({ length: pages }, (_, i) => (
                    <Button key={i} variant="outline" size="sm" aria-current={i === at ? 'page' : undefined} className={i === at ? 'bg-zinc-700' : ''} onClick={() => setPage(i)}>{i + 1}</Button>
                ))}
                <Button variant="outline" size="sm" aria-label="Next page" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}><ChevronRightIcon className="size-4" /></Button>
            </nav>
        )}
    </div>;
}
