import { useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Loader2Icon, PlugIcon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { Note, PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { cn } from '@/lib/utils';
import { gbText, priceOr, type Product } from '@/pages/shop/shopApi';

type Settings = { on: boolean, currency: string, credits: { on: boolean, name: string, renew: boolean }, packs: { credits: number, price: number }[], pauseAfterDays: number, deleteAfterDays: number };
type PayInfo = {
    stripe: { on: boolean, tax: boolean, portal: boolean, keySet: boolean, webhookSet: boolean, webhookUrl: string };
    paypal: { on: boolean, sandbox: boolean, clientId: string, secretSet: boolean, webhookId: string, webhookUrl: string };
};
type ShopOut = { settings: Settings, pay: PayInfo, gateways: { id: string, name: string, from: string, takes: string, ready: boolean }[], products: Product[], nodes: { id: number, name: string }[] };
const CURRENCIES = ['EUR', 'USD', 'GBP', 'DKK', 'SEK', 'NOK', 'CHF', 'PLN', 'CAD', 'AUD', 'NZD', 'JPY', 'BRL', 'CZK', 'HUF'];
const day = (t: number | null) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '—');
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';

const TABS = [['/host/shop', 'Products'], ['/host/shop/orders', 'Orders'], ['/host/shop/coupons', 'Coupons'], ['/host/shop/pay', 'Ways to pay']] as const;
function Tabs({ on }: { on: string }) {
    return (
        <div role="tablist" aria-label="Shop" className="flex gap-1 flex-wrap border-b">
            {TABS.map(([href, label]) => (
                <Link key={href} href={href} role="tab" aria-selected={href === on} className={cn('px-3.5 py-2.5 text-sm', href === on ? 'border-b-2 border-amber-300 text-white font-semibold' : 'text-muted-foreground')}>{label}</Link>
            ))}
        </div>
    );
}
const ON = (t = 'On') => <Tag tone="green">{t}</Tag>;

function Products({ d }: { d: ShopOut }) {
    const cur = d.settings.currency;
    const cr = d.settings.credits.on ? d.settings.credits.name : 'credits';
    const ways = d.gateways.filter((g) => g.ready).map((g) => g.name);
    return <>
        <div className="rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap">
            <span className="text-sm flex-1 min-w-[240px]">
                {!d.settings.on ? <>The shop is <b>closed</b>: nobody can buy. Open it in Ways to pay.</>
                    : ways.length ? <>Taking payments with {ways.map((w, i) => <span key={w}>{i ? (i === ways.length - 1 ? ' and ' : ', ') : ''}<b>{w}</b></span>)} · prices in {cur}{d.pay.stripe.on && d.pay.stripe.tax ? ' · taxes by Stripe Tax' : ''}</>
                        : <>No way to pay is set up yet, so nothing can be bought.</>}
            </span>
            <Button variant="outline" asChild><Link href="/host/shop/pay">Ways to pay</Link></Button>
            <Button variant="outline" asChild><Link href="/shop">See the shop</Link></Button>
        </div>
        <Section title="Products">
            {!d.products.length ? <p className="text-sm text-muted-foreground m-0">No products yet. A product is a pool plan: its size, what it can run, and a price per location.</p> : (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>Product</th><th>Kind</th><th>Includes</th><th>From</th><th>Locations</th><th>Active</th><th /></tr></thead>
                        <tbody>{d.products.map((p) => (
                            <tr key={p.id} data-product={p.name}>
                                <td><b>{p.name}</b>{!p.public && <> <Tag>Hidden</Tag></>}</td>
                                <td>Pool plan{p.runs?.only?.length || p.runs?.kind !== 'both' ? <> · <Tag>{p.runsText}</Tag></> : null}{p.recipe ? <> · <Tag tone="blue">Comes set up</Tag></> : null}</td>
                                <td>{[gbText(p.size.memory), gbText(p.size.disk), p.size.servers !== null ? `${p.size.servers} servers` : null, p.size.ports !== null ? `${p.size.ports} ports` : null].filter(Boolean).join(' · ')}</td>
                                <td>{priceOr(p.from, p.fromCredits, cur, cr)}</td>
                                <td>{p.locations.filter((l) => l.sold).length}</td>
                                <td>{p.active}</td>
                                <td><Button variant="outline" size="sm" asChild><Link href={`/host/shop/products/${p.id}`}>Edit</Link></Button></td>
                            </tr>
                        ))}</tbody>
                    </table>
                </StackTable>
            )}
            <Note>A pool plan makes a pool. Extensions can add other kinds; they're sold with the same checkout.</Note>
        </Section>
    </>;
}

function Orders({ d }: { d: ShopOut }) {
    const [q, setQ] = useState('');
    const [status, setStatus] = useState('');
    const swr = useApi<{ orders: any[], subs: any[] }>(`/hosting/shop/orders${status ? `?status=${status}` : ''}`);
    const confirm = useOpenConfirmDialog();
    const act = async (path: string, ok: string) => {
        try { await api('POST', path, {}); txToast.success(ok); swr.mutate(); } catch (e) { txToast.error({ title: 'Error', msg: (e as Error).message }); }
    };
    const match = (t: string) => !q || t.toLowerCase().includes(q.toLowerCase());
    const orders = (swr.data?.orders ?? []).filter((o) => match(`#${o.id} ${o.user} ${o.what}`));
    const subs = (swr.data?.subs ?? []).filter((s) => match(`${s.user} ${s.pool?.label ?? ''} ${s.product?.name ?? ''}`));
    void d;
    return <>
        <div className="flex gap-2 flex-wrap">
            <input aria-label="Search" placeholder="Search account or order" value={q} onChange={(e) => setQ(e.target.value)} className={cn(inputCls, 'max-w-[280px]')} />
            <select aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
                <option value="">All</option><option value="paid">Paid</option><option value="failed">Failed</option><option value="refunded">Refunded</option><option value="waiting">Not paid</option>
            </select>
        </div>
        <Section title="Orders">
            {!swr.data ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" /> : !orders.length ? <p className="text-sm text-muted-foreground m-0">None.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>Order</th><th>Account</th><th>What</th><th>Amount</th><th>Paid with</th><th /><th /></tr></thead>
                    <tbody>{orders.map((o) => (
                        <tr key={o.id}><td>#{o.id} · {day(o.at)}</td><td>{o.user}</td><td>{o.what}</td><td>{o.amountText}</td><td>{o.payName}</td>
                            <td>{o.status === 'paid' ? ON('Paid') : o.status === 'failed' ? <span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-red-950 text-red-300">Failed</span> : <Tag>{o.status === 'refunded' ? 'Refunded' : 'Not paid'}</Tag>}</td>
                            <td>{o.canRefund && <Button variant="outline" size="sm" onClick={() => confirm({ title: `Refund order #${o.id}?`, message: `${o.amountText} goes back to ${o.user} (${o.payName}).`, confirmBtnVariant: 'destructive', onConfirm: () => act(`/hosting/shop/orders/${o.id}/refund`, 'Refunded.') })}>Refund</Button>}</td></tr>
                    ))}</tbody>
                </table></StackTable>
            )}
        </Section>
        <Section title="Plans that renew">
            {!subs.length ? <p className="text-sm text-muted-foreground m-0">None.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>Account</th><th>Pool</th><th>Plan</th><th>Each period</th><th>Renews</th><th /><th /></tr></thead>
                    <tbody>{subs.map((s) => (
                        <tr key={s.id}><td>{s.user}</td><td>{s.pool?.label ?? '—'}</td><td>{s.product?.name}{s.options.length ? ` + ${s.options.join(', ')}` : ''}</td><td>{s.priceText}</td>
                            <td>{s.status === 'active' ? day(s.paidUntil) : '—'}</td>
                            <td>{s.status === 'active' ? ON('Active') : s.status === 'failed' ? <span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-red-950 text-red-300">Payment failed</span> : <Tag>Cancelled: ends {day(s.paidUntil)}</Tag>}</td>
                            <td>{s.status !== 'cancelled' && <Button variant="outline" size="sm" onClick={() => confirm({ title: `Cancel ${s.user}'s plan?`, message: 'It runs to the end of what was paid, then the pool ends.', confirmBtnVariant: 'destructive', onConfirm: () => act(`/hosting/shop/subs/${s.id}/cancel`, 'Cancelled.') })}>Cancel</Button>}</td></tr>
                    ))}</tbody>
                </table></StackTable>
            )}
            <Note>Refunds and cancelling go through Stripe or PayPal; the pool follows by itself.</Note>
        </Section>
    </>;
}

function Coupons({ d }: { d: ShopOut }) {
    const swr = useApi<{ coupons: any[] }>('/hosting/shop/coupons');
    const [c, setC] = useState({ code: '', off: '', lasts: 'once', most: '', ends: '', productId: '' });
    const save = async () => {
        const pct = c.off.includes('%');
        const n = Number(c.off.replace(/[^\d.,]/g, '').replace(',', '.'));
        try {
            await api('POST', '/hosting/shop/coupons', {
                code: c.code, percent: pct ? n : undefined, amount: pct ? undefined : Math.round(n * 100), lasts: c.lasts,
                most: c.most ? Number(c.most) : undefined, endsAt: c.ends ? new Date(c.ends).getTime() : undefined, productId: c.productId ? Number(c.productId) : undefined,
            });
            txToast.success('Coupon made.');
            setC({ code: '', off: '', lasts: 'once', most: '', ends: '', productId: '' });
            swr.mutate();
        } catch (e) { txToast.error({ title: 'Error', msg: (e as Error).message }); }
    };
    const stop = async (id: number) => { await api('DELETE', `/hosting/shop/coupons/${id}`); swr.mutate(); };
    const lasts: Record<string, string> = { once: 'Once', months3: 'First 3 months', forever: 'Every month' };
    return <>
        <Section title="Coupons">
            {!swr.data?.coupons.length ? <p className="text-sm text-muted-foreground m-0">None yet.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>Code</th><th>Off</th><th>How long</th><th>Used</th><th>Ends</th><th /></tr></thead>
                    <tbody>{swr.data.coupons.map((x) => (
                        <tr key={x.id} className={x.active ? '' : 'opacity-60'}><td><code>{x.code}</code></td><td>{x.offText}</td><td>{lasts[x.lasts] ?? x.lasts}</td><td>{x.used}{x.most ? ` of ${x.most}` : ''}</td><td>{day(x.ends_at)}</td>
                            <td>{x.active ? <Button variant="outline" size="sm" onClick={() => stop(x.id)}>Stop</Button> : <Tag>Stopped</Tag>}</td></tr>
                    ))}</tbody>
                </table></StackTable>
            )}
        </Section>
        <Section title="New coupon">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                <label className="flex flex-col gap-1 text-sm">Code<input value={c.code} onChange={(e) => setC({ ...c, code: e.target.value.toUpperCase() })} className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Off<input value={c.off} placeholder="10 %" onChange={(e) => setC({ ...c, off: e.target.value })} className={inputCls} /><span className="text-xs text-muted-foreground">A percentage (10 %) or an amount (5).</span></label>
                <label className="flex flex-col gap-1 text-sm">How long<select value={c.lasts} onChange={(e) => setC({ ...c, lasts: e.target.value })} className={inputCls}><option value="once">Once</option><option value="months3">First 3 months</option><option value="forever">Every month</option></select></label>
                <label className="flex flex-col gap-1 text-sm">Most uses<input inputMode="numeric" value={c.most} onChange={(e) => setC({ ...c, most: e.target.value.replace(/\D/g, '') })} className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Ends<input type="date" value={c.ends} onChange={(e) => setC({ ...c, ends: e.target.value })} className={inputCls} /></label>
                <label className="flex flex-col gap-1 text-sm">Only for<select value={c.productId} onChange={(e) => setC({ ...c, productId: e.target.value })} className={inputCls}><option value="">Every product</option>{d.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            </div>
            <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={!c.code || !c.off} onClick={save}>Make coupon</Button></div>
        </Section>
    </>;
}

function Pay({ d, onSaved }: { d: ShopOut, onSaved: () => void }) {
    const [s, setS] = useState(d.settings);
    const [stripe, setStripe] = useState({ ...d.pay.stripe, key: '', webhookSecret: '' });
    const [paypal, setPaypal] = useState({ ...d.pay.paypal, secret: '' });
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const unmatched = useApi<{ payments: any[] }>('/hosting/shop/unmatched');
    useEffect(() => { setS(d.settings); }, [d.settings]);
    const save = async (what: 'settings' | 'pay', body: any, ok = 'Saved.') => {
        setBusy(true);
        try { await api('PUT', `/hosting/shop/${what}`, body); txToast.success(ok); onSaved(); } catch (e) { txToast.error({ title: 'Couldn\'t save', msg: (e as Error).message }); } finally { setBusy(false); }
    };
    const cur = s.currency;
    return <>
        <Section title="The shop">
            <CheckRow checked={s.on} onChange={(v) => save('settings', { on: v }, v ? 'The shop is open.' : 'The shop is closed.')} title="The shop is open" hint="Closed: nobody can buy; plans that renew keep renewing." />
            <label className="flex flex-col gap-1 text-sm max-w-[220px]">Currency
                <select value={s.currency} onChange={(e) => save('settings', { currency: e.target.value })} className={inputCls}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
            </label>
        </Section>
        <Section title="Ways to pay">
            <StackTable><table className="w-full text-sm">
                <thead><tr><th>Way to pay</th><th>From</th><th /><th /></tr></thead>
                <tbody>
                    <tr><td><b>Credits wallet</b><div className="text-xs text-muted-foreground">Each account's balance of {s.credits.name}</div></td><td>Built in</td><td>{s.credits.on ? ON() : <Tag>Off</Tag>}</td><td><Button variant="outline" size="sm" onClick={() => setOpen(open === 'credits' ? null : 'credits')}>Settings</Button></td></tr>
                    <tr><td><b>Stripe</b><div className="text-xs text-muted-foreground">Cards, Apple Pay, Google Pay, MobilePay and more</div></td><td>Built in</td><td>{d.pay.stripe.on ? ON('Connected') : <Tag>Off</Tag>}</td><td><Button variant="outline" size="sm" onClick={() => setOpen(open === 'stripe' ? null : 'stripe')}>Settings</Button></td></tr>
                    <tr><td><b>PayPal</b></td><td>Built in</td><td>{d.pay.paypal.on ? ON('Connected') : <Tag>Off</Tag>}</td><td><Button variant="outline" size="sm" onClick={() => setOpen(open === 'paypal' ? null : 'paypal')}>Settings</Button></td></tr>
                    {d.gateways.filter((g) => g.from === 'extension').map((g) => (
                        <tr key={g.id}><td><b>{g.name}</b></td><td><span className="text-xs font-semibold px-2.5 py-[3px] rounded-full bg-purple-950 text-purple-300">extension</span></td><td>{g.ready ? ON() : <Tag>Off</Tag>}</td><td><Button variant="outline" size="sm" asChild><Link href="/host/extensions">Settings</Link></Button></td></tr>
                    ))}
                </tbody>
            </table></StackTable>
            <Button variant="outline" className="self-start" asChild><Link href="/host/extensions"><PlugIcon className="size-4 mr-2" />More ways to pay from Extensions</Link></Button>
        </Section>
        {open === 'credits' && (
            <Section title="Credits wallet">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <label className="flex flex-col gap-1 text-sm">What they're called<input value={s.credits.name} onChange={(e) => setS({ ...s, credits: { ...s.credits, name: e.target.value } })} className={inputCls} /></label>
                    <label className="flex flex-col gap-1 text-sm">Turned on<select value={s.credits.on ? 'on' : 'off'} onChange={(e) => setS({ ...s, credits: { ...s.credits, on: e.target.value === 'on' } })} className={inputCls}><option value="off">Off</option><option value="on">On</option></select><span className="text-xs text-muted-foreground">Off by default. Off: no balance, no credit prices, nowhere.</span></label>
                </div>
                <div className="text-sm font-semibold">Packs people can buy</div>
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>Credit pack</th><th>Price</th><th /></tr></thead>
                    <tbody>{s.packs.map((p, i) => (
                        <tr key={i}>
                            <td><input aria-label="Credits" inputMode="numeric" value={p.credits} onChange={(e) => setS({ ...s, packs: s.packs.map((x, j) => (j === i ? { ...x, credits: Number(e.target.value.replace(/\D/g, '')) } : x)) })} className={cn(inputCls, 'w-[110px]')} /> {s.credits.name}</td>
                            <td><input aria-label="Price" value={p.price / 100} onChange={(e) => setS({ ...s, packs: s.packs.map((x, j) => (j === i ? { ...x, price: Math.round(Number(e.target.value.replace(',', '.')) * 100) || 0 } : x)) })} className={cn(inputCls, 'w-[90px]')} /> {cur}</td>
                            <td><Button variant="outline" size="sm" onClick={() => setS({ ...s, packs: s.packs.filter((_, j) => j !== i) })}>Remove</Button></td>
                        </tr>
                    ))}</tbody>
                </table></StackTable>
                <div><Button variant="outline" onClick={() => setS({ ...s, packs: [...s.packs, { credits: 1000, price: 1000 }] })}><PlusIcon className="size-4 mr-2" />Add a pack</Button></div>
                <CheckRow checked={s.credits.renew} onChange={(v) => setS({ ...s, credits: { ...s.credits, renew: v } })} title="Plans paid with credits renew from the wallet" hint="Short? The pool pauses, as with a failed card, until it's paid another way." />
                <Note>A payment is all credits or all money, never half and half. Refunds of credit payments go back to the wallet, never as money. Packs are paid with money, so they get VAT; credits you or extensions give don't.</Note>
                <div><Button disabled={busy} onClick={() => save('settings', { credits: s.credits, packs: s.packs })}>Save</Button></div>
            </Section>
        )}
        {open === 'stripe' && (
            <Section title="Stripe">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                    <label className="flex flex-col gap-1 text-sm">Stripe secret key<input type="password" autoComplete="off" placeholder={d.pay.stripe.keySet ? 'sk_•••• (set)' : 'sk_live_…'} value={stripe.key} onChange={(e) => setStripe({ ...stripe, key: e.target.value })} className={inputCls} /><span className="text-xs text-muted-foreground">From Stripe → Developers → API keys. Kept like a password; never shown again.</span></label>
                    <label className="flex flex-col gap-1 text-sm">Webhook signing secret<input type="password" autoComplete="off" placeholder={d.pay.stripe.webhookSet ? 'whsec_•••• (set)' : 'whsec_…'} value={stripe.webhookSecret} onChange={(e) => setStripe({ ...stripe, webhookSecret: e.target.value })} className={inputCls} /><span className="text-xs text-muted-foreground">Add a webhook in Stripe to <code className="[overflow-wrap:anywhere]">{d.pay.stripe.webhookUrl}</code>.</span></label>
                </div>
                <CheckRow checked={stripe.on} onChange={(v) => setStripe({ ...stripe, on: v })} title="Take payments with Stripe" />
                <CheckRow checked={stripe.tax} onChange={(v) => setStripe({ ...stripe, tax: v })} title="Taxes by Stripe Tax" hint="Stripe works out VAT for each buyer's country." />
                <CheckRow checked={stripe.portal} onChange={(v) => setStripe({ ...stripe, portal: v })} title="Stripe's own page for changing card or cancelling" />
                <div><Button disabled={busy} onClick={() => save('pay', { stripe: { on: stripe.on, tax: stripe.tax, portal: stripe.portal, key: stripe.key || undefined, webhookSecret: stripe.webhookSecret || undefined } }).then(() => setStripe((x) => ({ ...x, key: '', webhookSecret: '' })))}>Save</Button></div>
            </Section>
        )}
        {open === 'paypal' && (
            <Section title="PayPal">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                    <label className="flex flex-col gap-1 text-sm">Client ID<input value={paypal.clientId} onChange={(e) => setPaypal({ ...paypal, clientId: e.target.value })} className={inputCls} /></label>
                    <label className="flex flex-col gap-1 text-sm">Secret<input type="password" autoComplete="off" placeholder={d.pay.paypal.secretSet ? '•••• (set)' : ''} value={paypal.secret} onChange={(e) => setPaypal({ ...paypal, secret: e.target.value })} className={inputCls} /><span className="text-xs text-muted-foreground">From PayPal Developer → Apps & Credentials. Never shown again.</span></label>
                    <label className="flex flex-col gap-1 text-sm">Webhook ID<input value={paypal.webhookId} onChange={(e) => setPaypal({ ...paypal, webhookId: e.target.value })} className={inputCls} /><span className="text-xs text-muted-foreground">Add a webhook in PayPal to <code className="[overflow-wrap:anywhere]">{d.pay.paypal.webhookUrl}</code>.</span></label>
                </div>
                <CheckRow checked={paypal.on} onChange={(v) => setPaypal({ ...paypal, on: v })} title="Take payments with PayPal" />
                <CheckRow checked={paypal.sandbox} onChange={(v) => setPaypal({ ...paypal, sandbox: v })} title="Sandbox (test payments)" />
                <div><Button disabled={busy} onClick={() => save('pay', { paypal: { on: paypal.on, sandbox: paypal.sandbox, clientId: paypal.clientId, secret: paypal.secret || undefined, webhookId: paypal.webhookId } }).then(() => setPaypal((x) => ({ ...x, secret: '' })))}>Save</Button></div>
            </Section>
        )}
        <Section title="Failed payments">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <label className="flex flex-col gap-1 text-sm">When a payment fails, pause the pool after<span className="flex gap-2 items-center"><input inputMode="numeric" value={s.pauseAfterDays} onChange={(e) => setS({ ...s, pauseAfterDays: Number(e.target.value.replace(/\D/g, '')) })} className={cn(inputCls, 'w-[90px]')} />days</span></label>
                <label className="flex flex-col gap-1 text-sm">Delete a paused pool after<span className="flex gap-2 items-center"><input inputMode="numeric" value={s.deleteAfterDays} onChange={(e) => setS({ ...s, deleteAfterDays: Number(e.target.value.replace(/\D/g, '')) })} className={cn(inputCls, 'w-[90px]')} />days</span><span className="text-xs text-muted-foreground">Its owner is emailed before.</span></label>
            </div>
            <div><Button disabled={busy} onClick={() => save('settings', { pauseAfterDays: s.pauseAfterDays, deleteAfterDays: s.deleteAfterDays })}>Save</Button></div>
            <Note>Stripe and PayPal retry the card themselves first and send their own receipts.</Note>
        </Section>
        {!!unmatched.data?.payments.length && <Unmatched list={unmatched.data.payments} onDone={() => unmatched.mutate()} />}
    </>;
}

function Unmatched({ list, onDone }: { list: any[], onDone: () => void }) {
    const [who, setWho] = useState<Record<number, string>>({});
    const act = async (id: number, account?: string) => {
        try { await api('POST', `/hosting/shop/unmatched/${id}`, account ? { account } : {}); txToast.success(account ? 'Given.' : 'Dismissed.'); onDone(); } catch (e) { txToast.error({ title: 'Error', msg: (e as Error).message }); }
    };
    return (
        <Section title="Payments not matched to an account">
            <StackTable><table className="w-full text-sm">
                <thead><tr><th>From</th><th>Paid</th><th>Why</th><th>Give to</th><th /></tr></thead>
                <tbody>{list.map((p) => (
                    <tr key={p.id}><td>{p.from || p.contact || p.source}</td><td>{p.paid}{p.gives?.credits ? ` (${p.gives.credits} credits)` : ''}</td><td>{p.reason}</td>
                        <td><input placeholder="Account name or email" value={who[p.id] ?? ''} onChange={(e) => setWho({ ...who, [p.id]: e.target.value })} className={cn(inputCls, 'w-[200px]')} /></td>
                        <td><div className="flex gap-1.5"><Button size="sm" disabled={!who[p.id]} onClick={() => act(p.id, who[p.id])}>Give</Button><Button size="sm" variant="outline" onClick={() => act(p.id)}>Dismiss</Button></div></td></tr>
                ))}</tbody>
            </table></StackTable>
        </Section>
    );
}

/**
 * Host area → Shop: products (pool plans), orders and plans that renew, coupons, and ways to pay
 */
export default function HostShopPage() {
    const [loc] = useLocation();
    const tab = TABS.find(([href]) => href === loc)?.[0] ?? '/host/shop';
    const swr = useApi<ShopOut>('/hosting/shop');
    const d = swr.data;
    return <div className="flex flex-col gap-4">
        <PageHeading title="Shop" sub={tab === '/host/shop' ? 'Plans people buy. Every pool has one plan; its location and options make one price.' : undefined}
            actions={tab === '/host/shop' ? <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" asChild><Link href="/host/shop/products/new"><PlusIcon className="size-4 mr-2" />New product</Link></Button> : null} />
        <Tabs on={tab} />
        {!d ? <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>
            : tab === '/host/shop/orders' ? <Orders d={d} />
                : tab === '/host/shop/coupons' ? <Coupons d={d} />
                    : tab === '/host/shop/pay' ? <Pay d={d} onSaved={() => swr.mutate()} />
                        : <Products d={d} />}
    </div>;
}
