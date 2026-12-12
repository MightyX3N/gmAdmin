import { useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeading, Section, StackTable } from '@/components/gm/bits';
import { api, useApi } from '@/pages/hosting/api';
import { useAppId } from './appsApi';

type Item = { id: number, at: number, who: string, kind: string, what: string };
const stamp = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** History lines are written by gmAdmin itself (names are escaped there); only <b> and <code> are kept */
const safe = (html: string) => html.replace(/<(?!\/?(b|code)>)[^>]*>/g, '');

/** Everything that happened to an app, and who did it: starts and stops, changes, commands, sign-ins */
export default function AppHistoryPage() {
    const id = useAppId();
    const [q, setQ] = useState('');
    const [kind, setKind] = useState('');
    const [older, setOlder] = useState<Item[]>([]);
    const [more, setMore] = useState<boolean | null>(null);
    const query = new URLSearchParams({ q, kind }).toString();
    const swr = useApi<{ items: Item[], more: boolean }>(`/gmadmin/apps/${id}/history?${query}`, { refreshInterval: 15_000 });
    const items = [...(swr.data?.items ?? []), ...older];
    const loadMore = async () => {
        const last = items[items.length - 1];
        if (!last) return;
        const out = await api<{ items: Item[], more: boolean }>('GET', `/gmadmin/apps/${id}/history?${query}&before=${last.id}`);
        setOlder((o) => [...o, ...out.items]);
        setMore(out.more);
    };
    const reset = () => { setOlder([]); setMore(null); };
    return <>
        <PageHeading title="History" sub="Everything that happened to this app, and who did it." />
        <div className="flex gap-2 flex-wrap">
            <input aria-label="Search" placeholder="Search" value={q} onChange={(e) => { setQ(e.target.value); reset(); }} className="h-10 rounded-md border bg-background px-3 text-sm max-w-[260px] w-full" />
            <select aria-label="Kind" value={kind} onChange={(e) => { setKind(e.target.value); reset(); }} className="h-10 rounded-md border bg-background px-3 text-sm">
                <option value="">Everything</option><option value="power">Starts and stops</option><option value="change">Changes</option><option value="players">Players</option>
            </select>
        </div>
        <Section title="">
            {!swr.data ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" /> : !items.length ? <p className="text-sm text-muted-foreground m-0">Nothing yet.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
                    <tbody>{items.map((it) => (
                        <tr key={it.id}>
                            <td className="whitespace-nowrap">{stamp(it.at)}</td><td>{it.who}</td>
                            <td>{it.kind === 'problem' && <span className="inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full bg-red-950 text-red-300 mr-1.5">Problem</span>}
                                <span dangerouslySetInnerHTML={{ __html: safe(it.what) }} /></td>
                        </tr>
                    ))}</tbody>
                </table></StackTable>
            )}
            {(more ?? swr.data?.more) && <div><Button variant="outline" onClick={loadMore}>Show older</Button></div>}
        </Section>
    </>;
}
