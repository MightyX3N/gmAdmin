import { useEffect, useState } from 'react';
import { useParams } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { BackLink, Note, PageHeading, Section, StackTable } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { cn } from '@/lib/utils';
import type { Product } from '@/pages/shop/shopApi';

type Loc = { nodeId: number, name: string, price: string, credits: string, moving: string, sold: boolean };
type Opt = { id?: number, kind: string, amount: string, price: string, credits: string, most: string, sold: boolean };
type Draft = {
    name: string; memory: string; disk: string; servers: string; ports: string; questions: string; sql: boolean; public: boolean;
    runsKind: 'both' | 'games' | 'apps'; runsOnly: string[]; onlyThese: boolean; recipe: string; period: string; yearlyOff: string; trialDays: string;
    locations: Loc[]; options: Opt[];
};
const OPTION_KINDS: { kind: string, label: (a: string) => string, amount?: string, unit?: string }[] = [
    { kind: 'own_ip', label: () => 'Its own IP' },
    { kind: 'ports', label: (a) => `${a || 'N'} more ports`, amount: '5', unit: 'ports' },
    { kind: 'memory', label: (a) => `${a || 'N'} GB more memory`, amount: '2', unit: 'GB' },
    { kind: 'disk', label: (a) => `${a || 'N'} GB more disk`, amount: '10', unit: 'GB' },
    { kind: 'questions', label: () => 'Unlimited assistant questions' },
];
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';
/** "8 GB" / "512" (MB) / "" (no limit) → MB */
const mb = (v: string) => {
    const m = /^\s*(\d+(?:[.,]\d+)?)\s*(gb|g|mb|m)?\s*$/i.exec(v);
    if (!m) return null;
    const n = Number(m[1].replace(',', '.'));
    return Math.round(/^g/i.test(m[2] ?? 'gb') ? n * 1024 : n);
};
const gbIn = (n: number | null) => (n === null ? '' : n % 1024 === 0 ? `${n / 1024} GB` : `${n} MB`);
const cents = (v: string) => (v.trim() === '' ? null : Math.round(Number(v.replace(',', '.')) * 100));
const centsIn = (n: number | null) => (n === null ? '' : String(n / 100));

/**
 * Host area → Shop → a product: what a pool plan includes, what it can run, a price per location (like WooCommerce's
 * variations), options added to the same price, how it's paid, and a recipe it can come set up with
 */
export default function HostShopProductPage() {
    const { id } = useParams<{ id: string }>();
    const isNew = id === 'new';
    const shop = useApi<{ settings: any, products: Product[], nodes: { id: number, name: string }[] }>('/hosting/shop');
    const choices = useApi<{ choices: { key: string, label: string }[] }>('/hosting/shop/run-choices');
    const recipes = useApi<{ recipes: { id: string, name: string, needs: { memory: number, disk: number, items: number, ports: number }, parts: any[] }[] }>('/gmadmin/pool-recipes');
    const confirm = useOpenConfirmDialog();
    const [d, setD] = useState<Draft | null>(null);
    const [busy, setBusy] = useState(false);
    const product = isNew ? null : shop.data?.products.find((p) => p.id === Number(id)) ?? null;
    useEffect(() => {
        if (!shop.data || d) return;
        const p = product;
        const locs: Loc[] = shop.data.nodes.map((n) => {
            const l = p?.locations.find((x) => x.nodeId === n.id);
            return { nodeId: n.id, name: n.name, price: centsIn(l?.price ?? null), credits: l?.credits === null || l?.credits === undefined ? '' : String(l.credits), moving: l?.moving ?? 'plan', sold: l ? l.sold : false };
        });
        setD({
            name: p?.name ?? '', memory: gbIn(p?.size.memory ?? 4096), disk: gbIn(p?.size.disk ?? 20480), servers: p?.size.servers === null ? '' : String(p?.size.servers ?? 2),
            ports: p?.size.ports === null ? '' : String(p?.size.ports ?? 4), questions: p ? (p.questions === null ? '' : String(p.questions)) : '', sql: p?.sql ?? true, public: p?.public ?? true,
            runsKind: p?.runs?.kind ?? 'both', runsOnly: p?.runs?.only ?? [], onlyThese: !!p?.runs?.only?.length, recipe: p?.recipe ?? '', period: p?.period ?? 'month',
            yearlyOff: String(p?.yearlyOff ?? 0), trialDays: String(p?.trialDays ?? 0), locations: locs,
            options: (p?.options ?? []).map((o) => ({ id: o.id, kind: o.kind, amount: o.kind === 'memory' || o.kind === 'disk' ? String(o.amount / 1024) : String(o.amount), price: centsIn(o.price), credits: o.credits === null ? '' : String(o.credits), most: String(o.most), sold: o.sold })),
        });
    }, [shop.data, product?.id]);
    if (!shop.data || !d) return <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>;
    if (!isNew && !product) return <><BackLink href="/host/shop">Shop</BackLink><div className="rounded-xl border bg-card p-6 text-sm">That product isn't there any more.</div></>;
    const cur = shop.data.settings.currency;
    const credits = shop.data.settings.credits.on;
    const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });
    const rec = recipes.data?.recipes.find((r) => r.id === d.recipe);
    const recipeFit = rec ? [
        mb(d.memory) !== null && rec.needs.memory > mb(d.memory)! ? `it needs ${Math.round(rec.needs.memory / 102.4) / 10} GB memory, this plan has ${d.memory}` : null,
        d.servers && rec.needs.items > Number(d.servers) ? `it makes ${rec.needs.items} servers, this plan has room for ${d.servers}` : null,
        d.ports && rec.needs.ports > Number(d.ports) ? `it needs ${rec.needs.ports} ports, this plan has ${d.ports}` : null,
    ].filter(Boolean) : [];
    const save = async () => {
        setBusy(true);
        try {
            const body = {
                name: d.name, kind: 'pool', public: d.public, sql: d.sql, questions: d.questions.trim() === '' ? null : Number(d.questions),
                size: { memory: mb(d.memory), disk: mb(d.disk), servers: d.servers.trim() === '' ? null : Number(d.servers), ports: d.ports.trim() === '' ? null : Number(d.ports) },
                runs: { kind: d.runsKind, only: d.onlyThese ? d.runsOnly : [] }, recipe: d.recipe || null, period: d.period, yearlyOff: Number(d.yearlyOff) || 0, trialDays: Number(d.trialDays) || 0,
                locations: d.locations.filter((l) => l.sold || l.price || l.credits).map((l) => ({ nodeId: l.nodeId, price: cents(l.price), credits: l.credits.trim() === '' ? null : Number(l.credits), moving: l.moving, sold: l.sold })),
                options: d.options.map((o) => ({ id: o.id, kind: o.kind, amount: o.kind === 'memory' || o.kind === 'disk' ? Math.round(Number(o.amount) * 1024) : Number(o.amount) || 1, price: cents(o.price), credits: o.credits.trim() === '' ? null : Number(o.credits), most: Number(o.most) || 1, sold: o.sold })),
            };
            const out = await api<{ id: number }>(isNew ? 'POST' : 'PUT', isNew ? '/hosting/shop/products' : `/hosting/shop/products/${id}`, body);
            txToast.success('Saved.');
            shop.mutate();
            if (isNew) navigate(`/host/shop/products/${out.id}`);
        } catch (e) {
            txToast.error({ title: 'Couldn\'t save', msg: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const remove = () => confirm({
        title: `Delete ${d.name}?`, message: 'People can\'t buy it any more. A plan with pools on it can\'t be deleted: untick its locations to stop selling it.', confirmBtnVariant: 'destructive',
        onConfirm: async () => { try { await api('DELETE', `/hosting/shop/products/${id}`); navigate('/host/shop'); } catch (e) { txToast.error({ title: 'Error', msg: (e as Error).message }); } },
    });
    const field = (label: string, value: string, onChange: (v: string) => void, hint?: string) => (
        <label className="flex flex-col gap-1 text-sm">{label}<input value={value} onChange={(e) => onChange(e.target.value)} className={inputCls} />{hint && <span className="text-xs text-muted-foreground">{hint}</span>}</label>
    );
    const labelOf = (k: string) => choices.data?.choices.find((c) => c.key === k)?.label ?? k;
    return <div className="flex flex-col gap-4">
        <BackLink href="/host/shop">Shop</BackLink>
        <PageHeading title={d.name || 'New product'} sub={rec ? 'A pool plan that comes set up' : 'A pool plan'}
            actions={<>{!isNew && <Button variant="outline" onClick={remove}>Delete</Button>}<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy || !d.name || (!!rec && recipeFit.length > 0)} onClick={save}>Save</Button></>} />
        <Section title="What it includes">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                {field('Name', d.name, (v) => set({ name: v }))}
                {field('Memory', d.memory, (v) => set({ memory: v }), 'Empty: no limit.')}
                {field('Disk', d.disk, (v) => set({ disk: v }), 'Empty: no limit.')}
                {field('Servers and apps', d.servers, (v) => set({ servers: v.replace(/\D/g, '') }), rec ? `${rec.needs.items} from the recipe.` : undefined)}
                {field('Ports', d.ports, (v) => set({ ports: v.replace(/\D/g, '') }))}
                {field('Assistant questions a month', d.questions, (v) => set({ questions: v.replace(/\D/g, '') }), 'Empty: unlimited. 0: none.')}
            </div>
            <CheckRow checked={d.sql} onChange={(v) => set({ sql: v })} title="Can have a SQL server" hint="Installed into the pool, using its memory and disk." />
            <CheckRow checked={d.public} onChange={(v) => set({ public: v })} title="Shown in the shop and on the website" />
        </Section>
        <Section title="Comes with">
            <label className="flex flex-col gap-1 text-sm max-w-[320px]">Sets up
                <select value={d.recipe} onChange={(e) => set({ recipe: e.target.value })} className={inputCls}>
                    <option value="">Nothing (an empty pool)</option>
                    {recipes.data?.recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">{rec ? (recipeFit.length ? <span className="text-red-300">Doesn't fit: {recipeFit.join('; ')}.</span> : `Runs when it's bought. Needs ${Math.round(rec.needs.memory / 102.4) / 10} GB; this plan has ${d.memory || 'no limit'}.`) : 'A pool recipe that runs when someone buys it.'}</span>
            </label>
        </Section>
        <Section title="What it can run">
            <div className="flex flex-col gap-2">
                {(['both', 'games', 'apps'] as const).map((k) => <RadioCard key={k} name="rk" checked={d.runsKind === k} onChange={() => set({ runsKind: k })} title={k === 'both' ? 'Games and apps' : k === 'games' ? 'Only games' : 'Only apps'} />)}
            </div>
            <div className="flex flex-col gap-2">
                <RadioCard name="rw" checked={!d.onlyThese} onChange={() => set({ onlyThese: false })} title="Everything that's on in the Library" />
                <RadioCard name="rw" checked={d.onlyThese} onChange={() => set({ onlyThese: true })} title="Only these" />
            </div>
            {d.onlyThese && (
                <div className="flex gap-2 flex-wrap items-center pl-[30px]">
                    {d.runsOnly.map((k) => (
                        <span key={k} className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-full bg-zinc-800 border border-zinc-600">{labelOf(k)}
                            <button type="button" aria-label={`Remove ${labelOf(k)}`} onClick={() => set({ runsOnly: d.runsOnly.filter((x) => x !== k) })} className="text-muted-foreground"><XIcon className="size-3.5" /></button></span>
                    ))}
                    <select aria-label="Add" value="" onChange={(e) => e.target.value && set({ runsOnly: [...d.runsOnly, e.target.value] })} className={cn(inputCls, 'h-9')}>
                        <option value="">Add a game, an app or a group…</option>
                        {choices.data?.choices.filter((c) => !d.runsOnly.includes(c.key)).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                </div>
            )}
            <Note>A group includes what's added to it later (a new Minecraft egg is in its group by itself). Something turned off in the Library can't be sold, even if it's picked here. Add server in this pool only offers these.</Note>
        </Section>
        <Section title="Locations">
            <StackTable><table className="w-full text-sm">
                <thead><tr><th>Location (node)</th><th>Price a month</th>{credits && <th>Or in credits</th>}<th>Moving a pool here</th><th>Sold</th></tr></thead>
                <tbody>{d.locations.map((l, i) => {
                    const up = (patch: Partial<Loc>) => set({ locations: d.locations.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                    return (
                        <tr key={l.nodeId} data-node={l.name}>
                            <td>{l.name}</td>
                            <td><input aria-label="Price" value={l.price} onChange={(e) => up({ price: e.target.value })} className={cn(inputCls, 'w-[90px]')} /> {cur}</td>
                            {credits && <td><input aria-label="Credits" value={l.credits} placeholder="none" onChange={(e) => up({ credits: e.target.value.replace(/\D/g, '') })} className={cn(inputCls, 'w-[90px]')} /></td>}
                            <td><select aria-label="Moving here" value={l.moving} onChange={(e) => up({ moving: e.target.value })} className={inputCls}><option value="plan">Changes the plan</option><option value="free">Free</option><option value="no">Not allowed</option></select></td>
                            <td><input type="checkbox" aria-label="Sold" checked={l.sold} onChange={(e) => up({ sold: e.target.checked })} className="size-[18px] accent-blue-600" /></td>
                        </tr>
                    );
                })}</tbody>
            </table></StackTable>
            <Note>One plan, a price per location. Only nodes ticked here can be picked.{credits ? ' Credits: empty means it can\'t be paid with credits; a credit price and no money price means credits only.' : ''}</Note>
        </Section>
        <Section title="Options">
            <StackTable><table className="w-full text-sm">
                <thead><tr><th>Option</th><th>Price a month</th>{credits && <th>Or in credits</th>}<th>Most per pool</th><th>On</th><th /></tr></thead>
                <tbody>{d.options.map((o, i) => {
                    const up = (patch: Partial<Opt>) => set({ options: d.options.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                    const k = OPTION_KINDS.find((x) => x.kind === o.kind)!;
                    return (
                        <tr key={i}>
                            <td>{k.amount ? <span className="inline-flex items-center gap-1.5"><input aria-label="How many" value={o.amount} onChange={(e) => up({ amount: e.target.value.replace(/[^\d.]/g, '') })} className={cn(inputCls, 'w-[64px]')} />{k.label('').replace(/^N /, '')}</span> : k.label(o.amount)}</td>
                            <td><input aria-label="Price" value={o.price} onChange={(e) => up({ price: e.target.value })} className={cn(inputCls, 'w-[90px]')} /> {cur}</td>
                            {credits && <td><input aria-label="Credits" value={o.credits} onChange={(e) => up({ credits: e.target.value.replace(/\D/g, '') })} className={cn(inputCls, 'w-[90px]')} /></td>}
                            <td>{o.kind === 'own_ip' || o.kind === 'questions' ? '1' : <input aria-label="Most" value={o.most} onChange={(e) => up({ most: e.target.value.replace(/\D/g, '') })} className={cn(inputCls, 'w-[64px]')} />}</td>
                            <td><input type="checkbox" aria-label="On" checked={o.sold} onChange={(e) => up({ sold: e.target.checked })} className="size-[18px] accent-blue-600" /></td>
                            <td><Button variant="outline" size="sm" onClick={() => set({ options: d.options.filter((_, j) => j !== i) })}>Remove</Button></td>
                        </tr>
                    );
                })}</tbody>
            </table></StackTable>
            <select aria-label="Add an option" value="" onChange={(e) => {
                const k = OPTION_KINDS.find((x) => x.kind === e.target.value);
                if (k) set({ options: [...d.options, { kind: k.kind, amount: k.amount ?? '1', price: '', credits: '', most: '1', sold: true }] });
            }} className={cn(inputCls, 'self-start')}>
                <option value="">Add an option…</option>
                {OPTION_KINDS.filter((k) => k.amount || !d.options.some((o) => o.kind === k.kind)).map((k) => <option key={k.kind} value={k.kind}>{k.label(k.amount ?? '')}</option>)}
            </select>
            <Note>Added to the same price. Changing them later charges just the difference.</Note>
        </Section>
        <Section title="Paying">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                <label className="flex flex-col gap-1 text-sm">Paid every<select value={d.period} onChange={(e) => set({ period: e.target.value })} className={inputCls}><option value="month">Month</option><option value="quarter">3 months</option><option value="year">Year</option></select></label>
                {field('Cheaper when paid yearly (%)', d.yearlyOff, (v) => set({ yearlyOff: v.replace(/\D/g, '') }))}
                {field('Free days to try it', d.trialDays, (v) => set({ trialDays: v.replace(/\D/g, '') }))}
            </div>
        </Section>
    </div>;
}
