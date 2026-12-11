import { useEffect, useMemo, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { CheckRow } from '@/pages/billing/bits';
import { cn } from '@/lib/utils';

type Step = { text: string, state: 'waiting' | 'doing' | 'done' | 'failed' };
type Job = { steps: Step[], error: string | null, done: boolean, startedAt: number };
type Pricing = {
    currency: string, rate: number, mode: 'tiers' | 'units',
    tiers: { id: number, name: string, first: boolean, prices: Record<string, number> }[],
    classes: { id: number, name: string, prices: Record<string, number> }[],
    units: { period: string }, test: { on: boolean, paid: boolean },
};
type PaymentsResp = {
    state: 'none' | 'installing' | 'on',
    installing: Job | null, lastInstall: Job | null,
    appId?: string, url?: string, currency?: string, rate?: number,
    status?: { ok?: boolean, error?: string, gateways?: { name: string, extension: string, enabled: boolean }[], others?: { name: string, extension: string, enabled: boolean }[] },
    pricing?: Pricing,
    extensions: { pluginId: string, name: string, title: string, url: string }[],
    currencies: string[], defaultCurrency: string,
    /** where it can go, and the host's email */
    nodes: { id: number, name: string }[], domains: { id: number, base: string }[], email: string | null,
};

const UNIT: Record<string, string> = { hour: 'an hour', day: 'a day', week: 'a week', month: 'a month', year: 'a year' };
const firstPrice = (prices: Record<string, number>) => {
    const k = ['month', 'week', 'day', 'year', 'hour'].find((x) => prices[x] !== undefined);
    return k ? { period: k, price: prices[k] } : null;
};

/** The steps while Paymenter is installed */
function Progress({ job }: { job: Job }) {
    const done = job.steps.filter((s) => s.state === 'done').length;
    return (
        <div className="rounded-xl border bg-[#1f1f23] p-4 flex flex-col gap-2.5">
            <b className="text-sm">{job.error ? 'It stopped' : job.done ? 'Done' : 'While it sets up'}</b>
            <ol className="m-0 p-0 list-none flex flex-col gap-2">
                {job.steps.map((s, i) => (
                    <li key={i} className="text-sm flex gap-2.5 items-start">
                        <span className={cn('size-[22px] rounded-full inline-flex items-center justify-center text-xs font-bold shrink-0',
                            s.state === 'done' ? 'bg-green-900' : s.state === 'doing' ? 'bg-blue-900' : s.state === 'failed' ? 'bg-red-900' : 'bg-zinc-700')}>{i + 1}</span>
                        <span>{s.text}{s.state === 'doing' && <Loader2Icon className="inline size-3.5 ml-2 animate-spin" />}</span>
                    </li>
                ))}
            </ol>
            <div className="h-2 rounded-full bg-secondary overflow-hidden"><div className="h-full rounded-full bg-blue-600" style={{ width: `${(done / job.steps.length) * 100}%` }} /></div>
            {job.error && <p className="text-sm text-destructive-inline m-0" role="alert">{job.error}</p>}
        </div>
    );
}

/** Install Paymenter: where, the money, its admin; then the steps */
function InstallPage({ d, onDone }: { d: PaymentsResp, onDone: () => void }) {
    const host = { data: d };
    const [addr, setAddr] = useState('home');
    const [own, setOwn] = useState('');
    const [currency, setCurrency] = useState(d.defaultCurrency || 'EUR');
    const [rate, setRate] = useState('100');
    const [nodeId, setNodeId] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [kofi, setKofi] = useState(true);
    const [copy, setCopy] = useState(true);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (host.data?.email && !email) setEmail(host.data.email);
        if (host.data?.nodes[0] && !nodeId) setNodeId(String(host.data.nodes[0].id));
        if (host.data?.domains[0] && addr === 'home') setAddr(`h:${host.data.domains[0].id}`);
    }, [d.nodes.length]);
    const job = d.installing ?? d.lastInstall;
    const start = async () => {
        setBusy(true);
        const domainName = addr.startsWith('h:') ? { kind: 'host', domainId: Number(addr.slice(2)), label: 'billing' } : addr === 'own' ? { kind: 'own', fqdn: own.trim() } : null;
        await act('POST', '/hosting/payments/paymenter', { nodeId: Number(nodeId) || undefined, domainName, currency, rate: Number(rate.replace(',', '.')), adminEmail: email.trim(), adminPassword: password, kofi, copy });
        setBusy(false);
        onDone();
    };
    const missing = !(Number(rate.replace(',', '.')) > 0) ? 'Give how many credits 1 costs.'
        : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? 'Give the admin an email address.'
            : password.length < 8 ? 'Give the admin a password of at least 8 characters.' : addr === 'own' && !own.trim() ? 'Type your domain.' : '';
    const grid = 'grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]';
    return <>
        <PageHeading title="Install Paymenter" sub="Paymenter takes payments, keeps the credits, makes invoices and renews what people bought. gmAdmin changes their pools when it says so." />
        <Section title="Set up">
            <div className={grid}>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="bs-addr" className="text-sm font-medium">Address</label>
                    <select id="bs-addr" className="h-10 rounded-md border bg-background px-3 text-sm" value={addr} onChange={(e) => e.target.value === '+add' ? navigate('/host/settings') : setAddr(e.target.value)}>
                        {host.data?.domains.map((dm) => <option key={dm.id} value={`h:${dm.id}`}>billing.{dm.base}</option>)}
                        <option value="own">Your own domain…</option>
                        <option value="home">Only on the local network</option>
                        <option value="+add">Add a domain…</option>
                    </select>
                    {addr === 'own' && <Input aria-label="Your domain" placeholder="billing.example.com" value={own} onChange={(e) => setOwn(e.target.value)} />}
                    <span className="text-xs text-muted-foreground">{addr.startsWith('h:') ? 'One of your domains.' : addr === 'home' ? 'Payment services need a public address to send payments back: pick a domain for real use.' : 'Point it to this machine first.'}</span>
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="bs-cur" className="text-sm font-medium">Currency</label>
                    <select id="bs-cur" className="h-10 rounded-md border bg-background px-3 text-sm" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                        {d.currencies.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <span className="text-xs text-muted-foreground">Prices in Pricing are in credits; this is what credits cost.</span>
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="bs-node" className="text-sm font-medium">Node</label>
                    <select id="bs-node" className="h-10 rounded-md border bg-background px-3 text-sm" value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
                        {host.data?.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                    </select>
                </div>
            </div>
            <div className={grid}>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="bs-rate" className="text-sm font-medium">Credits for 1 {currency}</label>
                    <Input id="bs-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="bs-email" className="text-sm font-medium">Paymenter admin email</label>
                    <Input id="bs-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                    <span className="text-xs text-muted-foreground">From your gmAdmin account.</span>
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="bs-pass" className="text-sm font-medium">Password</label>
                    <Input id="bs-pass" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                    <span className="text-xs text-muted-foreground">For logging in to Paymenter's admin.</span>
                </div>
            </div>
            <CheckRow checked={kofi} onChange={setKofi} title="Ko-fi extension" hint="Ko-fi payments add credits in Paymenter (found by email, linked Discord or account code). Its settings are in Paymenter → Extensions." />
            <CheckRow checked={copy} onChange={setCopy} title="Copy what accounts have now" hint="Credits they have in gmAdmin become Paymenter credits, and paid tiers and classes become Paymenter services that renew on the same day." />
            <div>
                <Button className="bg-amber-500 text-black hover:bg-amber-400" disabled={busy || !!missing || !!d.installing} onClick={start}>
                    {(busy || d.installing) && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install and connect
                </Button>
                {missing && <div className="text-xs text-amber-300 mt-2">{missing}</div>}
            </div>
        </Section>
        {job && <Progress job={job} />}
        <p className="text-xs text-muted-foreground m-0">Card, PayPal and others are turned on afterwards in Paymenter's admin, where their keys stay.</p>
    </>;
}

/** Payments: no billing system yet; Paymenter being installed; or Paymenter in use */
export default function HostPaymentsPage() {
    const search = useSearch();
    const swr = useApi<PaymentsResp>('/hosting/payments', { refreshInterval: (d) => (d?.installing ? 2000 : 30_000) });
    const confirm = useOpenConfirmDialog();
    const d = swr.data;
    const installing = new URLSearchParams(search).get('install') === '1';
    const gateways = useMemo(() => [...(d?.status?.gateways ?? [])], [d]);
    if (!d) return <><PageHeading title="Payments" /><div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div></>;
    if (installing || d.state === 'installing' || (d.state === 'none' && d.lastInstall && !d.lastInstall.done)) return <InstallPage d={d} onDone={() => swr.mutate()} />;

    if (d.state === 'none') return <>
        <PageHeading title="Payments" sub="How accounts pay for hosting. Prices are in Pricing." />
        <Section title="Billing">
            <div className="rounded-xl border bg-card p-4 flex gap-4 items-center flex-wrap">
                <div className="flex-1 min-w-[260px] flex flex-col gap-1.5">
                    <div className="flex gap-2 items-center flex-wrap"><b className="text-base">Paymenter</b><Tag tone="blue">Recommended</Tag></div>
                    <span className="text-sm">Free and open-source billing (MIT). It takes the payments (card, PayPal and many more through its own extensions), keeps everyone's credits, makes invoices and renews what people bought. gmAdmin installs it as a host server, gives it gmAdmin's look and "Sign in with gmAdmin", and keeps its products in step with Pricing.</span>
                </div>
                <Link href="/host/credits?install=1" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-amber-500 text-black hover:bg-amber-400">Install Paymenter</Link>
            </div>
            {d.lastInstall?.error && <Progress job={d.lastInstall} />}
        </Section>
        <div className="rounded-xl border bg-[#1f1f23] p-4 flex flex-col gap-1.5">
            <b className="text-sm">Or your own billing system</b>
            <span className="text-sm text-muted-foreground">A shop or billing system reads the prices from the API (<code>GET /pricing</code>) and tells gmAdmin what someone bought: their tier, a node class, a pool. An extension can do the same from inside gmAdmin. See the API docs.</span>
            <div className="flex gap-2 flex-wrap">
                <Link href="/hosting" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">API keys</Link>
                <Link href="/host/extensions" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">Extensions</Link>
            </div>
            {d.extensions.map((e) => <span key={e.pluginId} className="text-sm"><b>{e.name}</b>: <Link className="underline" href={e.url}>{e.title}</Link></span>)}
        </div>
        <div className="rounded-xl border bg-card p-4 flex flex-col gap-2">
            <b className="text-sm">Until then</b>
            <ul className="text-sm m-0 pl-[18px] flex flex-col gap-1">
                <li>Accounts get the first tier, and what you give them: their own pool size, given pools, test pools, node classes.</li>
                <li>Nothing can be bought: accounts don't see Upgrade or Get it.</li>
                <li>The assistant has no per-question price (its free questions a day still count).</li>
            </ul>
        </div>
    </>;

    const stop = () => confirm({
        title: 'Stop using Paymenter',
        message: 'Nothing can be bought any more. What people paid for runs until its period ends, then they go back to the first tier. Paymenter keeps its data; it stays a host server until you delete it.',
        actionLabel: 'Stop using Paymenter', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('POST', '/hosting/payments/paymenter/stop', {}, 'Paymenter isn\'t used any more.')) swr.mutate(); },
    });
    const sync = async () => { if (await act('POST', '/hosting/payments/paymenter/sync', {}, 'Products are in step.')) swr.mutate(); };
    const p = d.pricing!;
    const money = (credits: number) => `${+(credits / (d.rate ?? 100)).toFixed(2)} ${d.currency}`;
    const rows: { name: string, kind: string, price: string }[] = [
        ...(p.mode === 'tiers' ? p.tiers.filter((t) => !t.first && Object.keys(t.prices).length).map((t) => {
            const fp = firstPrice(t.prices)!;
            return { name: t.name, kind: 'Tier', price: `${fp.price} ${UNIT[fp.period]} (${money(fp.price)})` };
        }) : [{ name: 'Bigger pool', kind: 'Per unit (sliders)', price: 'From Pricing' }]),
        ...p.classes.filter((c) => Object.keys(c.prices).length).map((c) => {
            const fp = firstPrice(c.prices)!;
            return { name: `${c.name} nodes`, kind: 'Node class', price: `${fp.price} ${UNIT[fp.period]} (${money(fp.price)})` };
        }),
        ...(p.test.on && p.test.paid ? [{ name: 'Test pool', kind: 'Per day it runs', price: 'From Pricing → Test pool' }] : []),
    ];
    const kofi = d.status?.others?.find((o) => o.extension === 'Kofi');
    const on = <Tag tone="green">On</Tag>;
    return <>
        <PageHeading title="Payments" sub="How accounts pay for hosting. Prices are in Pricing." />
        <Section title="Billing">
            <div className="rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap">
                <div className="flex-1 min-w-[240px] flex flex-col gap-1">
                    <div className="flex gap-2 items-center flex-wrap"><b>Paymenter</b>{d.status?.error ? <Tag tone="amber">Not answering</Tag> : <Tag tone="green">Running</Tag>}</div>
                    <span className="text-sm text-muted-foreground">A host server · {d.url?.replace(/^https?:\/\//, '')} · gmAdmin's theme · Sign in with gmAdmin</span>
                    {d.status?.error && <span className="text-sm text-amber-300">{d.status.error}</span>}
                </div>
                <a href={`${d.url}/admin`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">Open Paymenter admin</a>
                <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">Open the billing site</a>
                <Link href="/host/servers" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">Its host server</Link>
            </div>
        </Section>
        <Section title="Ways to pay">
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Way to pay</th><th>How</th><th>In Paymenter</th></tr></thead>
                    <tbody>
                        <tr className="border-t [&>td]:py-2.5 [&>td]:pr-4"><td data-label="Way to pay"><b>Credits</b></td><td data-label="How">Paid from their balance. Renewals use it first.</td><td data-label="In Paymenter">{on}</td></tr>
                        {gateways.map((g) => (
                            <tr key={g.extension} className="border-t [&>td]:py-2.5 [&>td]:pr-4"><td data-label="Way to pay"><b>{g.name}</b></td><td data-label="How">{g.enabled ? 'Set up in Paymenter.' : ''}</td><td data-label="In Paymenter">{g.enabled ? on : <Tag>Off</Tag>}</td></tr>
                        ))}
                        {kofi && <tr className="border-t [&>td]:py-2.5 [&>td]:pr-4"><td data-label="Way to pay"><b>Ko-fi (gmAdmin's extension)</b></td><td data-label="How">Adds credits. Memberships give a tier while they run.</td><td data-label="In Paymenter">{kofi.enabled ? on : <Tag>Off</Tag>}</td></tr>}
                        {!gateways.length && <tr className="border-t"><td colSpan={3} className="py-2.5 text-amber-300">No card or PayPal yet: turn one on in Paymenter's admin (Extensions → Gateways).</td></tr>}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-xs text-muted-foreground m-0">Read from Paymenter. They are turned on and set up in Paymenter's admin (Extensions); their keys stay there and are never shown here.</p>
        </Section>
        <Section title="What can be bought" extra={<Button variant="outline" size="sm" onClick={sync}>Put in step now</Button>}>
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>In Pricing</th><th>Kind</th><th>Price</th><th>In Paymenter</th></tr></thead>
                    <tbody>
                        {rows.map((r) => (
                            <tr key={r.name} className="border-t [&>td]:py-2.5 [&>td]:pr-4"><td data-label="In Pricing"><b>{r.name}</b></td><td data-label="Kind">{r.kind}</td><td data-label="Price">{r.price}</td><td data-label="In Paymenter"><Tag tone="green">In step</Tag></td></tr>
                        ))}
                        {!rows.length && <tr className="border-t"><td colSpan={4} className="py-2.5 text-muted-foreground">Nothing has a price yet (Pricing).</td></tr>}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-xs text-muted-foreground m-0">Change prices in <Link className="underline" href="/host/pricing">Pricing</Link>; gmAdmin changes the Paymenter products. Paymenter tells gmAdmin when something is paid, renewed, upgraded or stops, and gmAdmin changes the pool.</p>
        </Section>
        {kofi && (
            <div className="rounded-xl border bg-[#1f1f23] p-4 flex flex-col gap-1.5">
                <b className="text-sm">Ko-fi</b>
                <span className="text-sm text-muted-foreground">In Ko-fi → Settings → API → Webhook URL, put:</span>
                <code className="text-sm bg-[#09090b] border rounded-md p-2 break-all">{d.url}/extensions/kofi/webhook</code>
                <span className="text-xs text-muted-foreground">Its verification token goes in Paymenter → Extensions → Ko-fi. Payments it can't match to an account wait there.</span>
            </div>
        )}
        <div className="rounded-xl border bg-[#1f1f23] p-4 flex flex-col gap-2">
            <b className="text-sm">Stop using Paymenter</b>
            <span className="text-sm text-muted-foreground">Nothing can be bought any more. What people paid for runs until its period ends, then they go back to the first tier. Paymenter keeps its data; it stays a host server until you delete it.</span>
            <div><Button variant="outline" className="text-destructive-inline" onClick={stop}>Stop using Paymenter</Button></div>
        </div>
    </>;
}
