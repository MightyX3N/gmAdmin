import { useEffect } from 'react';
import { mutate } from 'swr';
import { useSearch } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon, TriangleAlertIcon } from 'lucide-react';
import { PageHeading } from '@/components/gm/bits';
import { formatMb, useApi } from '@/pages/hosting/api';
import { cn } from '@/lib/utils';
import { Cr, num } from './bits';
import type { PoolFull } from './PoolCard';
import { TestPoolAsk, usePools, YourPools } from './Pools';

type HowToPay = { name: string, url: string, button?: string, steps?: ('email' | 'discord' | 'code')[], note?: string };
export type BillingResp = {
    account: { id: number, username: string, mine: boolean }, others: { id: number, username: string }[],
    pool: PoolFull,
    billing: { kind: 'paymenter' | 'extension', name: string, url: string } | null,
    paymenter: {
        credits?: number, url: string, error?: string, open?: number,
        links?: { credits: string, invoices: string, services: string, store: string },
        upgrade?: string | null,
        renews?: { at: string | null, credits: number, unit: string | null, status: string, url: string } | null,
    } | null,
    payWith: HowToPay[], code: string, email: string | null, hasEmail: boolean,
};

const dayText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const UNIT: Record<string, string> = { hour: 'an hour', day: 'a day', week: 'a week', month: 'a month', year: 'a year' };

/** One bar: label, the bar, "2.5 of 4 GB" */
function Bar({ label, used, limit, format }: { label: string, used: number, limit: number | null, format: (n: number) => string }) {
    const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs text-muted-foreground">{label}</span>
            <div className="h-2 rounded-full bg-secondary overflow-hidden">
                <div className={cn('h-full rounded-full', pct >= 95 ? 'bg-destructive' : pct >= 75 ? 'bg-warning' : 'bg-info')} style={{ width: `${pct}%` }} />
            </div>
            <span className="text-xs">{format(used)} of {limit === null ? 'no limit' : format(limit)}</span>
        </div>
    );
}
const btn = 'inline-flex items-center justify-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary';
const btnP = 'inline-flex items-center justify-center h-10 px-4 rounded-md text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white';

/**
 * Credits & billing (top right menu), the short page: the pool and the credits, with the billing site's buttons
 * (Upgrade, Add credits, Invoices, What renews). Without a billing system: the pool, and asking the host.
 */
export default function BillingPage() {
    const search = useSearch();
    const owner = new URLSearchParams(search).get('owner');
    const swr = useApi<BillingResp>(`/gmadmin/billing${owner ? `?owner=${owner}` : ''}`, { refreshInterval: 30_000 });
    //the top bar's credits follow what this page shows
    useEffect(() => { if (swr.data) mutate('/gmadmin/account'); }, [swr.data]);
    const pools = usePools();
    const d = swr.data;
    const billed = !!d?.billing;
    const title = billed ? 'Credits & billing' : 'Your pool';
    if (swr.error) return <><PageHeading title={title} /><div className="text-sm text-destructive-inline">{(swr.error as Error).message}</div></>;
    if (!d) return <><PageHeading title="Credits & billing" />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div></>;

    const pm = d.paymenter;
    const mine = d.account.mine;
    const pool = d.pool;
    const extra = pools.data?.pools ?? [];
    const renews = pm?.renews;
    const sub = !mine ? `${d.account.username}'s pool${billed ? ' and credits' : ''} (shared with you).`
        : pm ? 'Your pool and your credits. Paying, invoices and saved cards are on the billing site.'
            : billed ? 'Your pool, and how to pay for a bigger one.' : 'What your servers and apps share.';

    return <>
        <PageHeading
            title={title}
            sub={sub}
            actions={d.others.length ? (
                <select aria-label="Whose billing" className="h-10 rounded-md border bg-background px-3 text-sm" value={owner ?? ''}
                    onChange={(e) => navigate(e.target.value ? `/account/billing?owner=${e.target.value}` : '/account/billing')}>
                    <option value="">Mine</option>
                    {d.others.map((o) => <option key={o.id} value={o.id}>{o.username}</option>)}
                </select>
            ) : undefined}
        />
        {renews?.status === 'suspended' && (
            <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-4 flex gap-3 items-center flex-wrap" role="alert">
                <TriangleAlertIcon className="size-5 text-amber-300 shrink-0" />
                <span className="flex-1 min-w-[220px] text-sm"><b>{pool.name} isn't paid.</b> Your servers can't start until it is.</span>
                {mine && <a className={btnP} href={renews.url}>Pay it</a>}
            </div>
        )}
        <section className="rounded-xl border bg-card p-4 flex flex-col gap-2.5" data-testid="pool-card">
            <div className="flex gap-2 items-center flex-wrap">
                <b className="flex-1">Your pool · {pool.name}</b>
                {renews?.at && <span className="text-sm text-muted-foreground">Renews {dayText(renews.at)} · {num(renews.credits)} {UNIT[renews.unit ?? ''] ?? ''}</span>}
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                <Bar label="RAM" used={pool.used.memory} limit={pool.limits.memory} format={formatMb} />
                <Bar label="Storage" used={pool.used.disk} limit={pool.limits.disk} format={formatMb} />
                <Bar label="Servers and apps" used={pool.used.servers} limit={pool.limits.servers} format={String} />
            </div>
            {pool.time && <span className="text-xs text-muted-foreground">Time: {pool.time.text}, {Math.round(pool.time.left / 60_000)} min left now.</span>}
            {!billed && <span className="text-sm text-muted-foreground">Need more? Ask the host: they can give you a bigger pool, or a test pool.</span>}
            {mine && (
                <div className="flex gap-2 flex-wrap">
                    {pm?.upgrade && <a className={btnP} href={pm.upgrade}>Upgrade</a>}
                    {!pm && d.billing?.kind === 'extension' && pool.kind !== 'own' && pool.kind !== 'open' && <a className={btnP} href={d.billing.url} target="_blank" rel="noopener noreferrer">Upgrade</a>}
                    {extra.length > 0 && <a className={btn} href="#pools">Your other pools</a>}
                </div>
            )}
        </section>
        {pm && (
            pm.error ? <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-4 text-sm" role="alert">The billing site didn't answer: {pm.error}</div> : (
                <section className="rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap">
                    <div className="flex-1 min-w-[200px] flex flex-col gap-0.5">
                        <span className="text-sm text-muted-foreground">Credits</span>
                        <span className="text-[26px] font-bold"><Cr n={pm.credits ?? 0} className="gap-1.5 [&>svg]:size-6" /></span>
                    </div>
                    {mine && pm.links && <>
                        <a className={btnP} href={pm.links.credits}>Add credits</a>
                        <a className={btn} href={pm.links.invoices}>Invoices{pm.open ? ` (${pm.open} to pay)` : ''}</a>
                        <a className={btn} href={pm.links.services}>What renews</a>
                    </>}
                </section>
            )
        )}
        {pm && mine && !pm.error && <p className="text-xs text-muted-foreground m-0">The buttons open {pm.url.replace(/^https?:\/\//, '')}, where you are signed in already (Sign in with gmAdmin).</p>}
        {mine && !pm && d.payWith.length > 0 && d.payWith.map((p) => (
            <section key={p.name} className="rounded-xl border bg-card p-4 flex flex-col gap-2">
                <b>{p.name}</b>
                {p.steps?.includes('code') && <span className="text-sm">Write your code in the {p.name} message: <code className="text-[13px] bg-secondary rounded px-1.5 py-0.5">{d.code}</code></span>}
                {p.note && <span className="text-xs text-muted-foreground">{p.note}</span>}
                <div><a className={btnP} href={p.url} target="_blank" rel="noopener noreferrer">{p.button ?? `Pay on ${p.name}`}</a></div>
            </section>
        ))}
        {mine && pools.data && !extra.some((p) => p.kind === 'test') && <TestPoolAsk info={pools.data.test} name="credits" onDone={() => pools.mutate()} />}
        {mine && pools.data && extra.length > 0 && <div id="pools"><YourPools d={pools.data} mine onDone={() => { pools.mutate(); swr.mutate(); }} /></div>}
    </>;
}
