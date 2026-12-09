import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { useAuth } from '@/hooks/auth';
import { api, useApi } from '@/pages/hosting/api';

type Row = { id: number, ts: number, by: string, kind: string, text: string, assistant: boolean };
type Resp = { rows: Row[], more: boolean };

const TONES: Record<string, 'plain' | 'blue' | 'green' | 'amber'> = {
    Ban: 'amber', Kick: 'amber', Warn: 'amber', Unban: 'green', Allowlist: 'blue', Server: 'green',
};

/** "Today 15:48", "Yesterday 21:14", "3 Dec 09:02" (and the year when it isn't this year) */
export const whenText = (ts: number) => {
    const d = new Date(ts);
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    const day = new Date(); day.setHours(0, 0, 0, 0);
    if (ts >= day.getTime()) return `Today ${time}`;
    if (ts >= day.getTime() - 86_400_000) return `Yesterday ${time}`;
    const sameYear = d.getFullYear() === day.getFullYear();
    return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })} ${time}`;
};

/**
 * A server's History: everything admins did on it, newest first
 */
export default function ServerHistoryPage() {
    const swr = useApi<Resp>('/gmadmin/history', { refreshInterval: 15_000 });
    const { authData } = useAuth();
    const me = (authData as any)?.name ?? '';
    const [older, setOlder] = useState<Row[]>([]);
    const [more, setMore] = useState<boolean | null>(null);
    const [loading, setLoading] = useState(false);
    useEffect(() => { if (swr.data && more === null) setMore(swr.data.more); }, [swr.data]);

    const fresh = swr.data?.rows ?? [];
    const seen = new Set(fresh.map((r) => r.id));
    const rows = [...fresh, ...older.filter((r) => !seen.has(r.id))];
    const showOlder = async () => {
        const last = rows.at(-1);
        if (!last) return;
        setLoading(true);
        try {
            const out = await api<Resp>('GET', `/gmadmin/history?before=${last.id}`);
            setOlder((o) => [...o, ...out.rows]);
            setMore(out.more);
        } finally {
            setLoading(false);
        }
    };

    return <>
        <PageHeading title="History" sub="Everything admins did on this server." />
        <Section title="Actions">
            {!swr.data ? <div className="flex justify-center py-8"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
                : !rows.length ? <p className="m-0 text-sm text-muted-foreground">Nothing yet. Bans, the allowlist, kicks, starts and stops, commands and changes show here.</p>
                    : <StackTable>
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground">{['When', 'What', 'Who / details', 'By'].map((h) => <th key={h} className="font-medium p-2 border-b whitespace-nowrap">{h}</th>)}</tr></thead>
                            <tbody>
                                {rows.map((r) => (
                                    <tr key={r.id} className="border-b last:border-0 align-top" data-history={r.kind}>
                                        <td className="p-2 text-muted-foreground whitespace-nowrap">{whenText(r.ts)}</td>
                                        <td className="p-2"><Tag tone={TONES[r.kind] ?? 'plain'}>{r.kind}</Tag></td>
                                        <td className="p-2 [overflow-wrap:anywhere]">{r.text}</td>
                                        <td className="p-2 whitespace-nowrap">{r.by === me ? 'you' : r.by}{r.assistant ? ' · with the assistant' : ''}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </StackTable>}
            {!!rows.length && more && <div><Button variant="outline" onClick={showOlder} disabled={loading}>{loading && <Loader2Icon className="size-4 mr-2 animate-spin" />}Show older</Button></div>}
            {!!rows.length && <p className="m-0 text-xs text-muted-foreground">What was done with the assistant says so under By.</p>}
        </Section>
    </>;
}
