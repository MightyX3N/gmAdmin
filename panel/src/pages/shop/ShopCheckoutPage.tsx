import { useEffect, useMemo, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { BackLink, Note, PageHeading, Section } from '@/components/gm/bits';
import { RadioCard } from '@/pages/billing/bits';
import { pickFromQuery, pickToQuery } from './ShopPage';
import { creditsText, eachPeriod, perPeriod, periodNoun, type Quote, type ShopResp } from './shopApi';

/**
 * Shop · Pay: how it is paid. With credits it's paid at once; with a card or PayPal the buyer pays on their own page
 * and comes back; gmAdmin never sees the card.
 */
export default function ShopCheckoutPage() {
    const pick = useMemo(() => pickFromQuery(window.location.search), []);
    const swr = useApi<ShopResp>('/gmadmin/shop');
    const [quote, setQuote] = useState<Quote | null>(null);
    const [pay, setPay] = useState<string>('');
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState<{ poolId: number | null } | null>(null);
    const d = swr.data;
    const product = d?.products.find((p) => p.id === pick.productId);
    const loc = product?.locations.find((l) => l.nodeId === pick.nodeId);
    useEffect(() => {
        if (!pick.productId || !pick.nodeId) return;
        api<Quote>('POST', '/gmadmin/shop/quote', { productId: pick.productId, nodeId: pick.nodeId, options: pick.options, coupon: pick.coupon || undefined })
            .then(setQuote).catch((e) => txToast.error({ title: 'Error', msg: (e as Error).message }));
    }, []);
    const crName = d?.credits?.name ?? 'credits';
    const balance = d?.credits?.balance ?? 0;
    const ways = (d?.pay ?? []).filter((g) => (g.takes === 'credits' ? quote?.credits !== null && quote?.credits !== undefined : quote?.money !== null && quote?.money !== undefined));
    const enough = (g: { takes: string }) => g.takes !== 'credits' || balance >= (quote?.credits ?? 0);
    useEffect(() => { if (!pay && ways.length && quote) setPay((ways.find(enough) ?? ways[0]).id); }, [ways.length, quote]);
    if (!d || !quote) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    if (!product || !loc) return <><BackLink href="/shop">Shop</BackLink><div className="rounded-xl border bg-card p-6 text-sm">That plan isn't for sale any more.</div></>;
    const way = ways.find((g) => g.id === pay);
    const amount = way?.takes === 'credits' ? quote.creditsText : quote.moneyText;
    const what = quote.lines.map((l) => l.what).join(' + ');
    const free = (quote.money ?? 0) === 0 && (quote.credits ?? 0) === 0 && quote.money !== null;
    const buy = async () => {
        setBusy(true);
        try {
            const out = await api<{ done?: boolean, poolId?: number | null, redirect?: string }>('POST', '/gmadmin/shop/checkout', {
                productId: product.id, nodeId: loc.nodeId, options: pick.options, coupon: pick.coupon || undefined, pay: free ? 'free' : pay,
            });
            if (out.redirect) { window.location.href = out.redirect; return; }
            setDone({ poolId: out.poolId ?? null });
            swr.mutate();
        } catch (error) {
            txToast.error({ title: 'It wasn\'t paid', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    if (done) return <div className="flex flex-col gap-4">
        <PageHeading title="Paid" sub={what} />
        <div className="rounded-xl border border-green-900 bg-zinc-900 p-4 flex flex-col gap-1.5" data-testid="paid">
            <b className="text-sm text-green-300">After paying</b>
            <span className="text-sm">Your {loc.name} pool is ready. <Link href="/servers/new" className="text-blue-300 hover:underline">Add a server to it</Link></span>
        </div>
    </div>;
    return <div className="flex flex-col gap-4">
        <BackLink href={`/shop${pickToQuery({ productId: product.id, nodeId: loc.nodeId, options: pick.options ?? {}, coupon: pick.coupon ?? '' })}`}>Shop</BackLink>
        <PageHeading title="Pay" sub={what} />
        {!free && (
            <Section title="How you pay">
                <div className="flex flex-col gap-2">
                    {ways.map((g) => g.takes === 'credits' ? (
                        <div key={g.id} className="flex flex-col gap-1.5">
                            <div className={!enough(g) ? 'opacity-60' : ''}>
                                <RadioCard name="pay" checked={pay === g.id} onChange={() => enough(g) && setPay(g.id)}
                                    title={`${g.name} · ${quote.creditsText}`}
                                    hint={enough(g) ? `You have ${creditsText(balance, crName)}; ${creditsText(balance - (quote.credits ?? 0), crName)} are left after. It renews from the wallet every ${periodNoun(product.period)}.` : `You have ${creditsText(balance, crName)}: not enough.`} />
                            </div>
                            {!enough(g) && d.credits?.packs.length ? <div><Button variant="outline" size="sm" asChild><Link href="/shop/credits">Buy {crName}</Link></Button></div> : null}
                        </div>
                    ) : (
                        <RadioCard key={g.id} name="pay" checked={pay === g.id} onChange={() => setPay(g.id)} title={`${g.name} · ${quote.moneyText}`} />
                    ))}
                </div>
                <Note>With {crName} it's paid at once. With a card or PayPal you pay on their own page and come back here; gmAdmin never sees your card.</Note>
            </Section>
        )}
        <Section title="Summary">
            <div className="text-sm flex justify-between"><span>{eachPeriod(product.period)}, from today</span><b>{free ? 'Free' : amount}</b></div>
            <div className="text-xs text-muted-foreground">It renews {perPeriod(product.period)} from today. Cancel any time; it runs to the end of what you paid.</div>
        </Section>
        <div><Button disabled={busy || (!free && (!way || !enough(way)))} onClick={buy}>{busy ? 'Paying…' : free ? 'Get it' : `Pay ${amount}`}</Button></div>
    </div>;
}
