import { useEffect, useState } from 'react';
import { useParams } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { BackLink, Note, PageHeading, Section, StackTable } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { eachPeriod, gbText, perPeriod, priceOr, type ShopResp } from './shopApi';

type ChangeQuote = { product: { id: number, name: string }, price: number, diff: number, problems: string[], takesCredits: boolean, priceText: string, diffText: string, size: any };

/**
 * Change plan: bigger, smaller, or options added or removed. Still one plan and one payment; the difference for the
 * rest of the period is paid now (or given back).
 */
export default function ShopChangePage() {
    const { id } = useParams<{ id: string }>();
    const shop = useApi<ShopResp>('/gmadmin/shop');
    const sub = shop.data?.plans.find((p) => p.id === Number(id));
    const [productId, setProductId] = useState<number | null>(null);
    const [options, setOptions] = useState<Record<string, number>>({});
    const [quotes, setQuotes] = useState<Record<number, ChangeQuote | string>>({});
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (sub && productId === null) { setProductId(sub.product?.id ?? null); setOptions(sub.picked ?? {}); } }, [sub?.id]);
    const products = (shop.data?.products ?? []).filter((p) => sub?.location && p.locations.some((l) => l.nodeId === sub.location!.id));
    //what each plan would cost and whether what is in the pool fits it
    useEffect(() => {
        if (!sub) return;
        let gone = false;
        Promise.all(products.map(async (p) => {
            const opts = p.id === productId ? options : p.id === sub.product?.id ? sub.picked : {};
            try { return [p.id, await api<ChangeQuote>('POST', `/gmadmin/shop/plans/${sub.id}/quote`, { productId: p.id, options: opts })] as const; } catch (e) { return [p.id, (e as Error).message] as const; }
        })).then((all) => { if (!gone) setQuotes(Object.fromEntries(all)); });
        return () => { gone = true; };
    }, [sub?.id, productId, JSON.stringify(options), products.length]);
    if (!shop.data) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    if (!sub) return <><BackLink href="/account/plans">Plans & billing</BackLink><div className="rounded-xl border bg-card p-6 text-sm">That plan isn't yours, or it has ended.</div></>;
    const cur = shop.data.currency;
    const crName = shop.data.credits?.name ?? 'credits';
    const product = products.find((p) => p.id === productId);
    const q = productId ? quotes[productId] : undefined;
    const ok = q && typeof q !== 'string' && !q.problems.length;
    const same = productId === sub.product?.id && JSON.stringify(options) === JSON.stringify(sub.picked ?? {});
    const nowProduct = products.find((p) => p.id === sub.product?.id);
    const change = async () => {
        if (!product) return;
        setBusy(true);
        try {
            const out = await api<{ done?: boolean, redirect?: string }>('POST', `/gmadmin/shop/plans/${sub.id}/change`, { productId: product.id, options });
            if (out.redirect) { window.location.href = out.redirect; return; }
            txToast.success('Changed.');
            navigate('/account/plans');
        } catch (error) {
            txToast.error({ title: 'It wasn\'t changed', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const loc = (p: typeof product) => p?.locations.find((l) => l.nodeId === sub.location?.id);
    const row = (label: string, now: string, after: string) => <tr key={label}><td className="text-muted-foreground">{label}</td><td>{now}</td><td><b>{after}</b></td></tr>;
    const pay = ok && q && typeof q !== 'string' ? q : null;
    return <div className="flex flex-col gap-4">
        <BackLink href="/account/plans">Plans & billing</BackLink>
        <PageHeading title={`Change plan · ${sub.pool?.label ?? sub.location?.name ?? ''}`} sub="Bigger, smaller, or options added or removed. Still one plan and one payment." />
        <div className="flex gap-4 flex-wrap items-start">
            <div className="flex-[999_1_420px] min-w-0 flex flex-col gap-4">
                <Section title="Plan">
                    <div className="flex flex-col gap-2">
                        {products.map((p) => {
                            const pq = quotes[p.id];
                            const why = typeof pq === 'string' ? pq : pq?.problems.length ? `Not possible: ${pq.problems.join('; ')}. Move or delete them first.` : undefined;
                            const l = loc(p);
                            return <div key={p.id} className={why ? 'opacity-70' : ''} data-product={p.name}>
                                <RadioCard name="cp" checked={p.id === productId} onChange={() => { setProductId(p.id); if (p.id !== sub.product?.id) setOptions({}); else setOptions(sub.picked ?? {}); }}
                                    title={`${p.name} · ${l ? priceOr(sub.pay === 'credits' ? null : l.price, sub.pay === 'credits' ? l.credits : null, cur, crName) : ''}${p.id === sub.product?.id ? ' (now)' : ''}`} hint={why} />
                            </div>;
                        })}
                    </div>
                </Section>
                {product && product.options.length > 0 && (
                    <Section title="Options">
                        <div className="flex flex-col gap-2">
                            {product.options.map((o) => (
                                <CheckRow key={o.id} checked={(options[o.id] ?? 0) > 0} onChange={(v) => setOptions({ ...options, [o.id]: v ? Math.max(1, sub.picked?.[o.id] ?? 1) : 0 })}
                                    title={`${o.label} · +${sub.pay === 'credits' ? `${o.credits ?? '—'} ${crName}` : priceOr(o.price, null, cur)}`} />
                            ))}
                        </div>
                    </Section>
                )}
            </div>
            <aside className="flex-[1_1_300px] max-w-[420px] rounded-xl border bg-card p-4 flex flex-col gap-2.5" data-testid="change-summary">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th /><th>Now</th><th>After</th></tr></thead>
                        <tbody>
                            {row('Plan', sub.product?.name ?? '—', product?.name ?? '—')}
                            {row('Memory · disk', nowProduct ? `${gbText(nowProduct.size.memory) || 'Any'} · ${gbText(nowProduct.size.disk) || 'Any'}` : '—', pay ? `${gbText(pay.size.memory) || 'Any'} · ${gbText(pay.size.disk) || 'Any'}` : '—')}
                            {row('Servers · ports', nowProduct ? `${nowProduct.size.servers ?? 'Any'} · ${nowProduct.size.ports ?? 'Any'}` : '—', pay ? `${pay.size.servers ?? 'Any'} · ${pay.size.ports ?? 'Any'}` : '—')}
                            {row(eachPeriod(sub.period), sub.priceText, pay?.priceText ?? '—')}
                        </tbody>
                    </table>
                </StackTable>
                {pay && !same && (
                    <div className="text-sm flex justify-between border-t pt-2.5 gap-2">
                        <span>{pay.diff >= 0 ? 'Pay now (the difference for the days left)' : 'Given back on the next payment'}</span><b>{pay.diffText}</b>
                    </div>
                )}
                <Button disabled={busy || !pay || same} onClick={change}>{same ? 'This is your plan now' : pay && pay.diff > 0 ? `Change and pay ${pay.diffText}` : 'Change'}</Button>
                {pay && !same && <span className="text-xs text-muted-foreground">Then {pay.priceText} {perPeriod(sub.period)}. It changes as soon as it's paid; nothing restarts.</span>}
            </aside>
        </div>
        <Note>Smaller plans give back the difference as a discount on the next payment.</Note>
    </div>;
}
