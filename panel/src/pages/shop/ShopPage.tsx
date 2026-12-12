import { useEffect, useMemo, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { cn } from '@/lib/utils';
import { eachPeriod, includes, money, priceOr, type Quote, type ShopResp } from './shopApi';

/** The choices on the Shop page, kept in the address so Pay (and the back button) know them */
export type Pick = { productId: number, nodeId: number, options: Record<string, number>, coupon: string };
export const pickToQuery = (p: Pick) => `?p=${p.productId}&n=${p.nodeId}&o=${encodeURIComponent(JSON.stringify(p.options))}${p.coupon ? `&c=${encodeURIComponent(p.coupon)}` : ''}`;
export const pickFromQuery = (q: string): Partial<Pick> => {
    const s = new URLSearchParams(q);
    let options: Record<string, number> = {};
    try { options = JSON.parse(s.get('o') || '{}'); } catch { }
    return { productId: Number(s.get('p')) || undefined, nodeId: Number(s.get('n')) || undefined, options, coupon: s.get('c') ?? '' };
};

/**
 * Shop: a plan makes a new pool. Pick the plan, where it runs and its options; one price.
 */
export default function ShopPage() {
    const swr = useApi<ShopResp>('/gmadmin/shop');
    const d = swr.data;
    const start = useMemo(() => pickFromQuery(window.location.search), []);
    const wanted = Number(new URLSearchParams(window.location.search).get('product')) || start.productId;
    const [productId, setProductId] = useState<number | null>(wanted ?? null);
    const [nodeId, setNodeId] = useState<number | null>(start.nodeId ?? null);
    const [options, setOptions] = useState<Record<string, number>>(start.options ?? {});
    const [coupon, setCoupon] = useState(start.coupon ?? '');
    const [couponIn, setCouponIn] = useState(start.coupon ?? '');
    const [quote, setQuote] = useState<Quote | null>(null);
    const [quoteErr, setQuoteErr] = useState('');
    const product = d?.products.find((p) => p.id === productId) ?? d?.products[0] ?? null;
    const loc = product?.locations.find((l) => l.nodeId === nodeId) ?? product?.locations[0] ?? null;
    const cur = d?.currency ?? 'EUR';
    const crName = d?.credits?.name ?? 'credits';
    useEffect(() => {
        if (!product || !loc) return;
        let gone = false;
        api<Quote>('POST', '/gmadmin/shop/quote', { productId: product.id, nodeId: loc.nodeId, options, coupon: coupon || undefined })
            .then((q) => { if (!gone) { setQuote(q); setQuoteErr(''); } })
            .catch((e) => { if (!gone) { setQuoteErr((e as Error).message); if (coupon) setCoupon(''); } });
        return () => { gone = true; };
    }, [product?.id, loc?.nodeId, JSON.stringify(options), coupon]);
    if (!d) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const heading = <PageHeading title="Shop" sub="A plan makes a new pool. To make one of yours bigger, use Change plan on it." />;
    if (!d.on || !d.products.length || !d.pay.length) return <>{heading}<div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">There is nothing to buy here right now.</div></>;
    const pickProduct = (id: number) => {
        setProductId(id);
        setOptions({});
        const p = d.products.find((x) => x.id === id);
        if (p && !p.locations.some((l) => l.nodeId === nodeId)) setNodeId(p.locations[0]?.nodeId ?? null);
    };
    const go = () => product && loc && navigate(`/shop/pay${pickToQuery({ productId: product.id, nodeId: loc.nodeId, options, coupon })}`);
    return <div className="flex flex-col gap-4">
        {heading}
        <div className="flex gap-4 flex-wrap items-start">
            <div className="flex-[999_1_480px] min-w-0 flex flex-col gap-4">
                <Section title="Plan">
                    <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]">
                        {d.products.map((p) => (
                            <label key={p.id} className={cn('rounded-xl border p-4 flex flex-col gap-2 cursor-pointer', p.id === product?.id ? 'border-blue-600 bg-blue-950/60' : 'bg-card')} data-product={p.name}>
                                <span className="flex gap-2 items-center">
                                    <input type="radio" name="plan" checked={p.id === product?.id} onChange={() => pickProduct(p.id)} className="size-4 accent-blue-600" />
                                    <b className="flex-1">{p.name}</b>
                                    <span className="text-sm">from <b>{priceOr(p.from, p.fromCredits, cur, crName)}</b> a month</span>
                                </span>
                                <ul className="text-sm m-0 pl-[18px] text-zinc-300">{includes(p).map((i) => <li key={i}>{i}</li>)}</ul>
                            </label>
                        ))}
                    </div>
                </Section>
                {product && (
                    <Section title="Location">
                        <div className="flex flex-col gap-2">
                            {product.locations.map((l) => (
                                <RadioCard key={l.nodeId} name="loc" checked={l.nodeId === loc?.nodeId} onChange={() => setNodeId(l.nodeId)}
                                    title={`${l.name} · ${l.credits === null && l.price !== null ? `${money(l.price, cur)} (money only)` : priceOr(l.price, l.credits, cur, crName)}`} />
                            ))}
                        </div>
                    </Section>
                )}
                {product && product.options.length > 0 && (
                    <Section title="Options">
                        <div className="flex flex-col gap-2">
                            {product.options.map((o) => (
                                <div key={o.id} className="flex gap-3 items-start flex-wrap">
                                    <div className="flex-1 min-w-[220px]">
                                        <CheckRow checked={(options[o.id] ?? 0) > 0} onChange={(v) => setOptions({ ...options, [o.id]: v ? 1 : 0 })}
                                            title={`${o.label} · +${priceOr(o.price, o.credits, cur, crName).replace(' or ', ' or +')}`}
                                            hint={o.kind === 'own_ip' ? 'Every port on one IP is yours, so games use their normal ports.' : undefined} />
                                    </div>
                                    {o.most > 1 && (options[o.id] ?? 0) > 0 && (
                                        <select aria-label={`How many: ${o.label}`} value={options[o.id]} onChange={(e) => setOptions({ ...options, [o.id]: Number(e.target.value) })} className="h-9 rounded-md border bg-background px-2 text-sm">
                                            {Array.from({ length: o.most }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}×</option>)}
                                        </select>
                                    )}
                                </div>
                            ))}
                        </div>
                    </Section>
                )}
            </div>
            <aside className="flex-[1_1_280px] max-w-[380px] rounded-xl border bg-card p-4 flex flex-col gap-2.5 sticky top-4" data-testid="your-plan">
                <b>Your plan</b>
                {quote?.lines.map((l) => (
                    <div key={l.what} className="text-sm flex justify-between gap-2"><span>{l.what}</span><span>{l.money !== null ? l.moneyText : l.creditsText}</span></div>
                ))}
                {quote?.coupon && <div className="text-sm flex justify-between gap-2 text-green-300"><span>Coupon {quote.coupon.code}</span><span>−{quote.coupon.off}</span></div>}
                <div className="flex gap-1.5">
                    <input aria-label="Coupon" placeholder="Coupon" value={couponIn} onChange={(e) => setCouponIn(e.target.value.toUpperCase())} className="h-10 flex-1 min-w-0 rounded-md border bg-background px-3 text-sm" />
                    <Button variant="outline" onClick={() => setCoupon(couponIn.trim())}>Use</Button>
                </div>
                {quoteErr && <span className="text-xs text-red-300">{quoteErr}</span>}
                <div className="flex justify-between border-t pt-2.5"><b>{eachPeriod(product?.period ?? 'month')}</b><b>{quote ? (quote.money !== null ? quote.moneyText : quote.creditsText) : '…'}</b></div>
                {quote && quote.money !== null && quote.credits !== null && d.credits && (
                    <div className="text-sm flex justify-between"><span className="text-muted-foreground">or with {crName}</span><span>{quote.creditsText}</span></div>
                )}
                <Button disabled={!quote || !loc} onClick={go}>Continue</Button>
                <span className="text-xs text-muted-foreground">VAT is added at payment if your country has it.</span>
            </aside>
        </div>
    </div>;
}
