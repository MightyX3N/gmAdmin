import { useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Section, Tag } from '@/components/gm/bits';
import { useApi } from '@/pages/hosting/api';
import { AgentOrError } from './AgentCard';
import type { ReadyApps } from './HostAppsPage';

export type StoreItem = { id: string, name: string, shortDesc: string, verified: boolean, categories: string[], catalog: string, forAccounts?: boolean };
export type StoreResp = { apps: StoreItem[], categories: string[], total: number, loading: boolean, isHost: boolean };

const catText = (c: string[]) => c.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(', ');

/** The apps that can be added (the host: all of them; accounts: the ones the host turned on), as cards */
export default function AppStorePicker() {
    const [search, setSearch] = useState('');
    const [shown, setShown] = useState(60);
    const swr = useApi<StoreResp>(`/gmadmin/store?q=${encodeURIComponent(search.trim())}`, { keepPreviousData: true });
    const apps = swr.data?.apps ?? [];
    //ready-made: app recipes and the host's own apps
    const ready = useApi<ReadyApps>('/gmadmin/ready-apps', { revalidateOnFocus: false });
    const t = search.trim().toLowerCase();
    const fits = (...words: string[]) => !t || words.some((w) => w.toLowerCase().includes(t));
    const cards = [
        ...(ready.data?.recipes ?? []).filter((r) => fits(r.name, r.app, r.description))
            .map((r) => ({ key: `r-${r.id}`, name: r.name, kind: r.app.charAt(0).toUpperCase() + r.app.slice(1), text: r.description, to: `/servers/new/app/${encodeURIComponent(r.app)}?recipe=${encodeURIComponent(r.id)}` })),
        ...(ready.data?.own ?? []).filter((o) => fits(o.name))
            .map((o) => ({ key: `o-${o.id}`, name: o.name, kind: 'Your own app', text: 'Pasted docker-compose.yml', to: `/servers/new/own/${o.id}` })),
    ];
    return <>
        <Input aria-label="Search apps" placeholder="Search apps" className="max-w-[420px]" value={search} onChange={(e) => { setSearch(e.target.value); setShown(60); }} />
        {cards.length > 0 && (
            <Section title="Ready-made">
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))]" data-testid="ready-apps">
                    {cards.map((c) => (
                        <a key={c.key} href={c.to} data-ready={c.name} onClick={(e) => { e.preventDefault(); navigate(c.to); }}
                            className="rounded-xl border bg-card p-4 flex flex-col gap-1.5 min-w-0 hover:border-accent transition-colors">
                            <b className="[overflow-wrap:anywhere]">{c.name}</b>
                            <span className="text-xs text-muted-foreground">{c.kind}</span>
                            <span className="text-sm text-muted-foreground">{c.text}</span>
                        </a>
                    ))}
                </div>
            </Section>
        )}
        <Section title="Apps">
            {swr.error ? (
                <AgentOrError error={swr.error} onInstalled={() => swr.mutate()} />
            ) : !swr.data ? (
                <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
            ) : swr.data.loading && !apps.length ? (
                <div className="text-sm text-muted-foreground flex gap-2 items-center"><Loader2Icon className="size-4 animate-spin" />The app stores are being downloaded. A moment…</div>
            ) : !apps.length ? (
                <div className="text-sm text-muted-foreground">{search ? 'No apps match your search.' : 'The host hasn\'t turned on any apps.'}</div>
            ) : <>
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]">
                    {apps.slice(0, shown).map((a) => (
                        <a key={a.id} href={`/servers/new/app/${a.id}`} data-app={a.id}
                            onClick={(e) => { e.preventDefault(); navigate(`/servers/new/app/${a.id}`); }}
                            className="rounded-xl border bg-card p-4 flex flex-col gap-1.5 min-w-0 hover:border-accent transition-colors" title={a.shortDesc}>
                            <div className="flex gap-2 items-center"><b className="flex-1 min-w-0 [overflow-wrap:anywhere]">{a.name}</b>{a.verified && <Tag tone="green">Verified</Tag>}</div>
                            <span className="text-xs text-muted-foreground">{catText(a.categories) || a.shortDesc}</span>
                        </a>
                    ))}
                </div>
                {apps.length > shown && <div><Button variant="outline" onClick={() => setShown(shown + 60)}>Show more ({apps.length - shown})</Button></div>}
            </>}
        </Section>
    </>;
}
