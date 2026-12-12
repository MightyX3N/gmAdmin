import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { BackLink, Note, PageHeading, Section } from '@/components/gm/bits';
import { RadioCard } from '@/pages/billing/bits';
import { creditsText, type ShopResp } from './shopApi';

/** Buy credits: a pack, paid with money (credits pay for plans in the shop) */
export default function ShopCreditsPage() {
    const swr = useApi<ShopResp>('/gmadmin/shop');
    const [pack, setPack] = useState(0);
    const [pay, setPay] = useState('');
    const [busy, setBusy] = useState(false);
    const d = swr.data;
    const ways = (d?.pay ?? []).filter((g) => g.takes === 'money');
    useEffect(() => { if (!pay && ways[0]) setPay(ways[0].id); }, [ways.length]);
    if (!d) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    const c = d.credits;
    if (!c) return <><BackLink href="/account/plans">Plans & billing</BackLink><div className="rounded-xl border bg-card p-6 text-sm">Credits aren't used here.</div></>;
    const p = c.packs[pack];
    const buy = async () => {
        setBusy(true);
        try {
            const out = await api<{ done?: boolean, redirect?: string }>('POST', '/gmadmin/shop/pack', { pack, pay });
            if (out.redirect) { window.location.href = out.redirect; return; }
            txToast.success('Added to your wallet.');
            swr.mutate();
        } catch (error) {
            txToast.error({ title: 'It wasn\'t paid', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return <div className="flex flex-col gap-4">
        <BackLink href="/account/plans">Plans & billing</BackLink>
        <PageHeading title={`Buy ${c.name}`} sub={<>You have {creditsText(c.balance, c.name)}. {c.name.charAt(0).toUpperCase() + c.name.slice(1)} pay for plans in the shop.</>} />
        {!c.packs.length || !ways.length ? <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">There are no packs to buy right now.</div> : <>
            <Section title="Pack">
                <div className="flex flex-col gap-2">{c.packs.map((x) => <RadioCard key={x.i} name="pk" checked={pack === x.i} onChange={() => setPack(x.i)} title={`${creditsText(x.credits, c.name)} · ${x.priceText}`} />)}</div>
            </Section>
            <Section title="Pay with">
                <div className="flex flex-col gap-2">{ways.map((g) => <RadioCard key={g.id} name="bp" checked={pay === g.id} onChange={() => setPay(g.id)} title={g.name} />)}</div>
            </Section>
            <div><Button disabled={busy || !p || !pay} onClick={buy}>{busy ? 'Paying…' : `Pay ${p?.priceText ?? ''}`}</Button></div>
        </>}
        <Note>{c.name.charAt(0).toUpperCase() + c.name.slice(1)} can't be turned back into money. Ways to get them for free, if the host has any, show here too.</Note>
    </div>;
}
