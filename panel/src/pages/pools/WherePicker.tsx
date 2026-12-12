import { useEffect } from 'react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { Note, Section } from '@/components/gm/bits';
import type { Pool, PoolPort } from './poolsApi';

export type PlansResp = {
    isHost: boolean;
    shop: boolean;
    pools: (Pool & { ports: PoolPort[] })[];
    owner: { id: number, username: string };
    owners: { id: number, username: string }[];
    nodes: { id: number, name: string, free: number[] }[];
};
/** Where a new server goes: a pool and one of its ports ('' picks one, 'own' its own IP), or for the host a node */
export type Where = { poolId: number | null, port: string, nodeId: number | null };

const sel = 'h-10 rounded-md border border-input bg-background px-3 text-sm w-full';

/**
 * Add server · Where: the pool it goes in and its port. It never takes a port from somewhere else: a game that
 * needs an exact port gets it from the pool, or from the pool's own IP.
 */
export function WherePicker({ plans, game, hostMode, isFull, value, onChange }: {
    plans: PlansResp, game: { name: string, fixedPorts?: number[], fixedWhy?: string }, hostMode: boolean, isFull: boolean, value: Where, onChange: (w: Where) => void,
}) {
    const pools = hostMode ? [] : plans.pools;
    const pool = pools.find((p) => p.id === value.poolId) ?? null;
    const free = (p: Pool & { ports: PoolPort[] }) => p.ports.filter((x) => !x.usedBy && !x.private && !x.ownIp);
    const fixed = game.fixedPorts ?? [];
    //a pool first (the one with the most room), else a node for the host's own servers
    useEffect(() => {
        if (value.poolId !== null && pools.some((p) => p.id === value.poolId)) return;
        if (value.poolId === null && value.nodeId !== null) return;
        const sorted = [...pools].sort((a, b) => free(b).length - free(a).length);
        const roomy = sorted.find((p) => free(p).length || p.ownIp);
        //the host: its pools only when they have a free port, else a node
        if (roomy) onChange({ poolId: roomy.id, port: '', nodeId: null });
        else if (isFull && plans.nodes[0]) onChange({ poolId: null, port: '', nodeId: plans.nodes[0].id });
        else if (sorted[0]) onChange({ poolId: sorted[0].id, port: '', nodeId: null });
    }, [plans, hostMode]);
    const addr = (p: Pool, x: PoolPort) => `${x.ip === '0.0.0.0' ? (p.node?.ip ?? x.ip) : x.ip}:${x.port}`;

    //the host's own: a node and one of its free ports
    if (!pool) {
        if (!isFull) return null;
        const node = plans.nodes.find((n) => n.id === value.nodeId) ?? plans.nodes[0];
        return (
            <Section title="Where">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                    {!hostMode && pools.length > 0 && <PoolSelect pools={plans.pools} value={value} onChange={onChange} isFull={isFull} />}
                    <label className="flex flex-col gap-1 text-sm">Node
                        <select aria-label="Node" className={sel} value={node?.id ?? ''} onChange={(e) => onChange({ poolId: null, port: '', nodeId: Number(e.target.value) })}>
                            {plans.nodes.map((n) => <option key={n.id} value={n.id}>{n.name} · {n.free.length} ports free</option>)}
                        </select>
                    </label>
                </div>
                {node && !node.free.length && <Note>{node.name} has no free ports. Add some in Host area → Nodes → Allocations.</Note>}
                <Note>Its port is picked from the node's free allocations{fixed.length ? ` (${game.name} needs ${fixed.join(', ')})` : ''}.</Note>
            </Section>
        );
    }
    const f = free(pool);
    const hasFixed = fixed.every((port) => f.some((x) => x.port === port));
    return (
        <Section title="Where">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                <PoolSelect pools={plans.pools} value={value} onChange={onChange} isFull={isFull} />
                {!fixed.length && (
                    <label className="flex flex-col gap-1 text-sm">Port
                        <select aria-label="Port" className={sel} value={value.port} onChange={(e) => onChange({ ...value, port: e.target.value })}>
                            {f.length > 0 && <option value="">Pick one for me ({addr(pool, f[0])})</option>}
                            {f.slice(1).map((x) => <option key={x.id} value={String(x.id)}>{addr(pool, x)}</option>)}
                            {pool.ownIp && <option value="own">Own IP {pool.ownIp} (its normal port)</option>}
                        </select>
                    </label>
                )}
            </div>
            {fixed.length > 0 && (
                hasFixed && value.port !== 'own' ? (
                    <Note>{game.name} needs port {fixed.join(', ')}; {pool.label} has it.</Note>
                ) : value.port === 'own' ? (
                    <Note>On the pool's own IP {pool.ownIp}, where every port is the pool's: it uses port {fixed.join(', ')}.</Note>
                ) : (
                    <div className="rounded-lg border border-amber-700 bg-zinc-900 p-3 flex flex-col gap-1.5" data-testid="needs-port">
                        <div className="text-sm"><b>{game.name} needs port {fixed.join(', ')}</b>{game.fixedWhy ? ` (${game.fixedWhy})` : ''}.</div>
                        <div className="text-xs text-muted-foreground">{pool.label} doesn't have {fixed.length === 1 ? fixed[0] : 'them'}.{pool.ownIp ? ' Put it on the pool\'s own IP, where every port is the pool\'s,' : ''} or ask the host for {fixed.join(', ')}.</div>
                        <div className="flex gap-2 flex-wrap">
                            {pool.ownIp && <Button type="button" onClick={() => onChange({ ...value, port: 'own' })}>Use the own IP</Button>}
                            <Button type="button" variant="outline" asChild><Link href="/account">Ask the host</Link></Button>
                        </div>
                    </div>
                )
            )}
            {!f.length && !pool.ownIp && (
                <div className="rounded-lg border border-red-900 bg-zinc-900 p-3 flex flex-col gap-1.5" data-testid="pool-full">
                    <div className="text-sm"><b>{pool.label} has no free ports.</b> Free one on a server there{plans.shop && pool.sub ? ', or change its plan' : ''}.</div>
                    <div className="flex gap-2 flex-wrap">
                        <Button type="button" variant="outline" asChild><Link href={`/account/pools/${pool.id}/ports`}>Ports</Link></Button>
                        {plans.shop && pool.sub && <Button type="button" variant="outline" asChild><Link href={`/account/plans/${pool.sub.id}/change`}>Change plan</Link></Button>}
                    </div>
                </div>
            )}
            <Note>It never takes a port from somewhere else.</Note>
        </Section>
    );
}

function PoolSelect({ pools, value, onChange, isFull }: { pools: (Pool & { ports: PoolPort[] })[], value: Where, onChange: (w: Where) => void, isFull: boolean }) {
    const freeN = (p: Pool & { ports: PoolPort[] }) => p.ports.filter((x) => !x.usedBy && !x.private && !x.ownIp).length;
    return (
        <label className="flex flex-col gap-1 text-sm">Pool
            <select aria-label="Pool" className={sel} value={value.poolId ?? 'node'} onChange={(e) => onChange(e.target.value === 'node' ? { poolId: null, port: '', nodeId: null } : { poolId: Number(e.target.value), port: '', nodeId: null })}>
                {pools.map((p) => <option key={p.id} value={p.id}>{p.label} · {freeN(p)} port{freeN(p) === 1 ? '' : 's'} free</option>)}
                {isFull && <option value="node">No pool: pick a node</option>}
            </select>
        </label>
    );
}
