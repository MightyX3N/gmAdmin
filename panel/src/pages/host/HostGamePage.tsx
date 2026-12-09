import { useEffect, useState } from 'react';
import { ChevronLeftIcon, Loader2Icon, LockIcon, PlusIcon, SearchIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { PageHeading, Section } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { describeSource, type Kind } from '@/pages/server/SourcePages';

type Source = any;
type Mandatory = { id?: string, title: string, from: 'modrinth' | 'link', ref: string, kind: 'plugins' | 'mods', versions: string };
type Extras = {
    game: { id: number, name: string, category: string, source?: string | null };
    servers: number;
    sources: { players?: Source, allowlist?: Source, bans?: Source, ownersCanChange?: boolean };
    custom: boolean;
    mandatory: Mandatory[];
};

const KINDS: { kind: Kind, title: string }[] = [{ kind: 'players', title: 'Players' }, { kind: 'allowlist', title: 'Allowlist' }, { kind: 'bans', title: 'Bans' }];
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
                {(f.format ?? 'lines') === 'objects' && <>{fld('idField', 'ID field', 'id')}{fld('nameField', 'Name field', 'name')}{kind === 'bans' && fld('reasonField', 'Reason field', 'reason')}</>}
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

/**
 * Host area > Library > a game: where its players, allowlist and bans come from, and its mandatory plugins
 */
export default function HostGamePage({ id }: { id: number }) {
    const swr = useApi<Extras>(`/hosting/games/${id}/extras`);
    const [editing, setEditing] = useState<Kind | null>(null);
    const [adding, setAdding] = useState(false);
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
        <Section title="Players, allowlist and bans" extra={data.custom ? <Button variant="outline" size="sm" onClick={() => saveSources(null)}>Back to gmAdmin's default</Button> : null}>
            {isBuiltin ? <p className="m-0 text-sm">gmAdmin's own: this game runs with gmAdmin's addon.</p> : <>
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
    </>;
}
