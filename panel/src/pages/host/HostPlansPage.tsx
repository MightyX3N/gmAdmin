import { useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, Tag, StackTable } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { CheckRow, Cr, moneyOf, PERIOD_ADJ, PERIODS, rateText, RadioCard, SelectField, type Plan, type Period } from '@/pages/billing/bits';

type PlansResp = { plans: Plan[], groups: { id: number, name: string }[], games: { id: number, name: string }[], rates: Record<string, number>, name: string };

type Draft = {
    id: number | null, name: string, kind: Plan['kind'], groupId: number | null, whole: boolean,
    memory: number | null, disk: number | null, cpu: number | null, servers: number | null, games: number[] | null,
    prices: Partial<Record<Period, string>>, offered: Record<Period, boolean>, billed: Plan['billed'], onEmpty: Plan['onEmpty'],
    locked: boolean, shareable: boolean, public: boolean, self_pick: boolean, free: boolean,
};
const draftOf = (p: Plan | null, groups: PlansResp['groups']): Draft => ({
    id: p?.id ?? null,
    name: p?.name ?? '',
    kind: p?.kind ?? 'both',
    groupId: p?.groupId ?? groups[0]?.id ?? null,
    whole: p?.whole ?? false,
    memory: p?.memory ?? 4096,
    disk: p?.disk ?? 20480,
    cpu: p?.cpu ?? null,
    servers: p?.servers ?? 1,
    games: p?.games ?? null,
    prices: Object.fromEntries(PERIODS.map((k) => [k, p?.prices[k] !== undefined ? String(p.prices[k]) : ''])),
    offered: Object.fromEntries(PERIODS.map((k) => [k, p ? p.prices[k] !== undefined : k === 'month'])) as Record<Period, boolean>,
    billed: p?.billed ?? 'exists',
    onEmpty: p?.onEmpty ?? 'default',
    locked: p?.locked ?? false,
    shareable: p?.shareable ?? true,
    public: p?.public ?? true,
    self_pick: p?.self_pick ?? true,
    free: p?.free ?? false,
});

const billedText = (p: Plan) => p.free ? 'Free time only' : p.billed === 'running' ? 'Only while running' : 'While owned';

function PlanForm({ draft, setDraft, data, onDone }: { draft: Draft, setDraft: (d: Draft) => void, data: PlansResp, onDone: () => void }) {
    const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
    const [busy, setBusy] = useState(false);
    const openConfirm = useOpenConfirmDialog();
    const monthly = Number(draft.prices.month);
    const save = async () => {
        const prices: Partial<Record<Period, number>> = {};
        for (const k of PERIODS) if (draft.offered[k] && draft.prices[k]?.trim() !== '') prices[k] = Number(String(draft.prices[k]).replace(/[,\s]/g, ''));
        setBusy(true);
        const b = {
            name: draft.name, kind: draft.kind, groupId: draft.groupId, whole: draft.whole, memory: draft.memory, disk: draft.disk,
            cpu: draft.cpu, servers: draft.servers, games: draft.games, prices, billed: draft.billed, onEmpty: draft.onEmpty,
            locked: draft.locked, shareable: draft.shareable, public: draft.public, self_pick: draft.self_pick, free: draft.free,
        };
        const ok = draft.id ? await act('PUT', `/hosting/plans/${draft.id}`, b, 'Plan saved.') : await act('POST', '/hosting/plans', b, 'Plan added.');
        setBusy(false);
        if (ok) onDone();
    };
    const remove = () => openConfirm({
        title: `Remove ${draft.name}?`, message: 'Accounts can\'t pick it anymore. A plan accounts have can\'t be removed.', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/plans/${draft.id}`, undefined, 'Plan removed.')) onDone(); },
    } as any);
    const pickGames = draft.games !== null;

    return (
        <Section title={draft.id ? `Edit plan · ${draft.name || 'Plan'}` : 'New plan'}>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <SelectField id="pl-group" label="Runs on" value={String(draft.groupId ?? '')} onChange={(v) => set({ groupId: Number(v) || null })}
                    options={data.groups.map((g) => ({ value: String(g.id), label: g.name }))} />
                <SelectField id="pl-kind" label="Kind" value={draft.kind} onChange={(v) => set({ kind: v })}
                    options={[{ value: 'both', label: 'Games and apps' }, { value: 'games', label: 'Games only' }, { value: 'apps', label: 'Apps only' }]} />
            </div>
            <div>
                <div className="text-sm font-semibold mb-2">Gives</div>
                <div className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                    <RadioCard name="pl-gives" checked={!draft.whole} onChange={() => set({ whole: false })} title="Set resources" hint="RAM, CPU, storage and a number of servers, below." />
                    <RadioCard name="pl-gives" checked={draft.whole} onChange={() => set({ whole: true })} title="A whole node"
                        hint="A free node from the group below, all of it except what's kept free for the machine. As many servers as the account wants." />
                </div>
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pl-name" className="text-sm font-medium">Name</label><Input id="pl-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></div>
                {!draft.whole && <>
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pl-ram" className="text-sm font-medium">RAM</label><SizeInput id="pl-ram" value={draft.memory} onChange={(v) => set({ memory: v })} /></div>
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pl-disk" className="text-sm font-medium">Storage</label><SizeInput id="pl-disk" value={draft.disk} onChange={(v) => set({ disk: v })} /></div>
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pl-servers" className="text-sm font-medium">Servers</label><Input id="pl-servers" inputMode="numeric" value={draft.servers ?? ''} onChange={(e) => set({ servers: e.target.value === '' ? null : Number(e.target.value) })} /></div>
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <label htmlFor="pl-cpu" className="text-sm font-medium">CPU</label>
                        <div className="flex"><Input id="pl-cpu" inputMode="numeric" className="rounded-r-none" placeholder="No limit" value={draft.cpu ?? ''} onChange={(e) => set({ cpu: e.target.value === '' ? null : Number(e.target.value) })} />
                            <span className="h-10 inline-flex items-center rounded-r-md border border-l-0 bg-secondary px-2 text-sm">%</span></div>
                        <span className="text-xs text-muted-foreground">100 % is one core</span>
                    </div>
                </>}
                <SelectField id="pl-games" label="Games" value={pickGames ? 'pick' : 'all'} onChange={(v) => set({ games: v === 'pick' ? (draft.games ?? []) : null })}
                    options={[{ value: 'all', label: 'All games' }, { value: 'pick', label: 'Pick games…' }]} />
            </div>
            {pickGames && (
                <div className="grid gap-1.5 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] max-h-60 overflow-auto rounded-lg border p-3">
                    {data.games.map((g) => (
                        <CheckRow key={g.id} checked={!!draft.games?.includes(g.id)} title={g.name}
                            onChange={(v) => set({ games: v ? [...(draft.games ?? []), g.id] : (draft.games ?? []).filter((x) => x !== g.id) })} />
                    ))}
                </div>
            )}
            {draft.free ? (
                <p className="text-sm text-muted-foreground m-0">This is the plan of free servers: it's paid with free time, set in <Link href="/host/free" className="underline">Free servers</Link>.
                    Prices below are only used if free time runs out and free servers go on with credits.</p>
            ) : null}
            <div>
                <div className="text-sm font-semibold mb-2">Prices in {data.name} <span className="text-muted-foreground font-normal">(untick a period to not offer it)</span></div>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))]">
                    {PERIODS.map((k) => (
                        <div key={k} className="flex flex-col gap-1.5 min-w-0">
                            <label className="flex gap-2 items-center text-sm"><input type="checkbox" className="size-4 accent-blue-600" checked={draft.offered[k]}
                                onChange={(e) => set({ offered: { ...draft.offered, [k]: e.target.checked } })} /> {PERIOD_ADJ[k]}</label>
                            <Input aria-label={`${PERIOD_ADJ[k]} price in ${data.name}`} inputMode="numeric" disabled={!draft.offered[k]} value={draft.prices[k] ?? ''}
                                onChange={(e) => set({ prices: { ...draft.prices, [k]: e.target.value } })} />
                        </div>
                    ))}
                </div>
                {draft.offered.month && Number.isFinite(monthly) && monthly > 0 && rateText(data.rates, data.name) && (
                    <p className="text-xs text-muted-foreground mt-1.5 mb-0">At your rate ({rateText(data.rates, data.name)}), monthly is {moneyOf(monthly, data.rates)}.</p>
                )}
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                <SelectField id="pl-billed" label="Hourly and daily are billed" value={draft.billed} onChange={(v) => set({ billed: v })}
                    options={[{ value: 'exists', label: 'While the server exists' }, { value: 'running', label: 'Only while it runs' }]} />
                <SelectField id="pl-empty" label="When credits run out" value={draft.onEmpty} onChange={(v) => set({ onEmpty: v })}
                    options={[{ value: 'default', label: 'Use the default (Credits & payments)' }, { value: 'remove', label: 'Remove the servers right away' },
                        { value: 'grace', label: 'Grace period, then remove' }, { value: 'keep', label: 'Keep them, but they can\'t start' }]} />
            </div>
            <CheckRow checked={draft.locked} onChange={(v) => set({ locked: v })} title="Locked"
                hint="Servers on this plan can only be started, stopped and restarted, and have admins, an allowlist and bans. No console, files, plugins or settings." />
            <CheckRow checked={draft.shareable} onChange={(v) => set({ shareable: v })} title="Accounts can share it with others" hint="With invites, from Shared with others." />
            <CheckRow checked={draft.public} onChange={(v) => set({ public: v })} title="Show on the public website"
                hint="Listed automatically on the Plans & pricing block. Untick to keep the plan private; you can still give it to accounts by hand." />
            <CheckRow checked={draft.self_pick} onChange={(v) => set({ self_pick: v })} title="Accounts can pick it themselves" />
            <div className="flex gap-2 flex-wrap">
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy} onClick={save}>Save plan</Button>
                <Button variant="outline" onClick={onDone}>Cancel</Button>
                {draft.id && <Button variant="outline" className="ml-auto text-destructive-inline" onClick={remove}>Remove plan</Button>}
            </div>
        </Section>
    );
}

/**
 * Host area > Plans: what accounts can buy with credits
 */
export default function HostPlansPage() {
    const swr = useApi<PlansResp>('/hosting/plans');
    const [draft, setDraft] = useState<Draft | null>(null);
    const data = swr.data;
    const edit = (p: Plan | null) => {
        if (!data) return;
        setDraft(draftOf(p, data.groups));
        setTimeout(() => document.getElementById('pl-name')?.focus(), 50);
    };

    return <>
        <PageHeading
            title="Plans"
            sub="What accounts can buy with credits. Each plan can be paid hourly, daily, weekly, monthly or yearly."
            actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => edit(null)}><PlusIcon className="size-4 mr-2" />New plan</Button>}
        />
        {!data ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div> : <>
            <Section title="Plans">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Plan</th><th>Gives</th><th>Prices</th><th>Billed</th><th>Public</th><th>Servers</th><th></th></tr></thead>
                        <tbody>
                            {data.plans.map((p) => (
                                <tr key={p.id} className="border-t align-top [&>td]:py-2.5 [&>td]:pr-4" data-plan={p.name}>
                                    <td className="font-semibold">{p.name}{p.locked && <div className="mt-1"><Tag>Locked</Tag></div>}</td>
                                    <td>{p.gives.map((g, i) => <div key={i} className={i === p.gives.length - 1 ? 'text-xs text-muted-foreground' : 'whitespace-nowrap'}>{g}</div>)}</td>
                                    <td>{p.free
                                        ? <><div>Free time</div><Link href="/host/free" className="text-xs underline text-muted-foreground">Free servers</Link></>
                                        : PERIODS.filter((k) => p.prices[k] !== undefined).map((k) => <div key={k} className="whitespace-nowrap"><Cr n={p.prices[k]!} /> / {k}</div>)}
                                    {!p.free && !Object.keys(p.prices).length && <span className="text-muted-foreground">Given by the host</span>}</td>
                                    <td>{billedText(p)}</td>
                                    <td>{p.public ? <Tag tone="green">On the website</Tag> : <Tag>Hidden from website</Tag>}</td>
                                    <td>{p.serverCount}</td>
                                    <td className="text-right"><Button variant="outline" size="sm" className="h-9" onClick={() => edit(p)}>Edit</Button></td>
                                </tr>
                            ))}
                            {!data.plans.length && <tr><td colSpan={7} className="py-3 text-muted-foreground">No plans yet. Without plans, accounts make servers in the pool set in Accounts & hosting.</td></tr>}
                        </tbody>
                    </table>
                </StackTable>
            </Section>
            {draft && <PlanForm draft={draft} setDraft={setDraft} data={data} onDone={() => { setDraft(null); swr.mutate(); }} />}
        </>}
    </>;
}
