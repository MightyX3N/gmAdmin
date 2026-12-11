import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Section, StackTable } from '@/components/gm/bits';
import { act, formatMb, useApi } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { Input } from '@/components/ui/input';

type Req = { id: number, account: string, memory: number, disk: number, servers: number, days: number, askedAt: number };
type Now = { id: number, account: string, size: { memory: number, disk: number, servers: number }, endsAt: number | null };
type Resp = { waiting: Req[], now: Now[] };
const itemsText = (n: number) => n === 1 ? '1 server or app' : `${n} servers and apps`;
const when = (ts: number) => {
    const d = new Date(ts);
    return d.toDateString() === new Date().toDateString() ? `Today ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** Accounts & hosting: test pools accounts asked for (Accept, Change, Decline), and the ones running now */
export default function TestRequests() {
    const swr = useApi<Resp>('/hosting/test-requests', { refreshInterval: 30_000 });
    const [change, setChange] = useState<{ id: number, memory: number | null, disk: number | null, servers: string, days: string } | null>(null);
    const d = swr.data;
    if (!d || (!d.waiting.length && !d.now.length)) return null;
    const decide = async (id: number, decision: 'accept' | 'decline', ch?: any) => {
        if (await act('POST', `/hosting/test-requests/${id}`, { decision, change: ch }, decision === 'accept' ? 'Test pool given.' : 'Declined.')) { setChange(null); swr.mutate(); }
    };
    const end = async (id: number) => { if (await act('DELETE', `/hosting/pools/${id}`, undefined, 'Ended.')) swr.mutate(); };
    return <>
        {d.waiting.length > 0 && (
            <Section title="Test pool requests">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Account</th><th>Asks for</th><th>For</th><th>Asked</th><th></th></tr></thead>
                        <tbody>
                            {d.waiting.map((r) => (
                                <tr key={r.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-request={r.account}>
                                    <td data-label="Account" className="font-semibold">{r.account}</td>
                                    <td data-label="Asks for">{formatMb(r.memory)} RAM · {formatMb(r.disk)} · {itemsText(r.servers)}</td>
                                    <td data-label="For">{r.days} day{r.days === 1 ? '' : 's'}</td>
                                    <td data-label="Asked" className="text-muted-foreground">{when(r.askedAt)}</td>
                                    <td><div className="flex gap-1.5 flex-wrap justify-end">
                                        <Button size="sm" className="h-9 bg-blue-600 hover:bg-blue-500 text-white" onClick={() => decide(r.id, 'accept')}>Accept</Button>
                                        <Button size="sm" variant="outline" className="h-9" onClick={() => setChange({ id: r.id, memory: r.memory, disk: r.disk, servers: String(r.servers), days: String(r.days) })}>Change</Button>
                                        <Button size="sm" variant="outline" className="h-9" onClick={() => decide(r.id, 'decline')}>Decline</Button>
                                    </div></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
                {change && (
                    <div className="rounded-xl border bg-card p-4 flex flex-col gap-3">
                        <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))]">
                            <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="tc1" className="text-sm font-medium">RAM</label><SizeInput id="tc1" value={change.memory} onChange={(v) => setChange({ ...change, memory: v })} /></div>
                            <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="tc2" className="text-sm font-medium">Storage</label><SizeInput id="tc2" value={change.disk} onChange={(v) => setChange({ ...change, disk: v })} /></div>
                            <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="tc3" className="text-sm font-medium">Servers and apps</label><Input id="tc3" inputMode="numeric" value={change.servers} onChange={(e) => setChange({ ...change, servers: e.target.value.replace(/\D/g, '') })} /></div>
                            <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="tc4" className="text-sm font-medium">Days</label><Input id="tc4" inputMode="numeric" value={change.days} onChange={(e) => setChange({ ...change, days: e.target.value.replace(/\D/g, '') })} /></div>
                        </div>
                        <div className="flex gap-2 flex-wrap">
                            <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={() => decide(change.id, 'accept', { memory: change.memory, disk: change.disk, servers: Number(change.servers), days: Number(change.days) })}>Give this</Button>
                            <Button variant="outline" onClick={() => setChange(null)}>Cancel</Button>
                        </div>
                    </div>
                )}
                <p className="text-xs text-muted-foreground m-0">Change: give a different size or time. The account sees it right away.</p>
            </Section>
        )}
        {d.now.length > 0 && (
            <Section title="Test pools now">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Account</th><th>Test pool</th><th>Ends</th><th></th></tr></thead>
                        <tbody>
                            {d.now.map((p) => (
                                <tr key={p.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4">
                                    <td data-label="Account" className="font-semibold">{p.account}</td>
                                    <td data-label="Test pool">{formatMb(p.size.memory)} RAM · {formatMb(p.size.disk)} · {itemsText(p.size.servers)}</td>
                                    <td data-label="Ends">{p.endsAt ? `Ends ${new Date(p.endsAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : '—'}</td>
                                    <td><div className="flex justify-end"><Button size="sm" variant="outline" className="h-9" onClick={() => end(p.id)}>End now</Button></div></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
            </Section>
        )}
    </>;
}
