import { useState } from 'react';
import { Loader2Icon, PlugIcon, PlusIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { PageHeading, Section } from '@/components/gm/bits';
import { useAdminPerms, useAuth } from '@/hooks/auth';
import { act, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useOpenConfirmDialog, useOpenPromptDialog } from '@/hooks/dialogs';

export type Kind = 'players' | 'allowlist' | 'bans' | 'admins';
export type ListKind = 'allowlist' | 'bans' | 'admins';
type Source = { type: string, path?: string, format?: string, command?: string, pattern?: string, url?: string, protocol?: string, reloadCommand?: string, addCommand?: string, removeCommand?: string, idField?: string, nameField?: string, reasonField?: string, levelField?: string, separator?: string };
type Level = { value: string, label: string };
type Can = { list: boolean, add: boolean, remove: boolean, toggle: boolean, reason: boolean, levels?: Level[] | null };
export type SourcesResp = { builtin: boolean, canChange: boolean, sources: Record<Kind, { source: Source | null, can: Can, own: boolean }> };
type Entry = { id: string, name: string, reason?: string, level?: string, by?: string, at?: number, ends?: number | false, waiting?: boolean };
type ListResp = { source: Source | null, entries: Entry[], enabled?: boolean | null, note?: string, can: Can, running: boolean, error?: string };

export const useSources = () => useApi<SourcesResp>('/gmadmin/player-sources');

/** In words: where a list comes from */
export const describeSource = (s: Source | null, kind: Kind) => {
    if (!s) return <>Nothing is set for this game yet.</>;
    if (s.type === 'builtin') return kind === 'players' ? <>gmAdmin's own (built into the game's gmAdmin addon).</>
        : kind === 'admins' ? <>Kept in <b>this server's gmAdmin database</b>, by Steam ID. They get gmAdmin's in-game menu, with what their level allows.</>
            : <>Kept in <b>this server's gmAdmin database</b>, by Steam ID. The game's gmAdmin addon checks it when someone joins{kind === 'bans' ? ' and kicks banned players' : ''}.</>;
    if (s.type === 'file') return <>Kept in <b><code>{s.path}</code></b> on the server{s.reloadCommand ? <>. Changes are sent with <code>{s.reloadCommand}</code></> : null}{kind !== 'allowlist' && s.addCommand ? <>; while running, <code>{s.addCommand.split(' ')[0]}</code> and <code>{s.removeCommand?.split(' ')[0]}</code> are sent</> : null}.</>;
    if (s.type === 'command') return <>{kind === 'players' ? 'Players' : 'The list'} come{kind === 'players' ? '' : 's'} from <b>the console command <code>{s.command}</code></b>, read with a pattern.</>;
    if (s.type === 'http') return <>Read from <b><code>{s.url}</code></b>.</>;
    if (s.type === 'query') return <>From the game's query protocol (<code>{s.protocol}</code>): names and counts only.</>;
    return null;
};

function SourceLine({ kind, sources }: { kind: Kind, sources?: SourcesResp }) {
    const entry = sources?.sources[kind];
    return (
        <div className="rounded-xl border bg-card/60 px-3.5 py-3 flex gap-2.5 items-center flex-wrap">
            <PlugIcon className="size-[17px] text-blue-300 shrink-0" />
            <div className="text-sm flex-1 min-w-[220px]">
                {describeSource(entry?.source ?? null, kind)} {entry?.own ? 'Picked for this server.' : 'Set by the host.'}
            </div>
            {sources?.canChange && <Button variant="outline" onClick={() => navigate('/server/players/source')}>Change source</Button>}
        </div>
    );
}

function Table({ head, children }: { head: string[], children: React.ReactNode }) {
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-sm">
                <thead><tr className="text-left text-muted-foreground">{head.map((h, i) => <th key={i} className="font-medium p-2 border-b whitespace-nowrap">{h}</th>)}</tr></thead>
                <tbody>{children}</tbody>
            </table>
        </div>
    );
}

/** Players of a game gmAdmin reads through a source (Minecraft's `list`, a file, an address...) */
export function SourcePlayersPage({ sources }: { sources: SourcesResp }) {
    const swr = useApi<ListResp>('/gmadmin/list/players', { refreshInterval: 15_000 });
    const { hasPerm } = useAdminPerms();
    const openPrompt = useOpenPromptDialog();
    const canBan = sources.sources.bans.can.add && hasPerm('players.ban');
    const ban = (name: string) => openPrompt({
        title: `Ban ${name}`, message: 'The reason (shown to them).', placeholder: 'reason', submitLabel: 'Ban',
        onSubmit: async (reason) => {
            const out = await act<{ answer?: string | null }>('POST', '/gmadmin/list/bans/add', { name, reason });
            if (out) txToast.success(out.answer ? `The game: ${out.answer}` : `${name} is banned.`);
            swr.mutate();
        },
    });
    const entries = swr.data?.entries ?? [];
    return <>
        <PageHeading title="Players" sub="Who is on this server right now." />
        <SourceLine kind="players" sources={sources} />
        <Section title={`Online now · ${entries.length}`}>
            {!swr.data ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
                : swr.data.error ? <p className="m-0 text-sm text-destructive-inline">{swr.data.error}</p>
                    : entries.length ? (
                        <Table head={['Name', '']}>
                            {entries.map((p) => (
                                <tr key={p.id} className="border-b last:border-b-0">
                                    <td className="p-2.5 font-semibold">{p.name}</td>
                                    <td className="p-2.5 text-right">{canBan && <Button size="sm" variant="outline" className="text-destructive-inline" onClick={() => ban(p.name)}>Ban</Button>}</td>
                                </tr>
                            ))}
                        </Table>
                    ) : <p className="m-0 text-sm text-muted-foreground">{swr.data.note ?? 'Nobody is online.'}</p>}
        </Section>
    </>;
}

/** "5 h ago", "2 days ago" (times are in seconds) */
const ago = (ts?: number) => {
    if (!ts) return '';
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} days ago`;
};
const endsText = (ends?: number | false) => {
    if (ends === undefined) return '';
    if (ends === false) return 'Never';
    const s = ends - Date.now() / 1000;
    return s < 86400 ? `in ${Math.max(1, Math.round(s / 3600))} h` : `in ${Math.round(s / 86400)} days`;
};

const TITLES: Record<ListKind, { title: string, sub: string, empty: string, added: (who: string) => string }> = {
    allowlist: { title: 'Allowlist', sub: 'Only these players can join.', empty: 'Nobody is on the allowlist.', added: (w) => `${w} was added.` },
    bans: { title: 'Bans', sub: 'Players who can\'t join.', empty: 'Nobody is banned.', added: (w) => `${w} is banned.` },
    admins: { title: 'Admins', sub: 'Players who are admin inside the game.', empty: 'Nobody is an admin in the game yet.', added: (w) => `${w} is an admin in the game.` },
};

/** An allowlist, ban list or the in-game admins, kept in a file (or by commands), or gmAdmin's own */
export function SourceListPage({ kind, sources }: { kind: ListKind, sources: SourcesResp }) {
    const swr = useApi<ListResp>(`/gmadmin/list/${kind}`);
    const { hasPerm } = useAdminPerms();
    const { authData } = useAuth();
    const authName = (authData as any)?.name ?? '';
    const openConfirm = useOpenConfirmDialog();
    const openPrompt = useOpenPromptDialog();
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const can = swr.data?.can;
    const levels = can?.levels ?? null;
    const [level, setLevel] = useState('');
    const allowed = hasPerm(kind === 'bans' ? 'players.ban' : kind === 'admins' ? 'settings.write' : 'players.whitelist');
    const t = TITLES[kind];
    const entries = swr.data?.entries ?? [];

    const builtin = swr.data?.source?.type === 'builtin';
    const add = async (who: string, reason?: string, duration?: string) => {
        setBusy(true);
        const out = await act<{ answer?: string | null }>('POST', `/gmadmin/list/${kind}/add`, { name: who, reason, duration, level: levels ? (level || levels[0].value) : undefined });
        if (out) {
            setName('');
            //while the game runs it does the change itself: its answer is shown
            txToast.success(out.answer ? `The game: ${out.answer}` : t.added(who));
        }
        setBusy(false);
        swr.mutate();
    };
    const remove = (e: { id: string, name: string }) => openConfirm({
        title: kind === 'bans' ? `Unban ${e.name}?` : `Remove ${e.name}?`,
        message: kind === 'bans' ? 'They can join again.' : kind === 'admins' ? 'They are no longer an admin in the game.' : 'They can\'t join while the allowlist is on.',
        onConfirm: async () => {
            const out = await act<{ answer?: string | null }>('POST', `/gmadmin/list/${kind}/remove`, e);
            if (out) txToast.success(out.answer ? `The game: ${out.answer}` : 'Done.');
            swr.mutate();
        },
    });
    const toggle = async (on: boolean) => { await act('POST', '/gmadmin/list/allowlist/toggle', { on }, on ? 'The allowlist is on.' : 'The allowlist is off.'); swr.mutate(); };
    const banPrompt = () => openPrompt({
        title: 'Ban a player', message: builtin ? 'Their Steam ID, or the name of someone who played here.' : 'Their name or ID.', placeholder: builtin ? '76561198000000000' : 'name', submitLabel: 'Next',
        onSubmit: (who) => openPrompt({
            title: `Ban ${who}`, message: 'The reason.', placeholder: 'reason', submitLabel: builtin ? 'Next' : 'Ban',
            onSubmit: (reason) => builtin ? openPrompt({
                title: `Ban ${who}`, message: 'For how long? Like "2 days" or "1 week". Empty: forever.', placeholder: 'forever', submitLabel: 'Ban', required: false,
                onSubmit: (duration) => add(who, reason, duration.trim() || 'permanent'),
            }) : add(who, reason),
        }),
    });

    return <>
        <PageHeading
            title={t.title}
            sub={t.sub}
            actions={kind === 'allowlist' && can?.toggle && swr.data?.enabled !== undefined && swr.data.enabled !== null ? (
                <label className="flex gap-2 items-center text-sm"><Switch checked={!!swr.data.enabled} disabled={!allowed} onCheckedChange={toggle} aria-label="Allowlist on" />Allowlist on</label>
            ) : kind === 'bans' && can?.add && allowed ? <Button onClick={banPrompt}><PlusIcon className="size-4 mr-2" />Ban a player</Button> : null}
        />
        <SourceLine kind={kind} sources={sources} />
        <Section title={`${kind === 'bans' ? 'Banned' : kind === 'admins' ? 'Admins' : 'Players'} · ${entries.length}`}>
            {kind !== 'bans' && can?.add && allowed && (
                <form className="flex gap-2 flex-wrap" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add(name.trim()); }}>
                    <Input aria-label={builtin ? 'Steam ID or player name' : 'Name or ID'} placeholder={builtin ? 'Steam ID, or the name of someone who played here' : 'Name or ID'} value={name} onChange={(e) => setName(e.target.value)} className="flex-1 min-w-[200px]" />
                    {levels && <select aria-label="Level" className="h-10 rounded-md border bg-background px-3 text-sm" value={level || levels[0].value} onChange={(e) => setLevel(e.target.value)}>
                        {levels.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                    </select>}
                    <Button type="submit" disabled={busy || !name.trim()}>Add</Button>
                </form>
            )}
            {kind === 'admins' && levels && !builtin && swr.data?.running && <p className="m-0 text-xs text-muted-foreground">While the server runs, the game gives a new admin its default level; the level picked here is written when it's stopped.</p>}
            {!swr.data ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
                : swr.data.error ? <p className="m-0 text-sm text-destructive-inline">{swr.data.error}</p>
                    : entries.length ? (
                        <Table head={kind === 'bans' ? (builtin ? ['Name', 'Reason', 'By', 'Ends', ''] : ['Name', 'Reason', '']) : kind === 'admins' ? ['Name', 'ID', 'Level', 'By', ''] : ['Name', 'ID', '', '']}>
                            {entries.map((e) => (
                                <tr key={e.id} className="border-b last:border-b-0">
                                    <td className="p-2.5 font-semibold">{e.name}</td>
                                    {kind === 'admins' ? <>
                                        <td className="p-2.5 font-mono text-xs">{e.id.replace(/^steam:/, '')}</td>
                                        <td className="p-2.5"><span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-secondary">{levels?.find((l) => l.value === e.level)?.label.split(':')[0] ?? e.level ?? ''}</span></td>
                                        <td className="p-2.5 text-muted-foreground">{e.by ? `Added by ${e.by === authName ? 'you' : e.by}` : 'Was in the file'}</td>
                                    </> : kind === 'bans' ? <>
                                        <td className="p-2.5">{e.reason ?? ''}</td>
                                        {builtin && <td className="p-2.5 text-muted-foreground">{[e.by === authName ? 'you' : e.by, ago(e.at)].filter(Boolean).join(' · ')}</td>}
                                        {builtin && <td className="p-2.5">{endsText(e.ends)}</td>}
                                    </> : <>
                                        <td className="p-2.5 font-mono text-xs">{e.waiting ? '' : e.id.replace(/^steam:/, '')}</td>
                                        <td className="p-2.5 text-muted-foreground">{e.waiting ? `Asked to join ${ago(e.at)}` : e.by ? `Added by ${e.by === authName ? 'you' : e.by}` : ''}</td>
                                    </>}
                                    <td className="p-2.5 text-right whitespace-nowrap">
                                        {e.waiting && allowed && <Button size="sm" className="mr-2" onClick={() => add(e.id)}>Let in</Button>}
                                        {can?.remove && allowed && <Button size="sm" variant="outline" onClick={() => remove(e)}>{kind === 'bans' ? 'Unban' : e.waiting ? 'Deny' : 'Remove'}</Button>}
                                    </td>
                                </tr>
                            ))}
                        </Table>
                    ) : <p className="m-0 text-sm text-muted-foreground">{t.empty}</p>}
        </Section>
        {kind === 'admins' && <p className="m-0 text-xs text-muted-foreground">Who can manage this server in gmAdmin: your account → Shared with others.</p>}
    </>;
}

const OPTIONS: { type: string, title: string, text: string }[] = [
    { type: 'game', title: 'The game\'s default', text: 'What the host set for this game.' },
    { type: 'file', title: 'A file on the server', text: 'Path and format: one ID per line, a JSON list, or a JSON list of objects.' },
    { type: 'http', title: 'An HTTP address', text: 'Answers JSON: for a server plugin that reports its players.' },
    { type: 'command', title: 'A console command', text: 'Sent to the server; its answer is read with a pattern.' },
    { type: 'query', title: 'The game\'s query protocol', text: 'Names and counts only: shows players, can\'t ban.' },
];

/** Where this server's players, allowlist and bans come from (when the host lets owners pick) */
export function SourcePickPage() {
    const swr = useSources();
    const [kind, setKind] = useState<Kind>('players');
    const [type, setType] = useState('game');
    const [f, setF] = useState<Record<string, string>>({});
    const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
    if (!swr.data) return <Loader2Icon className="size-6 animate-spin text-muted-foreground" />;
    if (!swr.data.canChange) return <><PageHeading title="Where players come from" /><Section title="Source"><p className="m-0 text-sm">The host set this for the game.</p></Section></>;
    const save = async () => {
        const source = type === 'game' ? undefined : { type, ...f };
        if (await act('POST', '/gmadmin/player-sources', { kind, source }, 'Saved.')) swr.mutate();
    };
    const fld = (k: string, label: string, ph = '') => (
        <label className="flex flex-col gap-1.5 text-sm min-w-0"><span>{label}</span><Input value={f[k] ?? ''} placeholder={ph} onChange={set(k)} /></label>
    );
    return <>
        <PageHeading title="Where players come from" sub="For Players, Allowlist, Bans and Admins on this server. The host picks the default for each game." />
        <Section title="Source">
            <div className="flex gap-1 flex-wrap rounded-lg border p-1 w-fit" role="tablist" aria-label="List">
                {(['players', 'allowlist', 'bans', 'admins'] as Kind[]).map((k) => (
                    <Button key={k} variant={k === kind ? 'secondary' : 'ghost'} size="sm" onClick={() => setKind(k)}>{k === 'players' ? 'Players' : k === 'allowlist' ? 'Allowlist' : k === 'bans' ? 'Bans' : 'Admins'}</Button>
                ))}
            </div>
            <p className="m-0 text-sm text-muted-foreground">Now: {describeSource(swr.data.sources[kind].source, kind)}</p>
            <div className="flex flex-col gap-2">
                {OPTIONS.filter((o) => kind === 'players' || !['command', 'query'].includes(o.type)).map((o) => (
                    <label key={o.type} className={`flex gap-3 items-start p-3 rounded-xl border cursor-pointer ${type === o.type ? 'border-primary' : ''}`}>
                        <input type="radio" name="src" className="mt-1 size-[18px]" checked={type === o.type} onChange={() => setType(o.type)} />
                        <span><b>{o.title}</b><br /><span className="text-sm text-muted-foreground">{o.text}</span></span>
                    </label>
                ))}
            </div>
            {type === 'file' && <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                {fld('path', 'Path in the server\'s folder', 'eg. allowlist.txt')}
                <label className="flex flex-col gap-1.5 text-sm"><span>Format</span>
                    <select className="h-10 rounded-md border bg-background px-3" value={f.format ?? ''} onChange={(e) => setF({ ...f, format: e.target.value })}>
                        <option value="">Pick one</option><option value="lines">One ID per line</option><option value="json">A JSON list</option><option value="objects">A JSON list of objects</option>
                    </select></label>
                {f.format === 'objects' && <>{fld('idField', 'ID field', 'id')}{fld('nameField', 'Name field', 'name')}{kind === 'bans' && fld('reasonField', 'Reason field', 'reason')}{kind === 'admins' && fld('levelField', 'Level field (optional)', 'level')}</>}
                {fld('reloadCommand', 'Command after a change (optional)')}
            </div>}
            {type === 'http' && fld('url', 'Address', 'https://...')}
            {type === 'command' && <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">{fld('command', 'Command', 'list')}{fld('pattern', 'Pattern (the names in group 1)')}{fld('separator', 'Names separated by', ',')}</div>}
            {type === 'query' && fld('protocol', 'Protocol (GameDig name)', 'eg. valheim')}
            <div className="flex gap-2"><Button onClick={save}>Save</Button><Button variant="outline" onClick={() => navigate('/server/players')}>Cancel</Button></div>
        </Section>
    </>;
}
