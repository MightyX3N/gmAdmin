import { useState } from 'react';
import { useParams } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { BackLink, Meter, Note, PageHeading, StepList, Tag } from '@/components/gm/bits';
import { gb, type Pool } from './poolsApi';
import { cn } from '@/lib/utils';

type Choice = { nodeId: number, name: string, result: 'free' | 'plan' | 'no', why: string, priceText: string | null, address?: string | null };
type MoveItem = { kind: string, name: string, state: { done: number, total: number, error?: string, moved?: boolean, toName?: string } | null };
type Resp = { owner?: { id: number, username: string } | null, pool: Pool, here: string, items: number, disk: number, nodes: Choice[], sub: { id: number, pay: string } | null, move: { moving: boolean, items: MoveItem[] } };

/**
 * A pool's location: the nodes it can move to (free, a plan change, or not possible and why), and how far a move
 * is. Everything in it moves together; the old copy is only deleted once everything runs on the new node.
 */
export default function PoolLocationPage({ host }: { host?: boolean }) {
    const { id } = useParams<{ id: string }>();
    //the host's copy (Host area → Accounts → Pools → Move) can also move it where its plan isn't sold
    const base = host ? '/hosting/pools' : '/gmadmin/pools';
    const swr = useApi<Resp>(`${base}/${id}/location`, { refreshInterval: (d) => (d?.move.moving ? 3000 : 0) });
    const [busy, setBusy] = useState<number | null>(null);
    if (!swr.data) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const { pool, here, items, disk, nodes, move } = swr.data;
    const backHref = host ? (swr.data.owner ? `/host/accounts/${swr.data.owner.id}?tab=Pools` : '/host/accounts') : '/account/pools';
    const backText = host ? (swr.data.owner ? `${swr.data.owner.username} · Pools` : 'Accounts') : 'Your pools';
    const go = async (c: Choice) => {
        setBusy(c.nodeId);
        try {
            const out = await api<{ redirect?: string }>('POST', `${base}/${pool.id}/move`, { nodeId: c.nodeId });
            if (out.redirect) { window.location.href = out.redirect; return; }
            txToast.success(`Moving to ${c.name}.`);
            swr.mutate();
        } catch (error) {
            txToast.error({ title: 'It can\'t move', msg: (error as Error).message });
        } finally {
            setBusy(null);
        }
    };

    if (move.moving) {
        const total = move.items.reduce((n, i) => n + (i.state?.total ?? 0), 0);
        const done = move.items.reduce((n, i) => n + (i.state?.moved ? i.state.total : i.state?.done ?? 0), 0);
        const to = move.items.find((i) => i.state?.toName)?.state?.toName ?? 'the new node';
        const steps = [
            { text: 'Stopped the servers and apps', state: 'done' as const },
            ...move.items.map((i) => ({
                text: i.state?.moved ? `Copied ${i.name}` : `Copying ${i.name}${i.state?.total ? ` · ${gb(Math.round((i.state.done ?? 0) / 1048576))} of ${gb(Math.round(i.state.total / 1048576))}` : ''}`,
                state: i.state?.error ? 'failed' as const : i.state?.moved ? 'done' as const : i.state?.done ? 'now' as const : 'waiting' as const,
            })),
            { text: `Starting everything on ${to}`, state: 'waiting' as const },
            { text: `Deleting the copy on ${here}`, state: 'waiting' as const },
        ];
        return <div className="flex flex-col gap-4">
            <BackLink href={backHref}>{backText}</BackLink>
            <PageHeading title={`Moving ${pool.label} to ${to}`} sub="Everything in it moves together." />
            <div className="rounded-xl border bg-card p-4 flex flex-col gap-3" data-testid="moving">
                <Meter pct={total ? Math.round(done / total * 100) : 5} />
                <StepList steps={steps} />
            </div>
            <Note>You can close this page; Home shows the move until it's done. If something fails, everything starts again on {here} and nothing is deleted.</Note>
        </div>;
    }

    const failed = move.items.find((i) => i.state?.error);
    return <div className="flex flex-col gap-4">
        <BackLink href={backHref}>{backText}</BackLink>
        <PageHeading title={`${pool.label} · Location`} sub={`Where this pool runs. Now: ${here}.`} />
        {failed && <div className="rounded-xl border border-red-900 bg-red-950/40 p-3 text-sm">The last move didn't work: {failed.state?.error}. Everything runs on {here} again.</div>}
        {!nodes.length && <div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">There is no other node to move to.</div>}
        {nodes.map((c) => (
            <div key={c.nodeId} className={cn('rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap', c.result === 'no' && 'opacity-55')} data-node={c.name}>
                <div className="flex-1 min-w-[220px]">
                    <b>{c.name}</b>
                    <div className="text-sm mt-1 flex gap-2 items-center flex-wrap">
                        {c.result === 'free' ? <Tag tone="green">Free</Tag> : c.result === 'plan' ? <Tag tone="blue">Changes your plan</Tag> : <span className="inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full bg-red-950 text-red-300">Not possible</span>}
                        <span className="text-xs text-muted-foreground">{c.result === 'no' ? c.why : c.result === 'plan' ? `${c.priceText ?? ''} a month` : 'room for your pool'}</span>
                    </div>
                </div>
                <Button variant={c.result === 'free' ? 'default' : 'outline'} disabled={(c.result === 'no' && !(host && /plan|allow/.test(c.why))) || busy !== null} onClick={() => go(c)}>{busy === c.nodeId ? 'Starting…' : 'Move here'}</Button>
            </div>
        ))}
        {nodes.some((c) => c.result !== 'no') && (
            <div className="rounded-xl border border-amber-800 bg-amber-950/40 p-4 flex flex-col gap-2">
                <b className="text-sm">What moving does</b>
                <ul className="text-sm m-0 pl-[18px] flex flex-col gap-1">
                    <li>All {items} servers and apps stop. Their files{pool.sqlServer ? ' and the SQL server\'s data' : ''} are copied ({gb(disk)}), then they start there.</li>
                    <li><b>Addresses change:</b> they get ports on the new node. Tell your players.</li>
                    <li>playit and Cloudflare addresses stay the same: the tunnels move with it.</li>
                    <li>The old copy is only deleted once everything runs on the new node.</li>
                </ul>
            </div>
        )}
        <Note>{host ? 'You can move it anywhere it fits, also where its plan isn\'t sold; its plan and price stay as they are.' : 'Free or a plan change is the host\'s choice per node. A plan change goes through the shop; it is still one plan and one payment.'}</Note>
    </div>;
}
