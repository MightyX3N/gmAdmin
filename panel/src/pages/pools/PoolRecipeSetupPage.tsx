import { useState } from 'react';
import { Link, useParams } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { Meter, Note, PageHeading, StepList } from '@/components/gm/bits';
import type { Pool } from './poolsApi';

type Run = { id: string, poolId: number, name: string, status: 'running' | 'failed' | 'done', done: number, total: number, lines: { text: string, state: 'done' | 'now' | 'waiting' | 'failed' }[], error: string | null };

/**
 * Add server · Setting up a recipe: each step as it happens. A step that fails stops it there and says why, with Try
 * again; what it already made stays, so nothing is set up twice.
 */
export default function PoolRecipeSetupPage() {
    const { id } = useParams<{ id: string }>();
    const swr = useApi<Run>(`/gmadmin/pool-recipes/runs/${id}`, { refreshInterval: (r) => (r?.status === 'running' ? 3000 : 0) });
    const pools = useApi<{ pools: Pool[] }>('/gmadmin/pools');
    const [busy, setBusy] = useState(false);
    const r = swr.data;
    if (!r) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const pool = pools.data?.pools.find((p) => p.id === r.poolId);
    const retry = async () => {
        setBusy(true);
        try {
            await api('POST', `/gmadmin/pool-recipes/runs/${r.id}/retry`, {});
            swr.mutate();
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return <div className="flex flex-col gap-4">
        <PageHeading title={r.status === 'done' ? `${r.name} is set up` : `Setting up ${r.name}`} sub={pool ? `In ${pool.label}` : undefined} />
        <div className="rounded-xl border bg-card p-4 flex flex-col gap-3" data-testid="recipe-run" data-status={r.status}>
            <Meter pct={Math.round(r.done / Math.max(1, r.total) * 100)} />
            <StepList steps={r.lines} />
        </div>
        {r.status === 'failed' && (
            <div className="rounded-xl border border-red-900 bg-red-950/40 p-4 flex flex-col gap-2">
                <b className="text-sm">It stopped: {r.error}</b>
                <div className="flex gap-2 flex-wrap"><Button disabled={busy} onClick={retry}>Try again</Button><Button variant="outline" asChild><Link href="/">Go to Home</Link></Button></div>
            </div>
        )}
        <div className="rounded-xl border border-green-900 bg-zinc-900 p-4 flex flex-col gap-1.5">
            <b className="text-sm text-green-300">When it's done</b>
            <span className="text-sm">Players join {pool?.node?.ip ? <code>{pool.node.ip}</code> : 'the pool\'s address'} on the public part's port. They show on Home as normal servers, marked <b>{r.name}</b>.</span>
            {r.status === 'done' && <div><Button asChild><Link href="/">Go to Home</Link></Button></div>}
        </div>
        <Note>If a step fails, it stops there and says which one and why, with Try again. What it already made stays, so nothing is set up twice.</Note>
    </div>;
}
