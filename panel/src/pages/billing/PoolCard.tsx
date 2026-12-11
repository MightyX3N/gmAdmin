import { Link } from 'wouter';
import { cn } from '@/lib/utils';
import { Tag } from '@/components/gm/bits';
import { formatMb, useApi } from '@/pages/hosting/api';
import type { Period, Prices } from './bits';

export type Size = { memory: number | null, disk: number | null, cpu: number | null, ports: number | null, servers: number | null };
/** An account's pool (pools.ts poolPublicOf) */
export type PoolFull = {
    kind: 'own' | 'tier' | 'units' | 'open',
    name: string,
    tierId: number | null,
    limits: Size,
    used: { memory: number, cpu: number, disk: number, ports: number, servers: number },
    locked: boolean,
    time: { minutes: number, per: string, left: number, text: string } | null,
    paid: { period: string, price: number, until: number | null, status: string, source: string, unpaidSince: number | null } | null,
    classes: string[],
    canCreate: boolean,
};
export type Tier = {
    id: number, name: string, first: boolean, memory: number | null, disk: number | null, cpu: number | null, ports: number | null, servers: number | null,
    gives: string, prices: Prices, time: { minutes: number, per: string, text: string } | null, locked: boolean, public: boolean, accounts: number,
};
export type NodeClass = {
    id: number, name: string, description: string, prices: Prices, included: boolean, nodes: string[],
    has?: boolean, access?: { source: string, period: string, price: number, paidUntil: number | null } | null,
};

/** One bar: "RAM   2.5 GB of 4 GB" */
function Bar({ label, used, limit, format }: { label: string, used: number, limit: number | null, format: (n: number) => string }) {
    const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <div className="flex justify-between gap-2 text-sm"><span>{label}</span><span className="text-muted-foreground whitespace-nowrap">{format(used)} of {limit === null ? 'no limit' : format(limit)}</span></div>
            <div className="h-2 rounded-full bg-secondary overflow-hidden">
                <div className={cn('h-full rounded-full', pct >= 95 ? 'bg-destructive' : pct >= 75 ? 'bg-warning' : 'bg-info')} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

/** The account's pool: its tier, the nodes it has, and what is used (Add server, Credits & billing) */
export function PoolCard({ pool, upgrade = true, className }: { pool: PoolFull, upgrade?: boolean, className?: string }) {
    const count = (n: number) => String(n);
    //nothing can be bought without a billing system: no Upgrade
    const acc = useApi<{ billing?: unknown }>('/gmadmin/account');
    if (!acc.data?.billing) upgrade = false;
    return (
        <div className={cn('rounded-xl border bg-card p-4 flex flex-col gap-2.5', className)} data-testid="pool-card">
            <div className="flex gap-2 items-center flex-wrap">
                <b>Your pool</b>
                <Tag tone="blue">{pool.name}</Tag>
                {pool.classes.length > 0 && <span className="text-xs text-muted-foreground">{pool.classes.join(', ')} nodes</span>}
                {pool.paid?.status === 'unpaid' && <Tag tone="amber">Not paid</Tag>}
                <div className="flex-1" />
                {upgrade && pool.kind !== 'own' && pool.kind !== 'open' && (
                    <Link href="/account/billing" className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium hover:bg-secondary">Upgrade</Link>
                )}
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                <Bar label="RAM" used={pool.used.memory} limit={pool.limits.memory} format={formatMb} />
                <Bar label="Storage" used={pool.used.disk} limit={pool.limits.disk} format={formatMb} />
                <Bar label="Servers and apps" used={pool.used.servers} limit={pool.limits.servers} format={count} />
            </div>
            {pool.time && <span className="text-xs text-muted-foreground">Time: {pool.time.text}, {Math.round(pool.time.left / 60_000)} min left now.</span>}
            {pool.locked && <span className="text-xs text-muted-foreground">Locked: servers can be started, stopped and restarted, with admins, an allowlist and bans.</span>}
        </div>
    );
}

/** "100 / month" for the first period a price has (monthly first) */
export const mainPrice = (prices: Prices): { period: Period, price: number } | null => {
    const order: Period[] = ['month', 'week', 'day', 'hour', 'year'];
    const p = order.find((k) => prices[k] !== undefined);
    return p ? { period: p, price: prices[p]! } : null;
};
