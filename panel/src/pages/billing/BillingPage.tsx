import { Fragment, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { CircleDollarSignIcon, Loader2Icon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeading, Section, StackTable } from '@/components/gm/bits';
import { useOpenAccountModal } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { Cr, durText, num, PERIOD_ADJ, PERIODS, whenText, type Period, type Prices } from './bits';

export type Sub = {
    id: number, plan: { id: number, name: string, locked: boolean, free: boolean }, period: Period | 'free' | 'host' | 'external', price: number,
    billed: 'exists' | 'running', status: 'active' | 'unpaid', graceEnds: number | null, rule: 'remove' | 'grace' | 'keep', next: number | null,
    paidLeft: number | null, servers: { id: string | null, name: string, state: string }[],
};
type HowToPay = { name: string, url: string, button?: string, steps?: ('email' | 'discord' | 'code')[], note?: string };
export type BillingResp = {
    credits: { paid: number, given: number, total: number }, name: string, rates: Record<string, number>, lastsDays: number | null,
    subs: Sub[], warnings: number[], free: { left: number, total: number, per: string, resetsAt: number, counts: string } | null,
    code: string, email: string | null, history: { at: number, what: string, amount: number }[], onEmpty: { rule: string, graceDays: number },
    payWith: HowToPay[], account: { id: number, username: string, mine: boolean }, others: { id: number, username: string }[],
    plans: { id: number, name: string, prices: Prices, gives: string[], whole: boolean }[], hasEmail: boolean, emailChecked: boolean,
};

const PERIOD_NOUN: Record<Period, string> = { hour: 'hour', day: 'day', week: 'week', month: 'month', year: 'year' };
const subName = (s: Sub) => s.servers.length === 1 ? s.servers[0].name : s.servers.length ? `${s.plan.name} · ${s.servers.length} servers` : `${s.plan.name} (no server yet)`;
export const planText = (s: Sub) => s.period === 'free' ? s.plan.name : s.period === 'host' ? `${s.plan.name} · from the host` : s.period === 'external' ? `${s.plan.name} · paid elsewhere`
    : `${s.plan.name} · ${PERIOD_ADJ[s.period].toLowerCase()}`;
export const costText = (s: Sub, name: string, free: BillingResp['free']) => {
    if (s.period === 'free') return free ? `${durText(free.total)} a ${free.per}${free.counts === 'running' ? ' while running' : ''}` : 'Free';
    if (s.period === 'host') return 'Nothing';
    if (s.period === 'external') return 'Paid elsewhere';
    return `${num(s.price)} ${name} / ${PERIOD_NOUN[s.period]}${s.billed === 'running' ? ', only while running' : s.period === 'hour' || s.period === 'day' ? ', while it exists' : ''}`;
};
const dayText = (ts: number) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const histWhen = (ts: number) => {
    const d = new Date(ts);
    if (d.toDateString() === new Date().toDateString()) return `Today ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
    return d.toLocaleDateString(undefined, { weekday: Date.now() - ts < 6 * 86_400_000 ? 'short' : undefined, day: 'numeric', month: 'short' });
};
const ratePerUnit = (rates: Record<string, number>, name: string) => {
    const [cur, rate] = Object.entries(rates)[0] ?? [];
    if (!cur) return null;
    return `${num(rate)} ${name} for every ${(1).toLocaleString(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 })}`;
};

function ChangePlan({ sub, data, onDone }: { sub: Sub, data: BillingResp, onDone: () => void }) {
    const [planId, setPlanId] = useState(String(sub.plan.free ? data.plans[0]?.id ?? '' : sub.plan.id));
    const plan = data.plans.find((p) => String(p.id) === planId);
    const offered = PERIODS.filter((p) => plan?.prices[p] !== undefined);
    const [period, setPeriod] = useState<Period>(PERIODS.includes(sub.period as Period) ? sub.period as Period : 'month');
    const per = offered.includes(period) ? period : offered[0];
    const save = async () => {
        if (!plan || !per) return;
        if (await act('POST', '/gmadmin/billing/change', { subscriptionId: sub.id, planId: plan.id, period: per }, `Now on ${plan.name}.`)) onDone();
    };
    return (
        <div className="flex gap-2 flex-wrap items-end">
            <label className="flex flex-col gap-1 text-sm">Plan
                <select className="h-9 rounded-md border bg-background px-2" value={planId} onChange={(e) => setPlanId(e.target.value)}>
                    {data.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select></label>
            <label className="flex flex-col gap-1 text-sm">Pay
                <select className="h-9 rounded-md border bg-background px-2" value={per ?? ''} onChange={(e) => setPeriod(e.target.value as Period)}>
                    {offered.map((p) => <option key={p} value={p}>{PERIOD_ADJ[p]} · {num(plan!.prices[p]!)} {data.name}</option>)}
                </select></label>
            <Button size="sm" className="h-9" disabled={!per} onClick={save}>Change</Button>
            <Button size="sm" variant="outline" className="h-9" onClick={onDone}>Cancel</Button>
            <span className="text-xs text-muted-foreground basis-full">The new plan is paid now; what's left of the old one comes back as {data.name}.</span>
        </div>
    );
}

/**
 * Credits & billing (top right menu): credits, what they pay for, and how to get more
 */
export default function BillingPage() {
    const search = useSearch();
    const owner = new URLSearchParams(search).get('owner');
    const swr = useApi<BillingResp>(`/gmadmin/billing${owner ? `?owner=${owner}` : ''}`, { refreshInterval: 30_000 });
    //?change=<plan id>: a server's Settings → Change plan opens that plan's change row
    const [changing, setChanging] = useState<number | null>(() => Number(new URLSearchParams(search).get('change')) || null);
    const openAccount = useOpenAccountModal();
    const d = swr.data;
    if (swr.error) return <><PageHeading title="Credits & billing" /><div className="text-sm text-destructive-inline">{(swr.error as Error).message}</div></>;
    if (!d) return <><PageHeading title="Credits & billing" sub="Your credits, what they pay for, and how to get more." />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div></>;

    const next = d.subs.filter((s) => s.next && PERIODS.includes(s.period as Period) && s.billed === 'exists' && s.status === 'active').sort((a, b) => a.next! - b.next!)[0];
    const warns = d.subs.filter((s) => d.warnings.includes(s.id));
    const rate = ratePerUnit(d.rates, d.name);
    const resetText = d.free ? (d.free.per === 'day' ? 'resets at midnight' : `resets ${dayText(d.free.resetsAt)}`) : '';

    return <>
        <PageHeading
            title="Credits & billing"
            sub={d.account.mine ? 'Your credits, what they pay for, and how to get more.' : `${d.account.username}'s credits and what they pay for (shared with you).`}
            actions={d.others.length ? (
                <select aria-label="Whose billing" className="h-10 rounded-md border bg-background px-3 text-sm" value={owner ?? ''}
                    onChange={(e) => navigate(e.target.value ? `/account/billing?owner=${e.target.value}` : '/account/billing')}>
                    <option value="">Mine</option>
                    {d.others.map((o) => <option key={o.id} value={o.id}>{o.username}</option>)}
                </select>
            ) : undefined}
        />
        <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
            <div className="rounded-xl border bg-card p-4">
                <div className="text-sm text-muted-foreground">{d.name[0].toUpperCase() + d.name.slice(1)}</div>
                <div className="text-[28px] font-bold mt-1"><Cr n={d.credits.total} className="gap-1.5 [&>svg]:size-6" /></div>
                <div className="text-xs text-muted-foreground">{d.lastsDays !== null ? `Lasts about ${d.lastsDays} day${d.lastsDays === 1 ? '' : 's'} at your current plans` : 'Nothing to pay for right now'}</div>
            </div>
            {d.free && (
                <div className="rounded-xl border bg-card p-4">
                    <div className="text-sm text-muted-foreground">Free time {d.free.per === 'day' ? 'today' : `this ${d.free.per}`}</div>
                    <div className="text-[28px] font-bold mt-1">{durText(d.free.left)}</div>
                    <div className="text-xs text-muted-foreground">of {durText(d.free.total)} · {resetText}</div>
                </div>
            )}
            <div className="rounded-xl border bg-card p-4">
                <div className="text-sm text-muted-foreground">Next charge</div>
                <div className="text-[28px] font-bold mt-1">{next ? <Cr n={next.price} className="gap-1.5 [&>svg]:size-6" /> : '—'}</div>
                <div className="text-xs text-muted-foreground">{next ? `${subName(next)} · ${PERIOD_ADJ[next.period as Period].toLowerCase()} · ${whenText(next.next)}` : 'Nothing coming up'}</div>
            </div>
        </div>
        {warns.map((s) => (
            <div key={s.id} className="rounded-xl border border-amber-800 bg-amber-950/60 p-4 flex gap-3 items-center flex-wrap" role="alert">
                <TriangleAlertIcon className="size-5 text-amber-300 shrink-0" />
                <div className="flex-1 min-w-[220px] text-sm">
                    {s.status === 'unpaid'
                        ? <><b>{subName(s)} isn't paid.</b> {s.rule === 'grace' && s.graceEnds ? `It's stopped, and it's removed on ${dayText(s.graceEnds)} unless there are enough ${d.name} by then.` : s.rule === 'keep' ? `It can't start until there are enough ${d.name}.` : ''}</>
                        : <><b>{subName(s)} renews {whenText(s.next)} for {num(s.price)} {d.name}.</b> If there aren't enough {d.name} then, it stops{s.rule === 'grace' ? `, and it's removed after ${d.onEmpty.graceDays} days` : s.rule === 'remove' ? ' and is removed' : ''}.</>}
                </div>
            </div>
        ))}
        {d.account.mine && (
            <Section title={`Get ${d.name}`}>
                {d.payWith.length ? d.payWith.map((p) => (
                    <div key={p.name} className="flex flex-col gap-3">
                        <p className="text-sm m-0">Pay on {p.name} and the {d.name} show up here by themselves{rate ? <>: <b>{rate}</b></> : null}.</p>
                        <ol className="text-sm m-0 pl-5 flex flex-col gap-1.5">
                            {(p.steps?.includes('email') || p.steps?.includes('discord')) && <li>
                                {p.steps.includes('email') ? <>Use the same email on {p.name} as here: {d.email ? <b>{d.email}</b> : <button type="button" className="underline" onClick={() => openAccount('email')}>add your email</button>}.</> : null}
                                {p.steps.includes('discord') ? <> {p.steps.includes('email') ? 'Or link' : 'Link'} Discord to both.</> : null}
                            </li>}
                            {p.steps?.includes('code') && <li>If you pay with another email, write your code in the {p.name} message: <code className="text-[13px] bg-secondary rounded px-1.5 py-0.5">{d.code}</code></li>}
                        </ol>
                        <div className="flex gap-2 flex-wrap">
                            <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white">
                                <CircleDollarSignIcon className="size-4 mr-2" />{p.button ?? `Pay on ${p.name}`}
                            </a>
                            {p.steps?.includes('discord') && <Button variant="outline" onClick={() => openAccount('identifiers')}>Link Discord</Button>}
                        </div>
                        {p.note && <p className="text-xs text-muted-foreground m-0">{p.note}</p>}
                    </div>
                )) : <div className="text-sm text-muted-foreground">Ask the host how to get {d.name}. Your code for payments: <code className="text-[13px] bg-secondary rounded px-1.5 py-0.5">{d.code}</code></div>}
            </Section>
        )}
        <Section title="What you pay for">
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Server</th><th>Plan</th><th>Costs</th><th>Next</th><th></th></tr></thead>
                    <tbody>
                        {d.subs.map((s) => <Fragment key={s.id}>
                            <tr className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-sub={s.id}>
                                <td className="font-semibold">{subName(s)}</td>
                                <td>{planText(s)}</td>
                                <td>{costText(s, d.name, d.free)}</td>
                                <td>{s.status === 'unpaid' ? <span className="text-amber-300">Not paid</span> : s.billed === 'running' && s.paidLeft !== null ? `${durText(s.paidLeft)} of running left` : whenText(s.next)}</td>
                                <td className="text-right">{d.account.mine && d.plans.length > 0 && s.period !== 'host' && s.period !== 'external' && <Button size="sm" variant="outline" className="h-9" onClick={() => setChanging(changing === s.id ? null : s.id)}>Change</Button>}</td>
                            </tr>
                            {changing === s.id && <tr><td colSpan={5} className="pb-3"><ChangePlan sub={s} data={d} onDone={() => { setChanging(null); swr.mutate(); }} /></td></tr>}
                        </Fragment>)}
                        {!d.subs.length && <tr><td colSpan={5} className="py-3 text-muted-foreground">Nothing yet. <Link href="/servers/new" className="underline">Add a server</Link> to pick a plan.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
        </Section>
        <Section title="History">
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>When</th><th>What</th><th className="text-right">{d.name[0].toUpperCase() + d.name.slice(1)}</th></tr></thead>
                    <tbody>
                        {d.history.map((h, i) => (
                            <tr key={i} className="border-t [&>td]:py-2.5 [&>td]:pr-4">
                                <td className="text-muted-foreground whitespace-nowrap">{histWhen(h.at)}</td>
                                <td>{h.what}</td>
                                <td className={`text-right font-semibold ${h.amount > 0 ? 'text-green-300' : ''}`}>{h.amount > 0 ? '+' : '−'}{num(Math.abs(h.amount))}</td>
                            </tr>
                        ))}
                        {!d.history.length && <tr><td colSpan={3} className="py-3 text-muted-foreground">Nothing yet.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
        </Section>
    </>;
}
