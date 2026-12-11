import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { CircleDollarSignIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, Tag, StackTable } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { CheckRow, Cr, PERIOD_ADJ, PERIODS, RadioCard, SelectField, type Period, type Prices } from '@/pages/billing/bits';
import { mainPrice, type NodeClass, type Tier } from '@/pages/billing/PoolCard';

type Units = { memory: number, disk: number, cpu: number, server: number, port: number };
type Limits = { memory: number, disk: number, cpu: number, servers: number, ports: number };
type TestSettings = {
    on: boolean, max: { memory: number, disk: number, cpu: number, servers: number, days: number }, accept: boolean, paid: boolean,
    perDay: { memory: number, disk: number, item: number }, auto: { on: boolean, memory: number, disk: number, days: number }, againDays: number,
};
type Pricing = { mode: 'tiers' | 'units', units: Units, period: Period, free: Limits, max: Limits, test: TestSettings, newApp: { memory: number, disk: number } };
type PricingResp = { pricing: Pricing, tiers: Tier[], classes: NodeClass[], name: string, billing: { kind: 'paymenter' | 'extension', name: string, url: string } | null };

const PER_WORD: Record<Period, string> = { hour: 'hour', day: 'day', week: 'week', month: 'month', year: 'year' };

/** Prices for each period: a tick to offer it, and the price */
function PriceInputs({ prices, onChange, name, idp }: { prices: Record<Period, string>, onChange: (p: Record<Period, string>) => void, name: string, idp: string }) {
    return (
        <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,120px),1fr))]">
            {PERIODS.map((k) => (
                <div key={k} className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor={`${idp}-${k}`} className="text-sm font-medium">{PERIOD_ADJ[k]}</label>
                    <Input id={`${idp}-${k}`} inputMode="numeric" placeholder="—" aria-label={`${PERIOD_ADJ[k]} price in ${name}`} value={prices[k]}
                        onChange={(e) => onChange({ ...prices, [k]: e.target.value })} />
                </div>
            ))}
        </div>
    );
}
const pricesIn = (p: Prices): Record<Period, string> => Object.fromEntries(PERIODS.map((k) => [k, p[k] !== undefined ? String(p[k]) : ''])) as Record<Period, string>;
const pricesOut = (p: Record<Period, string>) => Object.fromEntries(PERIODS.filter((k) => p[k].trim() !== '').map((k) => [k, p[k].replace(/[,\s]/g, '')]));
const priceCell = (prices: Prices, fallback: string) => {
    const m = mainPrice(prices);
    return m ? <span className="whitespace-nowrap"><Cr n={m.price} /> / {PER_WORD[m.period]}</span> : fallback;
};

type TierDraft = { id: number | null, first: boolean, name: string, memory: number | null, disk: number | null, cpu: string, ports: string, servers: string, prices: Record<Period, string>, timed: boolean, hours: string, per: string, locked: boolean, public: boolean };
const tierDraft = (t: Tier | null, first: boolean): TierDraft => ({
    id: t?.id ?? null, first, name: t?.name ?? '', memory: t?.memory ?? 4096, disk: t?.disk ?? 20480, cpu: t?.cpu ? String(t.cpu) : '',
    ports: t?.ports !== null && t?.ports !== undefined ? String(t.ports) : '', servers: String(t?.servers ?? 1), prices: pricesIn(t?.prices ?? { month: 100 }),
    timed: !!t?.time, hours: t?.time ? String(+(t.time.minutes / 60).toFixed(2)) : '2', per: t?.time?.per ?? 'day', locked: t?.locked ?? false, public: t?.public ?? true,
});

function TierForm({ draft, setDraft, name, onDone }: { draft: TierDraft, setDraft: (d: TierDraft) => void, name: string, onDone: () => void }) {
    const set = (p: Partial<TierDraft>) => setDraft({ ...draft, ...p });
    const openConfirm = useOpenConfirmDialog();
    const [busy, setBusy] = useState(false);
    const save = async () => {
        setBusy(true);
        const b = {
            name: draft.name, memory: draft.memory, disk: draft.disk, cpu: draft.cpu.trim() || null, ports: draft.ports.trim() || null, servers: draft.servers.trim(),
            prices: draft.first ? {} : pricesOut(draft.prices), locked: draft.locked, public: draft.public,
            time: draft.timed ? { minutes: Math.round(Number(draft.hours.replace(',', '.')) * 60), per: draft.per } : null,
        };
        const ok = draft.id ? await act('PUT', `/hosting/tiers/${draft.id}`, b, 'Tier saved.') : await act('POST', '/hosting/tiers', b, 'Tier added.');
        setBusy(false);
        if (ok) onDone();
    };
    const remove = () => openConfirm({
        title: `Remove ${draft.name}?`, message: 'A tier accounts are on can\'t be removed.', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/tiers/${draft.id}`, undefined, 'Tier removed.')) onDone(); },
    } as any);
    return (
        <Section title={draft.id ? `Edit ${draft.name || 'tier'}` : 'Add a tier'}>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt1" className="text-sm font-medium">Name</label><Input id="pt1" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt2" className="text-sm font-medium">RAM</label><SizeInput id="pt2" value={draft.memory} onChange={(v) => set({ memory: v })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt3" className="text-sm font-medium">Storage</label><SizeInput id="pt3" value={draft.disk} onChange={(v) => set({ disk: v })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt4" className="text-sm font-medium">CPU (%)</label><Input id="pt4" inputMode="numeric" placeholder="No limit" value={draft.cpu} onChange={(e) => set({ cpu: e.target.value.replace(/\D/g, '') })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt5" className="text-sm font-medium">Ports</label><Input id="pt5" inputMode="numeric" placeholder="No limit" value={draft.ports} onChange={(e) => set({ ports: e.target.value.replace(/\D/g, '') })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt6" className="text-sm font-medium">Servers and apps</label><Input id="pt6" inputMode="numeric" value={draft.servers} onChange={(e) => set({ servers: e.target.value.replace(/\D/g, '') })} /></div>
            </div>
            <b className="text-sm">Price</b>
            {draft.first
                ? <p className="text-sm text-muted-foreground m-0">Free: accounts start on the first tier.</p>
                : <PriceInputs prices={draft.prices} onChange={(p) => set({ prices: p })} name={name} idp="pp" />}
            <CheckRow checked={draft.timed} onChange={(v) => set({ timed: v })} title="Time limit" hint="Like 2 hours a day: the time is counted while a server runs." />
            {draft.timed && (
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))] pl-7">
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pt-hours" className="text-sm font-medium">Hours</label><Input id="pt-hours" inputMode="decimal" value={draft.hours} onChange={(e) => set({ hours: e.target.value })} /></div>
                    <SelectField id="pt-per" label="A" value={draft.per} onChange={(v) => set({ per: v })} options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
                </div>
            )}
            <CheckRow checked={draft.locked} onChange={(v) => set({ locked: v })} title="Locked" hint="The owner can only start, stop and restart." />
            <CheckRow checked={draft.public} onChange={(v) => set({ public: v })} title="Show on the public website" hint="On the Plans & pricing block." />
            <div className="flex gap-2 flex-wrap">
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy} onClick={save}>Save tier</Button>
                <Button variant="outline" onClick={onDone}>Cancel</Button>
                {draft.id && <Button variant="outline" className="ml-auto text-destructive-inline" onClick={remove}>Remove tier</Button>}
            </div>
        </Section>
    );
}

type ClassDraft = { id: number | null, name: string, description: string, prices: Record<Period, string> };
function ClassForm({ draft, setDraft, name, onDone }: { draft: ClassDraft, setDraft: (d: ClassDraft) => void, name: string, onDone: () => void }) {
    const set = (p: Partial<ClassDraft>) => setDraft({ ...draft, ...p });
    const openConfirm = useOpenConfirmDialog();
    const save = async () => {
        const b = { name: draft.name, description: draft.description, prices: pricesOut(draft.prices) };
        const ok = draft.id ? await act('PUT', `/hosting/classes/${draft.id}`, b, 'Node class saved.') : await act('POST', '/hosting/classes', b, 'Node class added.');
        if (ok) onDone();
    };
    const remove = () => openConfirm({
        title: `Remove ${draft.name}?`, message: 'A class with nodes in it can\'t be removed.', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/classes/${draft.id}`, undefined, 'Node class removed.')) onDone(); },
    } as any);
    return (
        <Section title={draft.id ? `Edit ${draft.name || 'node class'}` : 'Add a node class'}>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="nc1" className="text-sm font-medium">Name</label><Input id="nc1" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="nc2" className="text-sm font-medium">What it is</label><Input id="nc2" placeholder="Faster machines" value={draft.description} onChange={(e) => set({ description: e.target.value })} /></div>
            </div>
            <b className="text-sm">Access costs</b>
            <PriceInputs prices={draft.prices} onChange={(p) => set({ prices: p })} name={name} idp="ncp" />
            <p className="text-xs text-muted-foreground m-0">No price: included for everyone.</p>
            <div className="flex gap-2 flex-wrap">
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save}>Save node class</Button>
                <Button variant="outline" onClick={onDone}>Cancel</Button>
                {draft.id && <Button variant="outline" className="ml-auto text-destructive-inline" onClick={remove}>Remove node class</Button>}
            </div>
        </Section>
    );
}

function NodeClasses({ data, refresh }: { data: PricingResp, refresh: () => void }) {
    const [draft, setDraft] = useState<ClassDraft | null>(null);
    const edit = (c: NodeClass | null) => setDraft({ id: c?.id ?? null, name: c?.name ?? '', description: c?.description ?? '', prices: pricesIn(c?.prices ?? {}) });
    return <>
        <Section title="Node classes">
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Node class</th><th>Nodes</th><th>Access costs</th><th></th></tr></thead>
                    <tbody>
                        {data.classes.map((c) => (
                            <tr key={c.id} className="border-t align-top [&>td]:py-2.5 [&>td]:pr-4" data-class={c.name}>
                                <td data-label="Node class" className="font-semibold">{c.name}</td>
                                <td data-label="Nodes">{c.nodes.join(', ') || <span className="text-muted-foreground">No nodes yet</span>}</td>
                                <td data-label="Access costs">{c.included ? 'Included' : priceCell(c.prices, 'Included')}</td>
                                <td className="text-right"><Button variant="outline" size="sm" className="h-9" onClick={() => edit(c)}>Edit</Button></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </StackTable>
            <div><Button variant="outline" onClick={() => edit(null)}><PlusIcon className="size-4 mr-2" />Add a node class</Button></div>
            <p className="text-xs text-muted-foreground m-0">An account that buys a class can move its servers and apps to its nodes{data.classes[1] ? ` (Move to ${data.classes[1].name} nodes on each one)` : ''}. New servers go on the first class. A node’s class is set on its page.</p>
        </Section>
        {draft && <ClassForm draft={draft} setDraft={setDraft} name={data.name} onDone={() => { setDraft(null); refresh(); }} />}
    </>;
}

/** A size field in whole GB or a count, for the per-unit limits */
function NumField({ id, label, value, onChange, unit, hint }: { id: string, label: string, value: string, onChange: (v: string) => void, unit?: string, hint?: string }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{label}</label>
            <div className="flex"><Input id={id} inputMode="numeric" className={unit ? 'rounded-r-none' : ''} value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ''))} />
                {unit && <span className="h-10 inline-flex items-center rounded-r-md border border-l-0 bg-secondary px-2 text-sm whitespace-nowrap">{unit}</span>}</div>
            {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        </div>
    );
}

/**
 * Host area > Pricing: how accounts pay for their one pool (an upgrade path of tiers, or per unit), and node classes
 */
export default function HostPricingPage() {
    const swr = useApi<PricingResp>('/hosting/pricing');
    const data = swr.data;
    const [tier, setTier] = useState<TierDraft | null>(null);
    const [p, setP] = useState<Pricing | null>(null);
    useEffect(() => { if (data) setP(data.pricing); }, [data]);
    if (!data || !p) return <>
        <PageHeading title="Pricing" sub="What accounts can have, and what it costs." />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
    </>;
    const setMode = async (mode: Pricing['mode']) => {
        setP({ ...p, mode });
        if (await act('PUT', '/hosting/pricing', { ...p, mode }, mode === 'tiers' ? 'Accounts pay with an upgrade path.' : 'Accounts pay per unit.')) swr.mutate();
    };
    const saveUnits = async () => { if (await act('PUT', '/hosting/pricing', p, 'Prices saved.')) swr.mutate(); };
    const gb = (mb: number) => String(+(mb / 1024).toFixed(2));
    const mb = (v: string) => Math.round(Number(v || 0) * 1024);
    const per = PER_WORD[p.period];
    const editTier = (t: Tier | null) => {
        setTier(tierDraft(t, t ? t.first : data.tiers.length === 0));
        setTimeout(() => document.getElementById('pt1')?.focus(), 50);
    };
    const move = async (t: Tier, up: boolean) => { await act('POST', `/hosting/tiers/${t.id}/move`, { up }); swr.mutate(); };

    return <>
        <PageHeading title="Pricing" sub="What accounts can have, and what it costs." />
        <div className="rounded-xl border border-[#1e3a8a] bg-[#0b1730] p-4 flex gap-3 items-start flex-wrap">
            <CircleDollarSignIcon className="size-5 text-blue-300 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-[240px] flex flex-col gap-1">
                <b className="text-sm">{data.billing ? `Prices are charged by ${data.billing.name}` : 'Prices are charged by a billing system'}</b>
                <span className="text-sm">{data.billing?.kind === 'paymenter' ? 'Changes here go to its products by themselves.'
                    : data.billing ? 'It reads them from gmAdmin.'
                        : 'Paymenter (Payments → Install Paymenter), the API, or an extension. Without one, nothing can be bought: accounts get the first tier, and what you give them.'}</span>
            </div>
            <Link href="/host/credits" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">Payments</Link>
        </div>
        <Section title="How accounts pay">
            <div className="flex flex-col gap-2">
                <RadioCard name="pm" checked={p.mode === 'tiers'} onChange={() => setMode('tiers')} title="An upgrade path"
                    hint="Tiers you make: Free, then bigger pools for more credits. Accounts upgrade or downgrade their one pool." />
                <RadioCard name="pm" checked={p.mode === 'units'} onChange={() => setMode('units')} title="Per unit"
                    hint="A price per GB of RAM, per GB of storage and so on; accounts pick the size of their pool." />
            </div>
        </Section>
        {p.mode === 'tiers' ? <>
            <Section title="Upgrade path">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Tier</th><th>Pool</th><th>Price</th><th>Time</th><th></th></tr></thead>
                        <tbody>
                            {data.tiers.map((t, i) => (
                                <tr key={t.id} className="border-t align-top [&>td]:py-2.5 [&>td]:pr-4" data-tier={t.name}>
                                    <td data-label="Tier" className="font-semibold">{t.name}{t.locked && <> <Tag>Locked</Tag></>}</td>
                                    <td data-label="Pool">{t.gives}</td>
                                    <td data-label="Price">{t.first ? 'Free' : priceCell(t.prices, 'Free')}</td>
                                    <td data-label="Time">{t.time?.text ?? '—'}</td>
                                    <td><div className="flex gap-1.5 justify-end">
                                        <Button variant="outline" size="sm" className="h-9" onClick={() => editTier(t)}>Edit</Button>
                                        <Button variant="outline" size="sm" className="h-9" aria-label={`Move ${t.name} up`} disabled={i === 0} onClick={() => move(t, true)}>↑</Button>
                                        <Button variant="outline" size="sm" className="h-9" aria-label={`Move ${t.name} down`} disabled={i === data.tiers.length - 1} onClick={() => move(t, false)}>↓</Button>
                                    </div></td>
                                </tr>
                            ))}
                            {!data.tiers.length && <tr><td colSpan={5} className="py-3 text-muted-foreground">No tiers yet. Until there are, accounts have the pool you give them in Accounts & hosting.</td></tr>}
                        </tbody>
                    </table>
                </StackTable>
                <div><Button variant="outline" onClick={() => editTier(null)}><PlusIcon className="size-4 mr-2" />Add a tier</Button></div>
                <p className="text-xs text-muted-foreground m-0">Accounts start on the first tier. Prices can be per hour, day, week, month and/or year, like before; leave a period empty to not offer it. Locked: the owner can only start, stop and restart.</p>
            </Section>
            {tier && <TierForm draft={tier} setDraft={setTier} name={data.name} onDone={() => { setTier(null); swr.mutate(); }} />}
        </> : <>
            <Section title="Prices">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                    <NumField id="u1" label="RAM, per GB" unit={`credits / ${per}`} value={String(p.units.memory)} onChange={(v) => setP({ ...p, units: { ...p.units, memory: Number(v) || 0 } })} />
                    <NumField id="u2" label="Storage, per GB" unit={`credits / ${per}`} value={String(p.units.disk)} onChange={(v) => setP({ ...p, units: { ...p.units, disk: Number(v) || 0 } })} />
                    <NumField id="u3" label="CPU, per core" unit={`credits / ${per}`} value={String(p.units.cpu)} onChange={(v) => setP({ ...p, units: { ...p.units, cpu: Number(v) || 0 } })} />
                    <NumField id="u4" label="A server or app" unit={`credits / ${per}`} value={String(p.units.server)} onChange={(v) => setP({ ...p, units: { ...p.units, server: Number(v) || 0 } })} />
                    <NumField id="u5" label="An extra port" unit={`credits / ${per}`} value={String(p.units.port)} onChange={(v) => setP({ ...p, units: { ...p.units, port: Number(v) || 0 } })} />
                </div>
                <p className="text-xs text-muted-foreground m-0">Buying more is only possible while the nodes have room for it.</p>
            </Section>
            <Section title="Limits">
                {(['free', 'max'] as const).map((k) => (
                    <div key={k} className="flex flex-col gap-2">
                        <div><b className="text-sm">{k === 'free' ? 'Free pool' : 'Biggest pool'}</b><div className="text-xs text-muted-foreground">{k === 'free' ? 'What every account has without paying.' : 'Nobody can buy more than this.'}</div></div>
                        <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]">
                            <NumField id={`${k}-ram`} label="RAM" unit="GB" value={gb(p[k].memory)} onChange={(v) => setP({ ...p, [k]: { ...p[k], memory: mb(v) } })} />
                            <NumField id={`${k}-disk`} label="Storage" unit="GB" value={gb(p[k].disk)} onChange={(v) => setP({ ...p, [k]: { ...p[k], disk: mb(v) } })} />
                            <NumField id={`${k}-cpu`} label="CPU" unit="%" value={String(p[k].cpu)} onChange={(v) => setP({ ...p, [k]: { ...p[k], cpu: Number(v) || 0 } })} />
                            <NumField id={`${k}-servers`} label="Servers and apps" value={String(p[k].servers)} onChange={(v) => setP({ ...p, [k]: { ...p[k], servers: Number(v) || 0 } })} />
                            <NumField id={`${k}-ports`} label="Ports" value={String(p[k].ports)} onChange={(v) => setP({ ...p, [k]: { ...p[k], ports: Number(v) || 0 } })} />
                        </div>
                    </div>
                ))}
                <div className="max-w-[260px]">
                    <SelectField id="ul3" label="Period" value={p.period} onChange={(v) => setP({ ...p, period: v })} options={PERIODS.map((k) => ({ value: k, label: PERIOD_ADJ[k] }))} />
                </div>
                <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={saveUnits}>Save prices</Button></div>
            </Section>
        </>}
        <NodeClasses data={data} refresh={() => swr.mutate()} />
        <TestPoolSettings p={p} setP={setP} onSave={async () => { if (await act('PUT', '/hosting/pricing', { test: p.test, newApp: p.newApp }, 'Saved.')) swr.mutate(); }} />
    </>;
}

/** The test pool accounts can ask for, and the size a new app starts with */
function TestPoolSettings({ p, setP, onSave }: { p: Pricing, setP: (p: Pricing) => void, onSave: () => void }) {
    const t = p.test;
    const set = (x: Partial<TestSettings>) => setP({ ...p, test: { ...t, ...x } });
    const field = (id: string, label: string, node: React.ReactNode) => <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor={id} className="text-sm font-medium">{label}</label>{node}</div>;
    const numIn = (id: string, value: number, onChange: (n: number) => void, placeholder?: string) => (
        <Input id={id} inputMode="numeric" placeholder={placeholder} value={String(value)} onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, '')) || 0)} />
    );
    const AGAIN = [{ v: 0, l: 'Right away' }, { v: 7, l: 'After 7 days' }, { v: 30, l: 'After 30 days' }, { v: -1, l: 'Once only' }];
    return <>
        <Section title="Test pool">
            <CheckRow checked={t.on} onChange={(v) => set({ on: v })} title="Accounts can ask for a test pool" hint="A second pool next to theirs, for a while: what they ask for, up to the most below." />
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                {field('tp1', 'RAM, at most', <SizeInput id="tp1" value={t.max.memory} onChange={(v) => set({ max: { ...t.max, memory: v ?? 0 } })} />)}
                {field('tp2', 'Storage, at most', <SizeInput id="tp2" value={t.max.disk} onChange={(v) => set({ max: { ...t.max, disk: v ?? 0 } })} />)}
                {field('tp3', 'CPU, at most (%)', numIn('tp3', t.max.cpu, (n) => set({ max: { ...t.max, cpu: n } })))}
                {field('tp4', 'Servers and apps, at most', numIn('tp4', t.max.servers, (n) => set({ max: { ...t.max, servers: n } })))}
                {field('tp5', 'For at most (days)', numIn('tp5', t.max.days, (n) => set({ max: { ...t.max, days: n } })))}
            </div>
        </Section>
        <Section title="What it costs">
            <div className="flex flex-col gap-2">
                <RadioCard name="tpp" checked={!t.paid} onChange={() => set({ paid: false })} title="Free" />
                <RadioCard name="tpp" checked={t.paid} onChange={() => set({ paid: true })} title="Paid with credits" hint="Per day it runs: the per-unit prices below." />
            </div>
            {t.paid && <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                {field('tq1', 'RAM, per GB a day', numIn('tq1', t.perDay.memory, (n) => set({ perDay: { ...t.perDay, memory: n } })))}
                {field('tq2', 'Storage, per GB a day', numIn('tq2', t.perDay.disk, (n) => set({ perDay: { ...t.perDay, disk: n } })))}
                {field('tq3', 'A server or app a day', numIn('tq3', t.perDay.item, (n) => set({ perDay: { ...t.perDay, item: n } })))}
            </div>}
        </Section>
        <Section title="Accepting">
            <CheckRow checked={t.accept} onChange={(v) => set({ accept: v })} title="You accept each request" hint="Accounts & hosting → Test pool requests. Off: every request goes through by itself." />
            {t.accept && <>
                <CheckRow checked={t.auto.on} onChange={(v) => set({ auto: { ...t.auto, on: v } })} title="Requests up to this size go through by themselves" />
                {t.auto.on && <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                    {field('ta1', 'RAM', <SizeInput id="ta1" value={t.auto.memory} onChange={(v) => set({ auto: { ...t.auto, memory: v ?? 0 } })} />)}
                    {field('ta2', 'Storage', <SizeInput id="ta2" value={t.auto.disk} onChange={(v) => set({ auto: { ...t.auto, disk: v ?? 0 } })} />)}
                    {field('ta3', 'For (days)', numIn('ta3', t.auto.days, (n) => set({ auto: { ...t.auto, days: n } })))}
                </div>}
            </>}
        </Section>
        <Section title="How often">
            <div className="max-w-[260px]">
                <SelectField id="tw1" label="Asking again" value={String(AGAIN.some((a) => a.v === t.againDays) ? t.againDays : 30)} onChange={(v) => set({ againDays: Number(v) })}
                    options={AGAIN.map((a) => ({ value: String(a.v), label: a.l }))} hint="One test pool at a time." />
            </div>
        </Section>
        <Section title="A new app starts with">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                {field('an1', 'RAM', <SizeInput id="an1" value={p.newApp.memory} onChange={(v) => setP({ ...p, newApp: { ...p.newApp, memory: v ?? 0 } })} />)}
                {field('an2', 'Storage', <SizeInput id="an2" value={p.newApp.disk} onChange={(v) => setP({ ...p, newApp: { ...p.newApp, disk: v ?? 0 } })} />)}
            </div>
            <p className="text-xs text-muted-foreground m-0">What a new app starts with when it hasn't run here before (then: what it used, with some extra). The person adding it can change it.</p>
            <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={onSave}>Save</Button></div>
        </Section>
    </>;
}
