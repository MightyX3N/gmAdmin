import { useEffect, useState } from 'react';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, act, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { BackLink, Note, PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { cn } from '@/lib/utils';

type Ip = { ip: string, from: string, alias: string, whole: boolean, allocations: number, used: number, pool: { id: number, label: string, user: string } | null };
type Alloc = {
    id: number, ip: string, port: number, serverId: number | null, serverName: string | null, appId: number | null, appName: string | null,
    poolId: number | null, poolLabel: string | null, poolUser: string | null, notes: string | null, takenBy: string | null,
};
type Resp = { id: number, name: string, location?: string | null, ips: Ip[], allocations: Alloc[] };
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';
const PAGE = 100;

/**
 * Host area → Nodes → a node → Allocations: the node's IPs (alias, can be given whole), adding IP:ports (ports the
 * machine already uses are left out and named), and every allocation with its pool and what uses it
 */
export default function HostNodeAllocationsPage({ id }: { id: number }) {
    const swr = useApi<Resp>(`/hosting/nodes/${id}`);
    const d = swr.data;
    const [aliases, setAliases] = useState<Record<string, string>>({});
    const [whole, setWhole] = useState<Record<string, boolean>>({});
    const [ip, setIp] = useState('');
    const [ports, setPorts] = useState('');
    const [alias, setAlias] = useState('');
    const [q, setQ] = useState('');
    const [show, setShow] = useState('all');
    const [limit, setLimit] = useState(PAGE);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!d) return;
        setAliases(Object.fromEntries(d.ips.map((x) => [x.ip, x.alias])));
        setWhole(Object.fromEntries(d.ips.map((x) => [x.ip, x.whole])));
        setIp((v) => v || d.ips[0]?.ip || '0.0.0.0');
    }, [d]);
    if (!d) return swr.error ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div> : <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const changed = d.ips.filter((x) => (aliases[x.ip] ?? '') !== x.alias || !!whole[x.ip] !== x.whole);
    const save = async () => {
        setBusy(true);
        try {
            for (const x of changed) await api('PUT', `/hosting/nodes/${id}/ips`, { ip: x.ip, alias: aliases[x.ip] ?? '', whole: !!whole[x.ip] });
            txToast.success('Saved.');
            swr.mutate();
        } catch (e) {
            txToast.error({ title: 'Couldn\'t save', msg: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const add = async () => {
        setBusy(true);
        try {
            const out = await api<{ added: number, skipped: { port: number, by: string }[] }>('POST', `/hosting/nodes/${id}/allocations`, { ip, ports, alias: alias.trim() || undefined });
            const skipped = out.skipped.length ? ` Left out, the machine uses them: ${out.skipped.slice(0, 8).map((s) => `${s.port} (${s.by})`).join(', ')}${out.skipped.length > 8 ? ` and ${out.skipped.length - 8} more` : ''}.` : '';
            if (out.skipped.length) txToast.warning(`Added ${out.added}.${skipped}`);
            else txToast.success(`Added ${out.added}.`);
            setPorts('');
            swr.mutate();
        } catch (e) {
            txToast.error({ title: 'Couldn\'t add them', msg: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const remove = async (a: Alloc) => { if (await act('DELETE', `/hosting/nodes/${id}/allocations/${a.id}`, undefined, 'Removed.')) swr.mutate(); };
    const aliasOf = (a: Alloc) => d.ips.find((x) => x.ip === a.ip)?.alias || '';
    const usedBy = (a: Alloc) => a.serverName ?? a.appName;
    const list = d.allocations.filter((a) => {
        if (show === 'free' && (a.poolId || usedBy(a))) return false;
        if (show === 'given' && (!a.poolId || usedBy(a))) return false;
        if (show === 'used' && !usedBy(a)) return false;
        if (!q) return true;
        return `${a.ip}:${a.port} ${aliasOf(a)} ${a.poolLabel ?? ''} ${a.poolUser ?? ''} ${usedBy(a) ?? ''}`.toLowerCase().includes(q.toLowerCase());
    });
    const machineIps = d.ips.filter((x) => x.from.startsWith('the machine'));
    return <div className="flex flex-col gap-4">
        <BackLink href={`/host/nodes/${id}`}>{d.name}</BackLink>
        <PageHeading title="Allocations" sub={`${d.name}${d.location ? ` · ${d.location}` : ''} · the IPs and ports pools are given`}
            actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy || !changed.length} onClick={save}>Save</Button>} />
        <Section title="IPs">
            {!d.ips.length ? <p className="text-sm text-muted-foreground m-0">No IPs yet.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>IP</th><th>From</th><th>Alias (what players see)</th><th>Allocations</th><th>Can be given whole</th></tr></thead>
                    <tbody>{d.ips.map((x) => (
                        <tr key={x.ip} data-ip={x.ip}>
                            <td><b>{x.ip}</b></td><td>{x.from}</td>
                            <td><input aria-label="Alias" value={aliases[x.ip] ?? ''} placeholder="none" onChange={(e) => setAliases({ ...aliases, [x.ip]: e.target.value })} className={cn(inputCls, 'w-full max-w-[220px]')} /></td>
                            <td>{x.pool ? <><Tag tone="blue">Its own IP</Tag> {x.pool.label} · {x.pool.user}</> : x.allocations ? `${x.used} of ${x.allocations} given to pools` : <Tag tone="green">Free</Tag>}</td>
                            <td>{x.from === 'the machine · main' ? '—' : <input type="checkbox" aria-label={`${x.ip} can be given whole`} checked={!!whole[x.ip]} disabled={!!x.pool} onChange={(e) => setWhole({ ...whole, [x.ip]: e.target.checked })} className="size-[18px] accent-blue-600" />}</td>
                        </tr>
                    ))}</tbody>
                </table></StackTable>
            )}
            <Note><b>Can be given whole</b>: a pool can get this IP as its own IP (from its plan, or given by you).</Note>
        </Section>
        <Section title="Add allocations">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <label className="flex flex-col gap-1 text-sm">IP
                    <select value={ip} onChange={(e) => setIp(e.target.value)} className={inputCls}>
                        {d.ips.map((x) => <option key={x.ip} value={x.ip}>{x.ip}</option>)}
                        <option value="0.0.0.0">0.0.0.0 (all of them)</option>
                    </select>
                    <span className="text-xs text-muted-foreground">{machineIps.length ? 'The IPs above are read from the machine.' : 'The node\'s address.'}</span>
                </label>
                <label className="flex flex-col gap-1 text-sm">Ports<input value={ports} placeholder="25565-25665, 27015" onChange={(e) => setPorts(e.target.value)} className={inputCls} /><span className="text-xs text-muted-foreground">One port, a range, or several with commas.</span></label>
                <label className="flex flex-col gap-1 text-sm">Alias<input value={alias} onChange={(e) => setAlias(e.target.value)} className={inputCls} /><span className="text-xs text-muted-foreground">Optional: a name players see instead of the IP.</span></label>
            </div>
            <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy || !ports.trim()} onClick={add}><PlusIcon className="size-4 mr-2" />Add allocations</Button></div>
            <Note>Ports this machine already uses for something else are left out, and you're told which.</Note>
        </Section>
        <Section title={`Allocations · ${d.allocations.filter((a) => a.notes !== 'private').length}`}>
            <div className="flex gap-2 flex-wrap">
                <input aria-label="Search" placeholder="Search IP, port, pool or server" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} className={cn(inputCls, 'max-w-[280px] w-full')} />
                <select aria-label="Show" value={show} onChange={(e) => { setShow(e.target.value); setLimit(PAGE); }} className={inputCls}>
                    <option value="all">All</option><option value="free">Not given</option><option value="given">Given, free</option><option value="used">Used</option>
                </select>
            </div>
            {!list.length ? <p className="text-sm text-muted-foreground m-0">None.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>IP:port</th><th>Alias</th><th>Pool</th><th>Used by</th><th /></tr></thead>
                    <tbody>{list.slice(0, limit).map((a) => (
                        <tr key={a.id} data-port={a.port}>
                            <td><code>{a.ip}:{a.port}</code>{a.notes === 'private' && <> <Tag>Inside the node only</Tag></>}</td>
                            <td>{aliasOf(a) || '—'}</td>
                            <td>{a.poolId ? `${a.poolLabel} · ${a.poolUser}` : <span className="text-muted-foreground">Not given</span>}</td>
                            <td>{usedBy(a) ? <Tag tone="blue">{usedBy(a)}</Tag> : a.takenBy ? <><span className="inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full bg-amber-950 text-amber-300">Taken by the machine</span> <span className="text-xs text-muted-foreground">{a.takenBy}</span></> : <Tag tone="green">Free</Tag>}</td>
                            <td>{!a.poolId && !usedBy(a) && <Button variant="outline" size="sm" onClick={() => remove(a)}>Remove</Button>}</td>
                        </tr>
                    ))}</tbody>
                </table></StackTable>
            )}
            {list.length > limit && <div><Button variant="outline" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, list.length - limit)} more</Button></div>}
            <Note>Allocations go to pools; the pool's servers pick from them. gmAdmin never changes one by itself.</Note>
        </Section>
    </div>;
}
