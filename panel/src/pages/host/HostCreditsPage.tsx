import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon, PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, Tag, StackTable } from '@/components/gm/bits';
import { useOpenPromptDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { Cr, RadioCard, SelectField, rateText } from '@/pages/billing/bits';

type CreditSettings = { name: string, currency: string, rates: Record<string, number>, otherCurrencies: 'unmatched' | 'convert', onEmpty: 'remove' | 'grace' | 'keep', graceDays: number, warnDays: number };
type Unmatched = { id: number, source: string, from: string, contact: string, paid: string, reason: string, at: number, gives: { credits?: number, planId?: number } };
type Schedule = { id: number, target: string, who: string, amount: number, every: string, next: number | null };
type ExtPage = { pluginId: string, name: string, description: string, pageId: string, title: string, url: string };
type CreditsResp = {
    settings: CreditSettings, unmatched: Unmatched[], schedules: Schedule[], extensions: ExtPage[],
    plans: { id: number, name: string }[], accounts: { id: number, username: string }[],
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ord = (n: number) => `${n}${[, 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;
const everyText = (e: string) => {
    const [k, a] = e.split(':');
    if (k === 'once') return 'Once';
    if (k === 'day') return 'Every day';
    if (k === 'week') return `Every ${DAYS[Number(a)]}`;
    return `${ord(Number(a))} of every month`;
};
const dateText = (ts: number | null) => ts ? new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) : '—';
const whenText = (ts: number) => {
    const d = new Date(ts);
    const today = new Date();
    const yday = new Date(Date.now() - 86_400_000);
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return `Today ${time}`;
    if (d.toDateString() === yday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** An extension's settings page, inside this page (it says how tall it is) */
function ExtensionFrame({ page }: { page: ExtPage }) {
    const ref = useRef<HTMLIFrameElement>(null);
    const [height, setHeight] = useState(480);
    useEffect(() => {
        const onMsg = (e: MessageEvent) => {
            if (e.source === ref.current?.contentWindow && typeof e.data?.gmAdminPluginHeight === 'number') setHeight(Math.max(120, Math.ceil(e.data.gmAdminPluginHeight) + 4));
        };
        window.addEventListener('message', onMsg);
        return () => window.removeEventListener('message', onMsg);
    }, []);
    return <iframe ref={ref} src={page.url} title={`${page.name} settings`} className="w-full border-0 bg-transparent" style={{ height }} />;
}

type ScheduleDraft = { id: number | null, target: string, amount: string, kind: 'once' | 'day' | 'week' | 'month', dow: string, date: string };

function ScheduleForm({ draft, setDraft, data, onDone }: { draft: ScheduleDraft, setDraft: (d: ScheduleDraft) => void, data: CreditsResp, onDone: () => void }) {
    const set = (p: Partial<ScheduleDraft>) => setDraft({ ...draft, ...p });
    const save = async () => {
        const every = draft.kind === 'week' ? `week:${draft.dow}` : draft.kind === 'month' ? `month:${draft.date}` : draft.kind;
        const b = { target: draft.target, amount: Number(draft.amount.replace(/[\s,]/g, '')), every };
        const ok = draft.id ? await act('PUT', `/hosting/credits/schedules/${draft.id}`, b, 'Saved.') : await act('POST', '/hosting/credits/schedules', b, 'Added.');
        if (ok) onDone();
    };
    const remove = async () => { if (await act('DELETE', `/hosting/credits/schedules/${draft.id}`, undefined, 'Removed.')) onDone(); };
    const targets = [{ value: 'all', label: 'Every account' },
        ...data.plans.map((p) => ({ value: `plan:${p.id}`, label: `Accounts on ${p.name}` })),
        ...data.accounts.map((a) => ({ value: `user:${a.id}`, label: a.username }))];
    return (
        <div className="rounded-xl border p-3 flex flex-col gap-3">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                <SelectField id="sc-who" label="Who" value={draft.target} onChange={(v) => set({ target: v })} options={targets} />
                <div className="flex flex-col gap-1.5"><label htmlFor="sc-amount" className="text-sm font-medium">Credits</label><Input id="sc-amount" inputMode="numeric" value={draft.amount} onChange={(e) => set({ amount: e.target.value })} /></div>
                <SelectField id="sc-when" label="When" value={draft.kind} onChange={(v) => set({ kind: v })}
                    options={[{ value: 'once', label: 'Once (now)' }, { value: 'day', label: 'Every day' }, { value: 'week', label: 'Every week' }, { value: 'month', label: 'Every month' }]} />
                {draft.kind === 'week' && <SelectField id="sc-dow" label="On" value={draft.dow} onChange={(v) => set({ dow: v })} options={DAYS.map((d, i) => ({ value: String(i), label: d }))} />}
                {draft.kind === 'month' && <SelectField id="sc-date" label="On the" value={draft.date} onChange={(v) => set({ date: v })}
                    options={Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: ord(i + 1) }))} />}
            </div>
            <div className="flex gap-2 flex-wrap">
                <Button onClick={save}>{draft.id ? 'Save' : 'Add'}</Button>
                <Button variant="outline" onClick={onDone}>Cancel</Button>
                {draft.id && <Button variant="outline" className="ml-auto text-destructive-inline" onClick={remove}>Remove</Button>}
            </div>
        </div>
    );
}

/**
 * Host area > Credits & payments: what credits are worth, what happens when they run out, credits on a schedule,
 * payments that couldn't be matched, and payment extensions' settings
 */
/** Every currency the browser knows, by its name in the person's language */
const currencyOptions = () => {
    const names = new Intl.DisplayNames(undefined, { type: 'currency' });
    return (Intl as any).supportedValuesOf('currency').map((code: string) => ({ code, label: `${names.of(code) ?? code} (${code})` }))
        .sort((a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label)) as { code: string, label: string }[];
};
/** "1 kr.", "€1", "$1" */
const oneOf = (cur: string) => (1).toLocaleString(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0, minimumFractionDigits: 0 });

export default function HostCreditsPage() {
    const swr = useApi<CreditsResp>('/hosting/credits');
    const [s, setS] = useState<CreditSettings | null>(null);
    const [rate, setRate] = useState('');
    const [schedule, setSchedule] = useState<ScheduleDraft | null>(null);
    const [giving, setGiving] = useState<{ id: number, userId: string, credits: string } | null>(null);
    const openPrompt = useOpenPromptDialog();
    const data = swr.data;
    useEffect(() => {
        if (!data) return;
        setS(data.settings);
        setRate(String(data.settings.rates[data.settings.currency] ?? ''));
    }, [data?.settings]);

    if (!data || !s) return <>
        <PageHeading title="Credits & payments" sub="Credits are what plans are paid with. Payment extensions turn real money into credits." />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
    </>;
    const set = (p: Partial<CreditSettings>) => setS({ ...s, ...p });
    const save = async () => {
        const { rates: _old, ...rest } = s;
        if (await act('PUT', '/hosting/credits/settings', { ...rest, rate: Number(rate.replace(',', '.')) }, 'Saved.')) swr.mutate();
    };
    const rename = () => openPrompt({
        title: 'Name shown to accounts', placeholder: 'credits', defaultValue: s.name, submitLabel: 'Use it',
        onSubmit: (v) => { if (v.trim()) set({ name: v.trim() }); },
    });
    const newSchedule = (sc?: Schedule) => {
        if (!sc) return setSchedule({ id: null, target: 'all', amount: '50', kind: 'week', dow: '1', date: '1' });
        const [k, a] = sc.every.split(':');
        setSchedule({ id: sc.id, target: sc.target, amount: String(sc.amount), kind: k as any, dow: k === 'week' ? a : '1', date: k === 'month' ? a : '1' });
    };
    const give = async () => {
        if (!giving?.userId) return;
        const ok = await act('POST', `/hosting/credits/unmatched/${giving.id}/give`, { userId: Number(giving.userId), credits: giving.credits === '' ? undefined : Number(giving.credits) }, 'Given to the account.');
        if (ok) { setGiving(null); swr.mutate(); }
    };
    const ignore = async (id: number) => { if (await act('POST', `/hosting/credits/unmatched/${id}/ignore`)) swr.mutate(); };
    const extNames = [...new Set(data.extensions.map((e) => e.name))];

    return <>
        <PageHeading
            title="Credits & payments"
            sub="Credits are what plans are paid with. Payment extensions turn real money into credits."
            actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save}>Save</Button>}
        />
        <Section title="Payment extensions">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                <article className="rounded-xl border bg-background/40 p-4 flex flex-col gap-2">
                    <div className="flex gap-2 items-center flex-wrap"><b className="flex-1">Credits</b><Tag tone="blue">Built in</Tag></div>
                    <div className="text-sm text-muted-foreground">Hosts give credits by hand or on a schedule. Other extensions add credits through its API.</div>
                    <div><Link href="/host/accounts" className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">API keys</Link></div>
                </article>
                {extNames.map((n) => {
                    const e = data.extensions.find((x) => x.name === n)!;
                    return (
                        <article key={n} className="rounded-xl border bg-background/40 p-4 flex flex-col gap-2">
                            <div className="flex gap-2 items-center flex-wrap"><b className="flex-1">{n}</b><Tag tone="blue">Extension</Tag></div>
                            <div className="text-sm text-muted-foreground">{e.description}</div>
                            <div><a href={`#ext-${e.pluginId}`} className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">Settings</a></div>
                        </article>
                    );
                })}
                <article className="rounded-xl border bg-background/40 p-4 flex flex-col gap-2">
                    <div className="flex gap-2 items-center flex-wrap"><b className="flex-1">Get more</b></div>
                    <div className="text-sm text-muted-foreground">{extNames.includes('Ko-fi') ? 'Stripe, PayPal and others can be added as extensions.' : 'Ko-fi, Stripe, PayPal and others can be added as extensions.'}</div>
                    <div><Link href="/host/extensions" className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">Extensions</Link></div>
                </article>
            </div>
        </Section>

        <Section title={`Unmatched payments · ${data.unmatched.length}`}>
            {data.unmatched.length ? (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>When</th><th>From</th><th>Paid</th><th>Why it wasn't matched</th><th></th></tr></thead>
                        <tbody>
                            {data.unmatched.map((u) => (
                                <tr key={u.id} className="border-t align-top [&>td]:py-2.5 [&>td]:pr-4" data-unmatched={u.id}>
                                    <td className="text-muted-foreground whitespace-nowrap">{whenText(u.at)}</td>
                                    <td>{u.from}<div className="text-xs text-muted-foreground">{u.contact}</div></td>
                                    <td>{u.paid}</td>
                                    <td>{u.reason}</td>
                                    <td>
                                        {giving?.id === u.id ? (
                                            <div className="flex gap-1.5 flex-wrap items-center">
                                                <select aria-label="Account" className="h-9 rounded-md border bg-background px-2 text-sm" value={giving.userId} onChange={(e) => setGiving({ ...giving, userId: e.target.value })}>
                                                    <option value="">Pick an account…</option>
                                                    {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.username}</option>)}
                                                </select>
                                                {!u.gives.planId && <Input aria-label="Credits" className="h-9 w-24" inputMode="numeric" value={giving.credits} onChange={(e) => setGiving({ ...giving, credits: e.target.value })} />}
                                                <Button size="sm" className="h-9" disabled={!giving.userId} onClick={give}>Give</Button>
                                                <Button size="sm" variant="outline" className="h-9" onClick={() => setGiving(null)}>Cancel</Button>
                                            </div>
                                        ) : (
                                            <div className="flex gap-1.5 flex-wrap">
                                                <Button size="sm" variant="outline" className="h-9" onClick={() => setGiving({ id: u.id, userId: '', credits: u.gives.credits ? String(u.gives.credits) : '' })}>Give to account…</Button>
                                                <Button size="sm" variant="outline" className="h-9" onClick={() => ignore(u.id)}>Ignore</Button>
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
            ) : <div className="text-sm text-muted-foreground">None. Payments a payment extension couldn't match to an account show up here.</div>}
        </Section>

        <Section title="Currency and rate">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="cur" className="text-sm font-medium">Your currency</label>
                    <select id="cur" className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={s.currency} onChange={(e) => set({ currency: e.target.value })}>
                        {currencyOptions().map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                    </select>
                    <span className="text-xs text-muted-foreground">Every price, payment and cost in gmAdmin shows in it. It starts as the one for the country of the host's browser.</span>
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="rate" className="text-sm font-medium">Credits per {oneOf(s.currency)}</label>
                    <Input id="rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
                </div>
                <SelectField id="rate-other" label="Payments in other currencies" value={s.otherCurrencies} onChange={(v) => set({ otherCurrencies: v })}
                    hint="Rates from the European Central Bank, once a day."
                    options={[{ value: 'convert', label: 'Convert with today\'s rate' }, { value: 'unmatched', label: 'Put in Unmatched payments' }]} />
            </div>
            <p className="text-xs text-muted-foreground m-0">{Number(rate.replace(',', '.')) > 0 ? `${rateText({ [s.currency]: Number(rate.replace(',', '.')) }, s.name)} · ` : ''}Name shown to accounts: <b className="text-foreground">{s.name}</b> <button type="button" className="underline" onClick={rename}>Change</button>.{extNames.includes('Ko-fi') ? ' Ko-fi sends the currency with each payment.' : ''}</p>
        </Section>

        <Section title="When an account runs out of credits">
            <div className="flex flex-col gap-2">
                <RadioCard name="onempty" checked={s.onEmpty === 'remove'} onChange={() => set({ onEmpty: 'remove' })} title="Remove the servers right away" hint="Files are deleted as soon as the account can't pay." />
                <RadioCard name="onempty" checked={s.onEmpty === 'grace'} onChange={() => set({ onEmpty: 'grace' })} title="Grace period, then remove" hint="The servers stop. Files are kept, and removed after the grace period unless the account pays." />
                <RadioCard name="onempty" checked={s.onEmpty === 'keep'} onChange={() => set({ onEmpty: 'keep' })} title="Keep them, but they can't start" hint="Nothing is deleted. Starting asks for credits." />
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                <div className="flex flex-col gap-1.5"><label htmlFor="grace" className="text-sm font-medium">Grace period</label>
                    <div className="flex"><Input id="grace" inputMode="numeric" className="rounded-r-none" value={s.graceDays} onChange={(e) => set({ graceDays: Number(e.target.value.replace(/\D/g, '')) })} />
                        <span className="h-10 inline-flex items-center rounded-r-md border border-l-0 bg-secondary px-3 text-sm">days</span></div></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="warn" className="text-sm font-medium">Warn the account</label>
                    <div className="flex"><Input id="warn" inputMode="numeric" className="rounded-r-none" value={s.warnDays} onChange={(e) => set({ warnDays: Number(e.target.value.replace(/\D/g, '')) })} />
                        <span className="h-10 inline-flex items-center rounded-r-md border border-l-0 bg-secondary px-3 text-sm whitespace-nowrap">days before and when it runs out</span></div></div>
            </div>
            <p className="text-xs text-muted-foreground m-0">This is the default. Each plan can use its own rule.</p>
        </Section>

        <Section title="Scheduled credits" extra={<Button variant="outline" size="sm" className="h-9" onClick={() => newSchedule()}><PlusIcon className="size-4 mr-1.5" />Add</Button>}>
            {schedule && <ScheduleForm draft={schedule} setDraft={setSchedule} data={data} onDone={() => { setSchedule(null); swr.mutate(); }} />}
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Who</th><th>Credits</th><th>When</th><th>Next</th><th></th></tr></thead>
                    <tbody>
                        {data.schedules.map((sc) => (
                            <tr key={sc.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4">
                                <td>{sc.who}</td><td><Cr n={sc.amount} /></td><td>{everyText(sc.every)}</td><td className="text-muted-foreground">{dateText(sc.next)}</td>
                                <td className="text-right"><Button size="sm" variant="outline" className="h-9" onClick={() => newSchedule(sc)}>Edit</Button></td>
                            </tr>
                        ))}
                        {!data.schedules.length && <tr><td colSpan={5} className="py-3 text-muted-foreground">None yet.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-xs text-muted-foreground m-0">Given credits are kept apart from paid ones, so refunds only ever cover what was paid.</p>
        </Section>

        {data.extensions.map((e) => (
            <div key={`${e.pluginId}-${e.pageId}`} id={`ext-${e.pluginId}`} className="scroll-mt-24">
                <Section title={e.title} extra={<Tag tone="blue">Extension</Tag>}>
                    <ExtensionFrame page={e} />
                </Section>
            </div>
        ))}
    </>;
}
