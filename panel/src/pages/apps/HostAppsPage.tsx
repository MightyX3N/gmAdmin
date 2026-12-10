import type { Slot } from '@/pages/hosting/RecipeFolders';
import { useState } from 'react';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading, Section, Segmented, StackTable, Tag } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { act, useApi } from '@/pages/hosting/api';
import type { StoreResp } from './AppStorePicker';
import JobDialog from './JobDialog';
import { firstAppWay, type Ways } from '@/pages/address/bits';
import { AgentOrError } from './AgentCard';

/** Library: Games | Apps */
export function LibraryTabs({ value }: { value: 'games' | 'apps' }) {
    return <Segmented label="Library" value={value} onChange={(t) => navigate(t === 'apps' ? '/host/apps' : '/host/library')}
        options={[{ id: 'games', label: 'Games' }, { id: 'apps', label: 'Apps' }]} />;
}

export type PortClash = { port: number, proto: string, by: string, free: number };

/** Ports already used on the machine: each gets another number, a free one filled in. Only that number changes in the file. */
export function PortClashes({ clashes, ports, onChange, note = true }: { clashes: PortClash[], ports: Record<string, number>, onChange: (p: Record<string, number>) => void, note?: boolean }) {
    if (!clashes.length) return null;
    const key = (c: PortClash) => `${c.port}/${c.proto}`;
    return <div data-port-clashes className="rounded-md border border-amber-700 bg-amber-950/30 p-3 flex flex-col gap-2 text-sm">
        <b>Ports already used on this machine</b>
        {clashes.map((c) => (
            <div key={key(c)} className="flex gap-2.5 items-center flex-wrap">
                <span className="flex-1 min-w-[220px]">Port <b>{c.port}</b> ({c.proto.toUpperCase()}) is used by <b>{c.by}</b>. This app gets</span>
                <Input aria-label={`New port for ${c.port}`} inputMode="numeric" className="w-[110px]" value={ports[key(c)] ? String(ports[key(c)]) : ''}
                    onChange={(e) => onChange({ ...ports, [key(c)]: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
                <span className="text-xs text-muted-foreground">instead</span>
            </div>
        ))}
        {note && <p className="text-xs text-muted-foreground m-0">Only that number changes in the file ({clashes.map((c) => `${ports[key(c)] || '?'}:${c.port}`).join(', ')}); everything else runs as written. Install can't be clicked while a port is taken.</p>}
    </div>;
}
/** A clash without a new number, or with a number that is itself taken */
export const portsLeftTaken = (clashes: PortClash[], ports: Record<string, number>) =>
    clashes.some((c) => { const n = ports[`${c.port}/${c.proto}`]; return !n || n < 1 || n > 65535 || n === c.port; });

type Check = {
    check: {
        services: string[], ports: { service: string, container: number, published: string, proto: string }[], vars: string[], warnings: string[],
        clashes: PortClash[], hostNet: boolean,
    },
    playitLinked: boolean,
    ways?: Ways,
};

/** Paste a docker-compose.yml: what it runs, its page, the settings it needs, how it is reached; then it runs as written */
function ComposeDialog({ open, onClose }: { open: boolean, onClose: () => void }) {
    const [yml, setYml] = useState('');
    const [check, setCheck] = useState<Check | null>(null);
    const [name, setName] = useState('');
    const [page, setPage] = useState('');
    const [env, setEnv] = useState<Record<string, string>>({});
    const [way, setWay] = useState<'home' | 'playit' | 'forward' | 'domain'>('home');
    const [domain, setDomain] = useState('');
    const [ports, setPorts] = useState<Record<string, number>>({});
    const [keep, setKeep] = useState(true);
    const [busy, setBusy] = useState(false);
    const [job, setJob] = useState<{ job: string, id: string } | null>(null);
    const reset = () => { setYml(''); setCheck(null); setName(''); setPage(''); setEnv({}); setWay('home'); setDomain(''); setPorts({}); setKeep(true); };
    const runCheck = async () => {
        setBusy(true);
        const out = await act<Check>('POST', '/gmadmin/store/check', { compose: yml });
        setBusy(false);
        if (!out) return;
        setCheck(out);
        const web = out.check.ports.find((p) => p.proto === 'tcp');
        setPage(web ? `${web.service}:${web.container}` : 'none');
        setEnv(Object.fromEntries(out.check.vars.map((v) => [v, ''])));
        setName(out.check.services[0]?.split(' ')[0] ?? 'My app');
        setPorts(Object.fromEntries(out.check.clashes.map((c) => [`${c.port}/${c.proto}`, c.free])));
        setWay(firstAppWay(out.ways));
    };
    const install = async () => {
        setBusy(true);
        const [service, port] = page.split(':');
        const out = await act<{ id: string, job: string }>('POST', '/gmadmin/apps', {
            compose: yml, name: name.trim(), env, net: way, domain: domain.trim(),
            page: page === 'none' ? { kind: 'none' } : { kind: 'port', service, port: Number(port) },
            ports, keep,
        });
        setBusy(false);
        if (out?.id) setJob({ job: out.job, id: out.id });
    };
    return <>
        <Dialog open={open && !job} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Paste a docker-compose.yml</DialogTitle>
                    <DialogDescription>It runs exactly as written, from its own folder, the way <code>docker compose up -d</code> runs it. A compose file can reach the whole machine: only paste ones you trust.</DialogDescription>
                </DialogHeader>
                {!check ? (
                    <Textarea aria-label="Compose file" value={yml} onChange={(e) => setYml(e.target.value)} spellCheck={false}
                        placeholder={'services:\n  app:\n    image: …'} className="font-mono text-[12.5px] min-h-[280px]" />
                ) : (
                    <div className="flex flex-col gap-3 text-sm">
                        <div><b>Runs:</b> {check.check.services.join(', ')}</div>
                        {check.check.warnings.map((w) => <div key={w} className="rounded-md border border-amber-800 bg-amber-950/50 p-2 text-amber-200">{w}</div>)}
                        <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="cmp-name" className="font-medium">Name</label>
                            <Input id="cmp-name" value={name} onChange={(e) => setName(e.target.value)} />
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="cmp-page" className="font-medium">Its page</label>
                            <select id="cmp-page" className="h-10 rounded-md border bg-background px-3" value={page} onChange={(e) => setPage(e.target.value)}>
                                {check.check.ports.filter((p) => p.proto === 'tcp').map((p) => (
                                    <option key={`${p.service}:${p.container}`} value={`${p.service}:${p.container}`}>{p.service} · port {p.container}</option>
                                ))}
                                <option value="none">It has no page</option>
                            </select>
                        </div>
                        </div>
                        {check.check.vars.length > 0 && (
                            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                                {check.check.vars.map((v) => (
                                    <div key={v} className="flex flex-col gap-1.5">
                                        <label htmlFor={`cmp-${v}`} className="font-medium font-mono text-[13px]">{v}</label>
                                        <Input id={`cmp-${v}`} value={env[v] ?? ''} onChange={(e) => setEnv({ ...env, [v]: e.target.value })} />
                                    </div>
                                ))}
                            </div>
                        )}
                        <PortClashes clashes={check.check.clashes} ports={ports} onChange={setPorts} />
                        <div className="flex flex-col gap-2">
                            <span className="font-medium">Reached from</span>
                            {(check.ways)?.local !== false && <RadioCard name="cmp-r" checked={way === 'home'} onChange={() => setWay('home')} title="Local network" />}
                            {(check.ways)?.playit !== false && <RadioCard name="cmp-r" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={check.playitLinked ? undefined : 'Connect playit.gg first, under Sharing online.'} />}
                            {(check.ways)?.forward !== false && <RadioCard name="cmp-r" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding" />}
                            {(check.ways)?.https !== false && <RadioCard name="cmp-r" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS" />}
                            {way === 'domain' && <Input aria-label="Web address" placeholder="app.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />}
                        </div>
                        <CheckRow checked={keep} onChange={setKeep} title="Keep it in the Library"
                            hint="Then it can be added again from Add server → Apps, by you, or by accounts if you let them (Library → Apps)." />
                    </div>
                )}
                <DialogFooter>
                    {check && <Button variant="outline" onClick={() => setCheck(null)}>Back</Button>}
                    {!check
                        ? <Button disabled={busy || !yml.trim()} onClick={runCheck}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Check it</Button>
                        : <Button disabled={busy || !name.trim() || (way === 'domain' && !domain.trim()) || portsLeftTaken(check.check.clashes, ports)} onClick={install}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install</Button>}
                </DialogFooter>
            </DialogContent>
        </Dialog>
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Installing ${name}`}
            onClose={() => { const id = job?.id; setJob(null); reset(); onClose(); if (id) navigate(`/app/${id}`); }} />
    </>;
}

export type ReadyApps = {
    recipes: {
        id: string, name: string, description: string, app: string, folders: { key: string, ask: string, make: string[] }[], setup: { kind: 'jellyfin', libraries: string[] } | null,
        /** its folders (readonly/readwrite/temp-folders), what the host set for them, the plans it is for (null: all) */
        slots: Slot[], fixed: Record<string, 'ask' | 'own' | number>, plans: number[] | null,
    }[],
    own: { id: number, name: string, created: number, forAccounts: boolean }[],
};

/** Pasted compose files the host kept: they show in Add server → Apps */
function OwnApps() {
    const swr = useApi<ReadyApps>('/gmadmin/ready-apps');
    const own = swr.data?.own ?? [];
    if (!own.length) return null;
    const set = async (id: number, forAccounts: boolean) => { await act('PUT', `/gmadmin/own-apps/${id}`, { forAccounts }); swr.mutate(); };
    const remove = async (id: number) => { await act('DELETE', `/gmadmin/own-apps/${id}`); swr.mutate(); };
    return <Section title="Your own apps">
        <StackTable>
            <table>
                <thead><tr><th>App</th><th>From</th><th>Accounts</th><th></th></tr></thead>
                <tbody>
                    {own.map((o) => (
                        <tr key={o.id} data-own-app={o.name}>
                            <td data-label="App" className="font-semibold">{o.name}</td>
                            <td data-label="From" className="text-sm">Pasted docker-compose.yml · {new Date(o.created).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</td>
                            <td data-label="Accounts">{o.forAccounts ? <Tag tone="blue">Accounts can add it</Tag> : <Tag>Off</Tag>}</td>
                            <td><div className="flex gap-1.5 flex-wrap">
                                <Button size="sm" variant="outline" onClick={() => set(o.id, !o.forAccounts)}>{o.forAccounts ? 'Turn off' : 'Turn on'}</Button>
                                <Button size="sm" variant="outline" onClick={() => remove(o.id)}>Remove from the Library</Button>
                            </div></td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </StackTable>
        <p className="text-xs text-muted-foreground m-0">Pasted compose files you kept. They show in Add server → Apps next to the stores' apps.</p>
    </Section>;
}

/** Host area → Library → Apps: where apps come from, and which ones accounts can add */
export default function HostAppsPage() {
    const [search, setSearch] = useState('');
    const [shown, setShown] = useState(100);
    const [paste, setPaste] = useState(false);
    const swr = useApi<StoreResp>(`/gmadmin/store?q=${encodeURIComponent(search.trim())}`, { keepPreviousData: true });
    const apps = swr.data?.apps ?? [];
    const toggle = async (id: string, on: boolean) => {
        await act('POST', `/gmadmin/store/${encodeURIComponent(id)}/accounts`, { on });
        swr.mutate();
    };
    return <>
        <PageHeading title="Library" sub="Games and apps servers can be made from." actions={<>
            <Button onClick={() => setPaste(true)}><PlusIcon className="size-4 mr-2" />Paste a docker-compose.yml</Button>
            <Button variant="outline" onClick={() => navigate('/host/import')}>Import from ZeroOS</Button>
        </>} />
        <LibraryTabs value="apps" />
        <Section title="Where apps come from">
            <div className="text-sm">Apps come from the <b>Runtipi</b> and <b>CasaOS</b> app stores, each app once, and update by themselves. Verified: installed on a fresh machine every week and checked that it starts.</div>
        </Section>
        <OwnApps />
        <Section title={`Apps · ${swr.data ? (search ? apps.length : swr.data.total) : '…'}`}>
            <Input aria-label="Search apps" placeholder="Search apps" className="max-w-[360px]" value={search} onChange={(e) => { setSearch(e.target.value); setShown(100); }} />
            {!swr.data ? <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
                : swr.error ? <AgentOrError error={swr.error} onInstalled={() => swr.mutate()} />
                    : <>
                        <StackTable>
                            <table>
                                <thead><tr><th>App</th><th>Tested</th><th>Accounts</th><th></th></tr></thead>
                                <tbody>
                                    {apps.slice(0, shown).map((a) => (
                                        <tr key={a.id} data-app={a.id}>
                                            <td data-label="App" className="font-semibold">{a.name}<div className="text-xs text-muted-foreground font-normal">{a.categories.map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join(', ')}</div></td>
                                            <td data-label="Tested">{a.verified ? <Tag tone="green">Verified</Tag> : <span className="text-xs text-muted-foreground">Not tested yet</span>}</td>
                                            <td data-label="Accounts">{a.forAccounts ? <Tag tone="blue">Accounts can add it</Tag> : <Tag>Off</Tag>}</td>
                                            <td><Button size="sm" variant="outline" onClick={() => toggle(a.id, !a.forAccounts)}>{a.forAccounts ? 'Turn off' : 'Turn on'}</Button></td>
                                        </tr>
                                    ))}
                                    {!apps.length && <tr><td colSpan={4} className="text-sm text-muted-foreground">{swr.data.loading ? 'The app stores are being downloaded…' : 'No apps match.'}</td></tr>}
                                </tbody>
                            </table>
                        </StackTable>
                        {apps.length > shown && <div><Button variant="outline" onClick={() => setShown(shown + 100)}>Show more ({apps.length - shown})</Button></div>}
                    </>}
        </Section>
        <ComposeDialog open={paste} onClose={() => setPaste(false)} />
    </>;
}
