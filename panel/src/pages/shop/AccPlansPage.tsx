import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { CircleDollarSignIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { perPeriod, type SubPublic } from './shopApi';

type Order = { id: number, what: string, amountText: string, status: string, payName: string, at: number };
type BillingResp = {
    account: { id: number, username: string, mine: boolean }; others: { id: number, username: string }[];
    shop: boolean; currency: string;
    credits: { balance: number, name: string, history: { amount: number, what: string, created_at: number }[] } | null;
    plans: SubPublic[]; orders: Order[]; portal: boolean;
};
const day = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '—');

function PlanCard({ s, d, onChange }: { s: SubPublic, d: BillingResp, onChange: () => void }) {
    const confirm = useOpenConfirmDialog();
    const [busy, setBusy] = useState(false);
    const title = `${s.pool?.label ?? s.location?.name ?? 'Pool'} · ${s.product?.name ?? 'Plan'}${s.options.length ? ` + ${s.options.join(', ')}` : ''}`;
    const each = `${s.priceText} ${perPeriod(s.period)}`;
    const run = async (fn: () => Promise<any>, ok: string) => {
        setBusy(true);
        try {
            const out = await fn();
            if (out?.redirect) { window.location.href = out.redirect; return; }
            txToast.success(ok);
            onChange();
        } catch (error) { txToast.error({ title: 'Error', msg: (error as Error).message }); } finally { setBusy(false); }
    };
    const cancel = () => confirm({
        title: `Cancel ${s.pool?.label ?? 'this plan'}?`, confirmBtnVariant: 'destructive',
        message: `It runs until ${day(s.paidUntil)}, the end of what you paid. Then the pool and everything in it is deleted.`,
        onConfirm: () => run(() => api('POST', `/gmadmin/shop/plans/${s.id}/cancel`, {}), 'Cancelled. It runs to the end of what you paid.'),
    });
    const failed = s.status === 'failed';
    return (
        <div className={`rounded-xl border bg-card p-4 flex flex-col gap-2.5 ${failed ? 'border-red-900' : ''}`} data-plan={s.id}>
            <div className="flex gap-2 items-center flex-wrap">
                <b className="flex-1">{title}</b>
                {s.status === 'active' ? <Tag tone="green">Active</Tag> : failed ? <span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-red-950 text-red-300">Payment failed</span> : <Tag>Cancelled: ends {day(s.paidUntil)}</Tag>}
                {s.pool?.status === 'paused' && <Tag tone="amber">Paused</Tag>}
            </div>
            <div className="text-sm">
                {failed ? <>{each} · {s.payName} couldn't take the payment{s.failedAt ? ` on ${day(s.failedAt)}` : ''}. <b>The pool pauses</b> unless it's paid.</>
                    : s.status === 'cancelled' ? <>{each} · it won't renew.</>
                        : <>{each} · renews {day(s.paidUntil)}{s.pay === 'credits' ? ' from your wallet' : ` with ${s.payName}`}</>}
            </div>
            <div className="flex gap-2 flex-wrap">
                {failed && <Button disabled={busy} onClick={() => run(() => api('POST', `/gmadmin/shop/plans/${s.id}/pay`, {}), 'Paid.')}>Pay now</Button>}
                {s.status !== 'cancelled' && d.shop && <Button variant={failed ? 'outline' : 'default'} asChild><Link href={`/account/plans/${s.id}/change`}>Change plan</Link></Button>}
                {s.portal && <Button variant="outline" disabled={busy} onClick={() => run(async () => { const r = await api<{ url: string }>('GET', `/gmadmin/shop/portal?pay=${s.pay}`); window.location.href = r.url; }, '')}>Card and receipts</Button>}
                {s.status !== 'cancelled' && <Button variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>}
            </div>
        </div>
    );
}

/**
 * Plans & billing: one plan per pool, the credits wallet, and payments. The card and receipts are on Stripe's or
 * PayPal's own page.
 */
export default function AccPlansPage() {
    const [owner, setOwner] = useState<number | null>(null);
    const swr = useApi<BillingResp>(`/gmadmin/billing${owner ? `?owner=${owner}` : ''}`, { keepPreviousData: true });
    useEffect(() => {
        const q = new URLSearchParams(window.location.search);
        if (q.get('paid')) txToast.success('Paid. Thank you.');
        if (q.get('failed')) txToast.error({ title: 'It wasn\'t paid', msg: 'The payment didn\'t go through. Nothing was charged.' });
        if (q.get('paid') || q.get('failed')) window.history.replaceState(null, '', '/account/plans');
    }, []);
    const d = swr.data;
    if (!d) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const next = d.plans.filter((p) => p.pay === 'credits' && p.status === 'active').sort((a, b) => (a.paidUntil ?? 0) - (b.paidUntil ?? 0))[0];
    return <div className="flex flex-col gap-4">
        <PageHeading title="Plans & billing" sub="One plan per pool. Card and receipts are on Stripe's or PayPal's own page."
            actions={d.shop && d.account.mine ? <Button variant="outline" onClick={() => navigate('/shop')}><PlusIcon className="size-4 mr-2" />New pool</Button> : null} />
        {d.others.length > 0 && (
            <label className="flex gap-2 items-center text-sm">Whose
                <select value={owner ?? ''} onChange={(e) => setOwner(e.target.value ? Number(e.target.value) : null)} className="h-9 rounded-md border bg-background px-2">
                    <option value="">Mine</option>{d.others.map((o) => <option key={o.id} value={o.id}>{o.username}'s (shared with you)</option>)}
                </select>
            </label>
        )}
        {d.credits && (
            <div className="rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap" data-testid="wallet">
                <div className="flex-1 min-w-[200px] flex flex-col gap-0.5">
                    <span className="text-sm text-muted-foreground">Credits wallet</span>
                    <span className="text-[26px] font-bold inline-flex items-center gap-1.5"><CircleDollarSignIcon className="size-6 text-green-300" />{d.credits.balance.toLocaleString('en-US')}</span>
                    {next && <span className="text-xs text-muted-foreground">{next.pool?.label} renews from it on {day(next.paidUntil)} ({next.priceText})</span>}
                </div>
                {d.account.mine && <Button onClick={() => navigate('/shop/credits')}>Buy {d.credits.name}</Button>}
            </div>
        )}
        {!d.plans.length && (
            <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground flex gap-3 items-center flex-wrap">
                <span className="flex-1">No plans yet.{d.shop ? ' A plan in the shop makes a pool.' : ''}</span>
                {d.shop && d.account.mine && <Button onClick={() => navigate('/shop')}>Open the shop</Button>}
            </div>
        )}
        {d.plans.map((s) => <PlanCard key={s.id} s={s} d={d} onChange={() => swr.mutate()} />)}
        <Section title="Payments">
            {!d.orders.length ? <p className="text-sm text-muted-foreground m-0">None yet.</p> : (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>Date</th><th>What</th><th>Amount</th><th>Paid with</th><th /></tr></thead>
                        <tbody>{d.orders.map((o) => (
                            <tr key={o.id}><td>{day(o.at)}</td><td>{o.what}</td><td>{o.amountText}</td><td>{o.payName}</td>
                                <td>{o.status === 'paid' ? '' : <Tag>{o.status === 'waiting' ? 'Not paid' : o.status === 'refunded' ? 'Refunded' : 'Failed'}</Tag>}</td></tr>
                        ))}</tbody>
                    </table>
                </StackTable>
            )}
        </Section>
    </div>;
}
