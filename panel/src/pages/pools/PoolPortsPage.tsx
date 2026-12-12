import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { BackLink, Note, PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import type { Pool, PoolPort } from './poolsApi';

type Resp = { pool: Pool, ports: PoolPort[], items: { kind: 'server' | 'app', id: number, name: string }[] };
const key = (k: 'server' | 'app', id: number) => `${k}:${id}`;

/**
 * A pool's ports: the IPs and ports it has, and which server or app uses each. Giving a port to another one
 * restarts both; a port is never moved by itself.
 */
export default function PoolPortsPage() {
    const { id } = useParams<{ id: string }>();
    const swr = useApi<Resp>(`/gmadmin/pools/${id}/ports`);
    const acct = useApi<{ shop?: boolean }>('/gmadmin/account');
    const [who, setWho] = useState<Record<number, string>>({});
    const [notes, setNotes] = useState<Record<number, string>>({});
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!swr.data) return;
        setWho(Object.fromEntries(swr.data.ports.map((p) => [p.id, p.usedBy ? key(p.usedBy.kind, p.usedBy.id) : ''])));
        setNotes(Object.fromEntries(swr.data.ports.map((p) => [p.id, p.notes ?? ''])));
    }, [swr.data]);
    if (!swr.data) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const { pool, ports, items } = swr.data;
    const shown = ports.filter((p) => !p.private);
    const used = shown.filter((p) => p.usedBy).length;
    const changed = shown.filter((p) => (who[p.id] ?? '') !== (p.usedBy ? key(p.usedBy.kind, p.usedBy.id) : '') || (notes[p.id] ?? '') !== (p.notes ?? ''));
    const save = async () => {
        setBusy(true);
        try {
            for (const p of changed) {
                const w = who[p.id] ?? '';
                const before = p.usedBy ? key(p.usedBy.kind, p.usedBy.id) : '';
                const body: any = {};
                if ((notes[p.id] ?? '') !== (p.notes ?? '')) body.notes = notes[p.id] ?? '';
                if (w !== before) body.to = w ? { kind: w.split(':')[0], id: Number(w.split(':')[1]) } : null;
                await api('PUT', `/gmadmin/pools/${pool.id}/ports/${p.id}`, body);
            }
            txToast.success('Saved.');
            swr.mutate();
        } catch (error) {
            txToast.error({ title: 'Couldn\'t save', msg: (error as Error).message });
            swr.mutate();
        } finally {
            setBusy(false);
        }
    };
    return <div className="flex flex-col gap-4">
        <BackLink href="/account/pools">Your pools</BackLink>
        <PageHeading title={`${pool.label} · Ports`} sub="The IPs and ports this pool has. Every server and app in it picks from these."
            actions={<Button disabled={busy || !changed.length} onClick={save}>{busy ? 'Saving…' : 'Save'}</Button>} />
        <Section title={`${shown.length} port${shown.length === 1 ? '' : 's'}${pool.ownIp ? ' and its own IP' : ''} · ${used} used`}>
            {!shown.length ? <p className="text-sm text-muted-foreground m-0">This pool has no ports yet.</p> : (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>IP:port</th><th>Used by</th><th /><th>Notes</th></tr></thead>
                        <tbody>
                            {shown.map((p) => (
                                <tr key={p.id} data-port={p.port}>
                                    <td><code>{p.ip === '0.0.0.0' ? (pool.node?.ip ?? p.ip) : p.ip}:{p.port}</code>{p.ownIp && <> <Tag tone="green">Own IP</Tag></>}</td>
                                    <td>
                                        <select aria-label="Used by" value={who[p.id] ?? ''} onChange={(e) => setWho({ ...who, [p.id]: e.target.value })} className="h-9 rounded-md border bg-background px-2 text-sm max-w-[220px]">
                                            <option value="">Free</option>
                                            {items.map((it) => <option key={key(it.kind, it.id)} value={key(it.kind, it.id)}>{it.name}</option>)}
                                        </select>
                                    </td>
                                    <td>{p.usedBy ? (p.primary ? <Tag tone="blue">Primary</Tag> : <span className="text-xs text-muted-foreground">Extra</span>) : null}</td>
                                    <td><input aria-label="Notes" value={notes[p.id] ?? ''} maxLength={60} onChange={(e) => setNotes({ ...notes, [p.id]: e.target.value })} className="h-9 w-[140px] rounded-md border bg-background px-2 text-sm" /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
            )}
            {acct.data?.shop && pool.sub && (
                <div className="flex gap-2 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[200px]">Need more ports or an own IP?</span>
                    <Button variant="outline" asChild><Link href={`/account/plans/${pool.sub.id}/change`}>Change plan</Link></Button>
                </div>
            )}
            <Note>Giving a port to another server restarts both. A port is never moved by itself.{pool.ownIp ? ' On its own IP a game uses its normal port.' : ''}</Note>
        </Section>
    </div>;
}
