import { useEffect } from 'react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { useApi } from '@/pages/hosting/api';
import { Note, Section } from '@/components/gm/bits';
import { gb, type Pool } from './poolsApi';
import type { PlansResp } from './WherePicker';

/**
 * A server's or an app's Settings → Pool: which pool it is in (one per node, so it moves with its pool), with
 * links to Your pools and Plans & billing
 */
export function ItemPoolSection({ pool, mine }: { pool: Pick<Pool, 'id' | 'label' | 'plan' | 'status'> | null, mine: boolean }) {
    if (!pool) return null;
    return (
        <Section title="Plan">
            <div className="text-sm" data-testid="item-pool">In the {pool.label} pool{pool.plan ? ` · ${pool.plan}` : ''}{pool.status === 'moving' ? ' · moving to another location' : pool.status === 'paused' ? ' · paused' : ''}</div>
            {mine && (
                <div className="flex gap-2 flex-wrap">
                    <Button variant="outline" asChild><Link href="/account/pools">Your pools</Link></Button>
                    <Button variant="outline" asChild><Link href="/account/plans">Plans &amp; billing</Link></Button>
                </div>
            )}
        </Section>
    );
}

/** The pools an account can put a new app in (from /gmadmin/plans), and what is left in each */
export const usePlans = (on = true) => useApi<PlansResp>(on ? '/gmadmin/plans' : null, { revalidateOnFocus: false });
export const leftOf = (p: PlansResp['pools'][number]) => ({
    memory: p.size.memory === null ? null : p.size.memory - p.used.memory,
    disk: p.size.disk === null ? null : p.size.disk - p.used.disk,
    items: p.size.servers === null ? null : p.size.servers - p.used.items,
});

/** Add app · the pool it goes in (accounts): its node is the pool's node */
export function AppPoolPick({ plans, value, onChange, id = 'app-pool' }: { plans: PlansResp | undefined, value: number | null, onChange: (id: number | null) => void, id?: string }) {
    const pools = plans?.pools ?? [];
    useEffect(() => {
        if (!pools.length || pools.some((p) => p.id === value)) return;
        const roomy = [...pools].sort((a, b) => (leftOf(b).memory ?? 1e9) - (leftOf(a).memory ?? 1e9))[0];
        onChange(roomy.id);
    }, [plans]);
    if (!plans) return null;
    if (!pools.length) {
        return <Note>You have no pool yet{plans.shop ? <>: get one in the <Link href="/shop" className="underline">Shop</Link></> : ': ask the host for one'}.</Note>;
    }
    const pool = pools.find((p) => p.id === value);
    const left = pool ? leftOf(pool) : null;
    return (
        <label htmlFor={id} className="flex flex-col gap-1.5 text-sm font-medium">Pool
            <select id={id} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))} className="h-10 rounded-md border border-input bg-background px-3 text-sm font-normal">
                {pools.map((p) => <option key={p.id} value={p.id}>{p.label}{p.node ? ` · ${p.node.name}` : ''}</option>)}
            </select>
            {left && <span className="text-xs text-muted-foreground font-normal">
                {[left.memory !== null ? `${gb(Math.max(0, left.memory))} memory` : null, left.disk !== null ? `${gb(Math.max(0, left.disk))} disk` : null, left.items !== null ? `room for ${Math.max(0, left.items)} more` : null].filter(Boolean).join(' · ') || 'No limits'} left in {pool!.label}.
            </span>}
        </label>
    );
}
