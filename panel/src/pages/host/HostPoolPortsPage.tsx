import { useState } from 'react';
import { useParams } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { act, useApi } from '@/pages/hosting/api';
import { BackLink, Note, PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import type { Pool, PoolPort } from '@/pages/pools/poolsApi';

type Resp = Pool & { ports: PoolPort[], owner: { id: number, username: string } | null, fromPlan: number | null };
type Ips = { ips: { ip: string, whole: boolean, pool: { id: number } | null }[] };
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';

/** Ranges of ports next to each other on one IP: 25565–25572 */
const groups = (ports: PoolPort[]) => {
    const out: PoolPort[][] = [];
    for (const p of [...ports].sort((a, b) => a.ip.localeCompare(b.ip) || a.port - b.port)) {
        const last = out[out.length - 1];
        const prev = last?.[last.length - 1];
        if (prev && prev.ip === p.ip && prev.port + 1 === p.port && !!prev.usedBy === !!p.usedBy && !p.usedBy) last.push(p);
        else out.push([p]);
    }
    return out;
};

/**
 * Host area → Accounts → an account → Pools → Ports: what a pool has, giving more by hand, and its own IP. The shop
 * does this by itself with the plan; this page is for the host's own changes.
 */
export default function HostPoolPortsPage() {
    const { id } = useParams<{ id: string }>();
    const swr = useApi<Resp>(`/hosting/pools/${id}`);
    const p = swr.data;
    const ips = useApi<Ips>(p?.node ? `/hosting/nodes/${p.node.id}/ips` : null);
    const [count, setCount] = useState('5');
    const [exact, setExact] = useState('');
    const [ownIp, setOwnIp] = useState<string | null>(null);
    if (!p) return swr.error ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div> : <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const pub = p.ports.filter((x) => !x.private);
    const free = pub.filter((x) => !x.usedBy && !x.ownIp);
    const shown = p.ports.filter((x) => !x.private && !x.ownIp);
    const addr = (x: PoolPort) => (x.ip === '0.0.0.0' ? p.node?.ip ?? x.ip : x.ip);
    const back = p.owner ? `/host/accounts/${p.owner.id}?tab=Pools` : '/host/accounts';
    const give = async () => {
        const body = exact.trim() ? { ports: exact } : { count: Number(count) };
        if (await act('POST', `/hosting/pools/${p.id}/ports`, body, 'Given.')) { setExact(''); swr.mutate(); }
    };
    const takeFree = async () => { if (await act('DELETE', `/hosting/pools/${p.id}/ports/free`, undefined, 'Taken back.')) swr.mutate(); };
    const saveIp = async (ip: string | null) => { if (await act('PUT', `/hosting/pools/${p.id}/own-ip`, { ip }, ip ? 'Given.' : 'Taken back.')) { setOwnIp(null); swr.mutate(); ips.mutate(); } };
    const wholeIps = (ips.data?.ips ?? []).filter((x) => x.whole && (!x.pool || x.pool.id === p.id));
    const fromPlan = p.fromPlan ?? 0;
    return <div className="flex flex-col gap-4">
        <BackLink href={back}>{p.owner ? `${p.owner.username} · Pools` : 'Accounts'}</BackLink>
        <PageHeading title={`${p.label} pool · Ports`} sub={[p.owner?.username, p.plan, p.node?.name].filter(Boolean).join(' · ')} />
        <Section title={`What it has · ${Math.min(pub.length, fromPlan)} from its plan, ${Math.max(0, pub.length - fromPlan)} given by you`}>
            {!shown.length && !p.ownIp ? <p className="text-sm text-muted-foreground m-0">No ports yet.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>IP:port</th><th>Used by</th><th></th></tr></thead>
                    <tbody>
                        {groups(shown).map((g) => {
                            const used = g.filter((x) => x.usedBy);
                            return (
                                <tr key={`${g[0].ip}:${g[0].port}`}>
                                    <td><code>{addr(g[0])}:{g[0].port}{g.length > 1 ? `–${g[g.length - 1].port}` : ''}</code></td>
                                    <td>{g.length === 1 ? (g[0].usedBy?.name ?? 'Free') : `${used.length} used, ${g.length - used.length} free`}</td>
                                    <td></td>
                                </tr>
                            );
                        })}
                        {p.ownIp && <tr><td><code>{p.ownIp}</code> <Tag tone="blue">Its own IP</Tag></td><td>{[...new Set(p.ports.filter((x) => x.ownIp && x.usedBy).map((x) => x.usedBy!.name))].join(', ') || 'Nothing yet'}</td>
                            <td><Button variant="outline" size="sm" onClick={() => saveIp(null)}>Take back</Button></td></tr>}
                    </tbody>
                </table></StackTable>
            )}
            {free.length > 0 && <div><Button variant="outline" onClick={takeFree}>Take back the free ones ({free.length})</Button></div>}
        </Section>
        <Section title="Give more by hand">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <label className="flex flex-col gap-1 text-sm">How many ports<input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} className={inputCls} />
                    <span className="text-xs text-muted-foreground">Taken from {p.node?.name ?? 'its node'}'s free allocations, next to the pool's others when possible.</span></label>
                <label className="flex flex-col gap-1 text-sm">Or these exact ones<input value={exact} placeholder="19132" onChange={(e) => setExact(e.target.value)} className={inputCls} />
                    <span className="text-xs text-muted-foreground">For a game that needs a fixed port.</span></label>
            </div>
            <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={!exact.trim() && !Number(count)} onClick={give}>Give to the pool</Button></div>
        </Section>
        <Section title="Its own IP">
            <label className="flex flex-col gap-1 text-sm max-w-[280px]">Its own IP
                <select value={ownIp ?? p.ownIp ?? ''} onChange={(e) => setOwnIp(e.target.value)} className={inputCls}>
                    <option value="">None</option>
                    {wholeIps.map((x) => <option key={x.ip} value={x.ip}>{x.ip}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">IPs ticked Can be given whole on {p.node?.name ?? 'its node'}.</span>
            </label>
            {ownIp !== null && ownIp !== (p.ownIp ?? '') && <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => saveIp(ownIp || null)}>Save</Button></div>}
            <Note>Its own IP is the pool's while its plan includes it (the Own IP option) or while you give it here.</Note>
        </Section>
        <Note>The shop does this by itself when someone buys or changes a plan: ports and an own IP are given and taken back with the plan. This page is for giving more by hand.</Note>
    </div>;
}
