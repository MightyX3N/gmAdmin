import { useEffect, useState } from 'react';
import { ChevronLeftIcon, Loader2Icon, LockIcon, PlusIcon, SearchIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { PageHeading, Section } from '@/components/gm/bits';
import { act, api, useApi } from '@/pages/hosting/api';
import { CheckRow } from '@/pages/billing/bits';
import { describeSource, type Kind } from '@/pages/server/SourcePages';
import { GameTile } from '@/components/gm/GameTile';
import { RadioCard } from '@/pages/billing/bits';
import { txToast } from '@/components/TxToaster';

type Source = any;
type Mandatory = { id?: string, title: string, from: 'modrinth' | 'link' | 'workshop', ref: string, kind: 'plugins' | 'mods' | 'addons', versions: string, clientDownload?: boolean, type?: string | null };
type Extras = {
    game: { id: number, name: string, category: string, source?: string | null, icon: string | null, portsNeeded: number, portRule: { kind: string, ports: number[], proto: string } };
    servers: number;
    sources: { players?: Source, allowlist?: Source, bans?: Source, admins?: Source, ownersCanChange?: boolean };
    custom: boolean;
    mandatory: Mandatory[];
    /** what can be made mandatory: Workshop addons, Modrinth plugins/mods, or nothing */
    content: 'workshop' | 'modrinth' | null;
};

const KINDS: { kind: Kind, title: string }[] = [{ kind: 'players', title: 'Players' }, { kind: 'allowlist', title: 'Allowlist' }, { kind: 'bans', title: 'Bans' }, { kind: 'admins', title: 'Admins' }];
const typeLabel = (s: Source) => !s ? 'Not set' : ({ file: 'File', http: 'HTTP address', command: 'Console command', query: 'Query protocol', builtin: 'Built in' } as Record<string, string>)[s.type] ?? s.type;

/** The fields of one source, for the host */
function SourceEditor({ kind, value, onSave, onCancel }: { kind: Kind, value: Source, onSave: (s: Source | null) => void, onCancel: () => void }) {
    const [type, setType] = useState<string>(value?.type ?? 'file');
    const [f, setF] = useState<Record<string, string>>({ ...(value ?? {}) });
    const fld = (k: string, label: string, ph = '') => (
        <label className="flex flex-col gap-1.5 text-sm min-w-0"><span>{label}</span>
            <Input value={f[k] ?? ''} placeholder={ph} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
    );
    const types = kind === 'players' ? ['file', 'http', 'command', 'query', 'none'] : ['file', 'http', 'none'];
    return (
        <div className="flex flex-col gap-3 rounded-xl border p-3">
            <div className="flex gap-1 flex-wrap">
                {types.map((t) => <Button key={t} size="sm" variant={type === t ? 'secondary' : 'ghost'} onClick={() => setType(t)}>{t === 'none' ? 'Nothing' : typeLabel({ type: t })}</Button>)}
            </div>
            {type === 'file' && <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))]">
                {fld('path', 'Path in the server\'s folder', 'whitelist.json')}
                <label className="flex flex-col gap-1.5 text-sm"><span>Format</span>
                    <select className="h-10 rounded-md border bg-background px-3" value={f.format ?? 'lines'} onChange={(e) => setF({ ...f, format: e.target.value })}>
                        <option value="lines">One ID per line</option><option value="json">A JSON list</option><option value="objects">A JSON list of objects</option>
                    </select></label>
                {(f.format ?? 'lines') === 'objects' && <>{fld('idField', 'ID field', 'id')}{fld('nameField', 'Name field', 'name')}{kind === 'bans' && fld('reasonField', 'Reason field', 'reason')}{kind === 'admins' && fld('levelField', 'Level field (optional)', 'level')}</>}
                {fld('reloadCommand', 'Command after a change', 'eg. whitelist reload')}
                {kind !== 'players' && <>{fld('addCommand', 'While running, add with', '{name} {reason}')}{fld('removeCommand', 'While running, remove with', '{name}')}</>}
            </div>}
            {type === 'http' && fld('url', 'Address (answers JSON)', 'https://...')}
            {type === 'command' && <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))]">{fld('command', 'Command', 'list')}{fld('pattern', 'Pattern (names in group 1, or name them (?<names>…) and (?<max>…))')}{fld('separator', 'Names separated by', ',')}</div>}
            {type === 'query' && fld('protocol', 'GameDig protocol', 'eg. valheim')}
            <div className="flex gap-2">
                <Button size="sm" onClick={() => onSave(type === 'none' ? null : { ...Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v === 'string' && v.trim() !== '' || typeof v === 'object')), type, ...(type === 'file' && !f.format ? { format: 'lines' } : {}) })}>Save</Button>
                <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
            </div>
        </div>
    );
}

type ModrinthHit = { project_id: string, title: string, description: string };
type WorkshopHit = { id: string, title: string, previewUrl?: string, type?: string | null, tags?: string[] };

/** Garry's Mod: an addon every server of the game gets, from the Workshop (players download it, or not) or a link */
function WorkshopMandatoryForm({ onAdd, onCancel }: { onAdd: (m: Mandatory) => void, onCancel: () => void }) {
    const [from, setFrom] = useState<'workshop' | 'link'>('workshop');
    const [q, setQ] = useState('');
    const [hits, setHits] = useState<WorkshopHit[]>([]);
    const [picked, setPicked] = useState<WorkshopHit | null>(null);
    const [players, setPlayers] = useState(true);
    const [link, setLink] = useState('');
    const [title, setTitle] = useState('');
    const [busy, setBusy] = useState(false);
    const pick = async (h: WorkshopHit) => {
        setPicked(h);
        //Steam's type for it, to help decide: server content usually isn't needed by players
        const d = await api<any>('GET', `/gmadmin/workshop/item?id=${h.id}`).catch(() => null);
        const type = d?.type ?? null;
        setPicked({ ...h, type });
        setPlayers(type !== 'Server content');
    };
    const search = async () => {
        setBusy(true);
        //a link or number: that item; else a search of the Workshop
        if (/\d{6,12}/.test(q)) {
            const d = await api<any>('GET', `/gmadmin/workshop/item?id=${encodeURIComponent(q)}`).catch((e) => ({ error: (e as Error).message }));
            setHits(d?.id ? [{ id: d.id, title: d.title, previewUrl: d.previewUrl, type: d.type }] : []);
            if (d?.id) await pick({ id: d.id, title: d.title, previewUrl: d.previewUrl, type: d.type });
        } else {
            const r = await api<any>('GET', `/gmadmin/workshop/browse?q=${encodeURIComponent(q)}`).catch(() => null);
            setHits((r?.items ?? []).slice(0, 8));
        }
        setBusy(false);
    };
    return (
        <div className="flex flex-col gap-3 rounded-xl border p-3" data-mandatory-form>
            <div className="flex gap-1 flex-wrap" role="tablist">
                <Button size="sm" variant={from === 'workshop' ? 'secondary' : 'ghost'} onClick={() => setFrom('workshop')}>From the Workshop</Button>
                <Button size="sm" variant={from === 'link' ? 'secondary' : 'ghost'} onClick={() => setFrom('link')}>From a link</Button>
            </div>
            {from === 'workshop' ? <>
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
                    <Input aria-label="Workshop item" placeholder="Search the Workshop, or paste a link or number" value={q} onChange={(e) => setQ(e.target.value)} />
                    <Button type="submit" variant="outline" disabled={busy || !q.trim()} aria-label="Search">{busy ? <Loader2Icon className="size-4 animate-spin" /> : <SearchIcon className="size-4" />}</Button>
                </form>
                <div className="flex flex-col gap-1">
                    {hits.map((h) => (
                        <button key={h.id} type="button" onClick={() => pick(h)} data-hit={h.id}
                            className={`text-left rounded-lg border px-3 py-2 text-sm flex gap-3 items-center ${picked?.id === h.id ? 'border-primary' : ''}`}>
                            {h.previewUrl && <img src={h.previewUrl} alt="" className="w-16 h-9 rounded object-cover shrink-0" />}
                            <span><b>{h.title}</b> <span className="text-muted-foreground">· {h.id}</span></span>
                        </button>
                    ))}
                </div>
                <CheckRow checked={players} onChange={setPlayers} title="Players download it"
                    hint={<>{picked?.type ? <>Steam's type for it: <b>{picked.type}</b>. </> : null}Turn it on for addons players need (models, maps, sounds); only the server needs Lua-only addons.</>} />
            </> : <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <label className="flex flex-col gap-1.5 text-sm"><span>Name</span><Input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                <label className="flex flex-col gap-1.5 text-sm"><span>Link to the addon's .zip</span><Input value={link} placeholder="https://.../myaddon.zip" onChange={(e) => setLink(e.target.value)} /></label>
            </div>}
            <div className="flex gap-2">
                <Button size="sm" disabled={from === 'workshop' ? !picked : !link.trim()} onClick={() => onAdd(from === 'workshop'
                    ? { title: picked!.title, from, ref: picked!.id, kind: 'addons', versions: '', clientDownload: players, type: picked!.type ?? null }
                    : { title: title || link.split('/').pop() || 'Addon', from, ref: link.trim(), kind: 'addons', versions: '', clientDownload: false })}>Add</Button>
                <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
            </div>
        </div>
    );
}

/** A plugin/mod every server of the game gets: from Modrinth (updates by itself) or a link */
function MandatoryForm({ onAdd, onCancel }: { onAdd: (m: Mandatory) => void, onCancel: () => void }) {
    const [from, setFrom] = useState<'modrinth' | 'link'>('modrinth');
    const [q, setQ] = useState('');
    const [hits, setHits] = useState<ModrinthHit[]>([]);
    const [picked, setPicked] = useState<ModrinthHit | null>(null);
    const [link, setLink] = useState('');
    const [title, setTitle] = useState('');
    const [kind, setKind] = useState<'plugins' | 'mods'>('plugins');
    const [versions, setVersions] = useState('');
    const search = async () => {
        const facets = JSON.stringify([[`project_type:${kind === 'mods' ? 'mod' : 'plugin'}`]]);
        const r = await fetch(`https://api.modrinth.com/v2/search?query=${encodeURIComponent(q)}&limit=8&facets=${encodeURIComponent(facets)}`).then((x) => x.json()).catch(() => null);
        setHits(r?.hits ?? []);
    };
    return (
        <div className="flex flex-col gap-3 rounded-xl border p-3">
            <div className="flex gap-1 flex-wrap">
                <Button size="sm" variant={from === 'modrinth' ? 'secondary' : 'ghost'} onClick={() => setFrom('modrinth')}>From Modrinth</Button>
                <Button size="sm" variant={from === 'link' ? 'secondary' : 'ghost'} onClick={() => setFrom('link')}>From a link</Button>
                <select aria-label="Kind" className="h-9 rounded-md border bg-background px-2 text-sm ml-auto" value={kind} onChange={(e) => setKind(e.target.value as any)}>
                    <option value="plugins">Plugin</option><option value="mods">Mod</option>
                </select>
            </div>
            {from === 'modrinth' ? <>
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search(); }}>
                    <Input placeholder="Search Modrinth" value={q} onChange={(e) => setQ(e.target.value)} />
                    <Button type="submit" variant="outline"><SearchIcon className="size-4" /></Button>
                </form>
                <div className="flex flex-col gap-1">
                    {hits.map((h) => (
                        <button key={h.project_id} type="button" onClick={() => setPicked(h)}
                            className={`text-left rounded-lg border px-3 py-2 text-sm ${picked?.project_id === h.project_id ? 'border-primary' : ''}`}>
                            <b>{h.title}</b> <span className="text-muted-foreground">{h.description}</span>
                        </button>
                    ))}
                </div>
            </> : <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <label className="flex flex-col gap-1.5 text-sm"><span>Name</span><Input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                <label className="flex flex-col gap-1.5 text-sm"><span>Link to the .jar</span><Input value={link} placeholder="https://.../plugin.jar" onChange={(e) => setLink(e.target.value)} /></label>
            </div>}
            <label className="flex flex-col gap-1.5 text-sm"><span>Works with (game versions)</span>
                <Input value={versions} placeholder="eg. 1.20.4 – 1.21.4, or 1.21.x. Empty: every version" onChange={(e) => setVersions(e.target.value)} /></label>
            <div className="flex gap-2">
                <Button size="sm" disabled={from === 'modrinth' ? !picked : !link.trim()} onClick={() => onAdd(from === 'modrinth'
                    ? { title: picked!.title, from, ref: picked!.project_id, kind, versions }
                    : { title: title || link.split('/').pop() || 'Plugin', from, ref: link.trim(), kind, versions })}>Add</Button>
                <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
            </div>
        </div>
    );
}

/** A picture as a data: URL (for icons) */
export const readPicture = (file: File) => new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Couldn\'t read the picture.'));
    r.readAsDataURL(file);
});

/** The game's icon on Home and in Add server: a picture the host picks, else its first letters */
function GameIcon({ game, onDone }: { game: Extras['game'], onDone: () => void }) {
    const pick = async (file?: File) => {
        if (!file) return;
        try {
            await api('PUT', `/gmadmin/icon/game/${game.id}`, { data: await readPicture(file) });
            txToast.success('Icon saved.');
            onDone();
        } catch (e) { txToast.error({ title: 'Couldn\'t save it', msg: (e as Error).message }); }
    };
    const clear = async () => { if (await act('PUT', `/gmadmin/icon/game/${game.id}`, { data: null }, 'Icon removed.')) onDone(); };
    return (
        <Section title="Icon">
            <div className="flex gap-3 items-center flex-wrap">
                <GameTile name={game.name} icon={game.icon} size={56} />
                <label className="inline-flex items-center h-10 px-4 rounded-md border text-sm font-medium cursor-pointer hover:bg-secondary/60">
                    Pick a picture<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
                </label>
                {game.icon && <Button variant="outline" onClick={clear}>Remove</Button>}
            </div>
            <p className="text-xs text-muted-foreground m-0">Shown on Home and in Add server. PNG, JPEG, WebP, GIF or SVG, at most 256 KB. Without one: its first letters.</p>
        </Section>
    );
}

/** Library → a game → Ports: any port (most games), these exact ones, or several in a row */
function GamePorts({ game, onDone }: { game: Extras['game'], onDone: () => void }) {
    const [kind, setKind] = useState(game.portRule.kind);
    const [ports, setPorts] = useState(game.portRule.ports.join(', '));
    const [proto, setProto] = useState(game.portRule.proto);
    const [count, setCount] = useState(String(Math.max(2, game.portsNeeded)));
    const changed = kind !== game.portRule.kind || ports !== game.portRule.ports.join(', ') || proto !== game.portRule.proto || (kind === 'row' && Number(count) !== game.portsNeeded);
    const save = async () => {
        const body: any = { fixedPorts: { kind, ports, proto } };
        if (kind === 'row') body.portsNeeded = Number(count);
        if (await act('PATCH', `/hosting/games/${game.id}`, body, 'Saved.')) onDone();
    };
    return (
        <Section title="Ports" extra={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={!changed} onClick={save}>Save</Button>}>
            <div className="flex flex-col gap-2">
                <RadioCard name="gp" checked={kind === 'any'} onChange={() => setKind('any')} title="Any port" hint="Most games: the server is told its port (SERVER_PORT)." />
                <RadioCard name="gp" checked={kind === 'exact'} onChange={() => setKind('exact')} title="These exact ports" hint="The game only works on these. It gets them in a pool that has them, or on the pool's own IP." />
                {kind === 'exact' && (
                    <div className="flex gap-2 flex-wrap items-center pl-[30px]">
                        <input aria-label="Ports" value={ports} placeholder="19132" onChange={(e) => setPorts(e.target.value)} className="h-10 w-[160px] rounded-md border bg-background px-3 text-sm" />
                        <select aria-label="Kind" value={proto} onChange={(e) => setProto(e.target.value)} className="h-10 rounded-md border bg-background px-3 text-sm">
                            <option value="udp">UDP</option><option value="tcp">TCP</option><option value="both">TCP + UDP</option>
                        </select>
                    </div>
                )}
                <RadioCard name="gp" checked={kind === 'row'} onChange={() => setKind('row')} title="Several ports in a row" hint="Like Valheim (2456–2458): it gets the next free run." />
                {kind === 'row' && (
                    <label className="flex gap-2 items-center pl-[30px] text-sm">How many
                        <input aria-label="How many" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} className="h-10 w-[80px] rounded-md border bg-background px-3 text-sm" />
                    </label>
                )}
            </div>
            <p className="text-xs text-muted-foreground m-0">Filled in from the game's egg when it says; change it when it's wrong.</p>
        </Section>
    );
}

/**
 * Host area > Library > a game: where its players, allowlist and bans come from, and its mandatory plugins
 */
export default function HostGamePage({ id }: { id: number }) {
    const swr = useApi<Extras>(`/hosting/games/${id}/extras`);
    const [editing, setEditing] = useState<Kind | null>(null);
    const [adding, setAdding] = useState(false);
    const [editingAddon, setEditingAddon] = useState<string | null>(null);
    const data = swr.data;
    if (!data) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    const saveSources = async (sources: Extras['sources'] | null) => {
        if (await act('PUT', `/hosting/games/${id}/extras`, { sources }, 'Saved.')) { setEditing(null); swr.mutate(); }
    };
    const saveMandatory = async (list: Mandatory[]) => {
        if (await act('PUT', `/hosting/games/${id}/extras`, { mandatory: list }, 'Saved.')) { setAdding(false); swr.mutate(); }
    };
    const isBuiltin = KINDS.every(({ kind }) => data.sources[kind]?.type === 'builtin');

    return <>
        <a href="/host/library" onClick={(e) => { e.preventDefault(); navigate('/host/library'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />Library
        </a>
        <PageHeading title={data.game.name} sub={`${data.game.source ?? data.game.category} · ${data.servers} server${data.servers === 1 ? '' : 's'}`} />
        <GameIcon game={data.game} onDone={() => swr.mutate()} />
        <GamePorts key={JSON.stringify(data.game.portRule) + data.game.portsNeeded} game={data.game} onDone={() => swr.mutate()} />
        <Section title="Players, allowlist, bans and admins" extra={data.custom ? <Button variant="outline" size="sm" onClick={() => saveSources(null)}>Back to gmAdmin's default</Button> : null}>
            {isBuiltin ? <p className="m-0 text-sm text-muted-foreground">Built in (gmAdmin's addon) for all four: kept in each server's gmAdmin database, by Steam ID.</p> : <>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))]">
                    {KINDS.map(({ kind, title }) => (
                        <div key={kind} className="rounded-xl border bg-card/60 p-3.5 flex flex-col gap-2">
                            <div className="flex gap-2 items-center"><b className="flex-1">{title}</b>
                                <span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-blue-950 text-blue-200">{typeLabel(data.sources[kind])}</span></div>
                            <div className="text-sm">{describeSource(data.sources[kind] ?? null, kind)}</div>
                            {editing === kind
                                ? <SourceEditor kind={kind} value={data.sources[kind]} onCancel={() => setEditing(null)} onSave={(s) => saveSources({ ...data.sources, [kind]: s })} />
                                : <div><Button size="sm" variant="outline" onClick={() => setEditing(kind)}>Change</Button></div>}
                        </div>
                    ))}
                </div>
                <label className="flex gap-2.5 items-center text-sm cursor-pointer">
                    <Checkbox checked={data.sources.ownersCanChange !== false} onCheckedChange={(v) => saveSources({ ...data.sources, ownersCanChange: v === true })} />
                    Server owners can pick a different source (another file, an HTTP address, a console command or the query protocol)
                </label>
            </>}
        </Section>
        {data.content === 'workshop' && (
            <Section title="Mandatory addons" extra={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => setAdding(true)}><PlusIcon className="size-4 mr-2" />Add addon</Button>}>
                {data.mandatory.length ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground">{['Addon', 'From', 'Steam\'s type', 'Players', ''].map((h, i) => <th key={i} className="font-medium p-2 border-b">{h}</th>)}</tr></thead>
                            <tbody>
                                {data.mandatory.map((m) => (
                                    <tr key={m.id} className="border-b last:border-b-0" data-mandatory={m.title}>
                                        <td className="p-2.5 font-semibold"><LockIcon className="size-3.5 inline text-amber-300 mr-1.5" />{m.title}</td>
                                        <td className="p-2.5">{m.from === 'workshop' ? `Workshop · ${m.ref}` : `Link · ${m.ref.split('/').pop()}`}</td>
                                        <td className="p-2.5">{m.type ? <span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-secondary">{m.type}</span> : '—'}</td>
                                        <td className="p-2.5">{editingAddon === m.id && m.from === 'workshop'
                                            ? <CheckRow checked={!!m.clientDownload} onChange={(v) => saveMandatory(data.mandatory.map((x) => x.id === m.id ? { ...x, clientDownload: v } : x))} title="Players download it" />
                                            : m.clientDownload ? 'Players download it' : 'Players don\'t download it'}</td>
                                        <td className="p-2.5 text-right whitespace-nowrap">{editingAddon === m.id ? <>
                                            <Button size="sm" variant="outline" className="mr-1.5" onClick={() => saveMandatory(data.mandatory.filter((x) => x.id !== m.id))}>Remove</Button>
                                            <Button size="sm" variant="outline" onClick={() => setEditingAddon(null)}>Done</Button>
                                        </> : <Button size="sm" variant="outline" onClick={() => setEditingAddon(m.id!)}>Edit</Button>}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : !adding && <p className="m-0 text-sm text-muted-foreground">None.</p>}
                {adding && <WorkshopMandatoryForm onCancel={() => setAdding(false)} onAdd={(m) => saveMandatory([...data.mandatory, m])} />}
                <p className="m-0 text-sm text-muted-foreground">Every {data.game.name} server gets these when it starts, and its owner can't remove them.</p>
            </Section>
        )}
        {data.content === 'modrinth' && (
            <Section title="Mandatory plugins" extra={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => setAdding(true)}><PlusIcon className="size-4 mr-2" />Add plugin</Button>}>
                {adding && <MandatoryForm onCancel={() => setAdding(false)} onAdd={(m) => saveMandatory([...data.mandatory, m])} />}
                {data.mandatory.length ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground">{['Plugin', 'From', 'Works with', 'Updates', ''].map((h, i) => <th key={i} className="font-medium p-2 border-b">{h}</th>)}</tr></thead>
                            <tbody>
                                {data.mandatory.map((m) => (
                                    <tr key={m.id} className="border-b last:border-b-0">
                                        <td className="p-2.5 font-semibold whitespace-nowrap"><LockIcon className="size-3.5 inline text-amber-300 mr-1.5" />{m.title}</td>
                                        <td className="p-2.5">{m.from === 'modrinth' ? 'Modrinth' : 'Link'}</td>
                                        <td className="p-2.5">{m.versions || 'Every version'}</td>
                                        <td className="p-2.5">{m.from === 'modrinth' ? 'Updates by itself' : 'You update it'}</td>
                                        <td className="p-2.5 text-right"><Button size="sm" variant="outline" onClick={() => saveMandatory(data.mandatory.filter((x) => x.id !== m.id))}>Remove</Button></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : !adding && <p className="m-0 text-sm text-muted-foreground">None.</p>}
                <p className="m-0 text-sm text-muted-foreground">Every {data.game.name} server gets these when it starts, and its owner can't remove them. A server on a version that isn't listed doesn't get it, and its Plugins page says why.</p>
            </Section>
        )}
    </>;
}
