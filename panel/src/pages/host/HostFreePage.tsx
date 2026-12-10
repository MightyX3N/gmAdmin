import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { CheckRow, RadioCard, SelectField } from '@/pages/billing/bits';

type FreeSettings = {
    enabled: boolean, planId: number | null, minutes: number, per: 'day' | 'week' | 'month', perAccount: number, counts: 'running' | 'exists',
    unused: 'reset' | 'carry', carryMax: number, whenUp: 'stop' | 'credits', needEmail: boolean, needLinked: boolean, notPaying: boolean,
    games: number[] | null, removeAfterDays: number,
};
type FreeResp = { settings: FreeSettings, emailReady: boolean, plans: { id: number, name: string, gives: string[], locked: boolean }[], games: { id: number, name: string }[] };

const hours = (min: number) => String(+(min / 60).toFixed(2));
const PER_WORD = { day: 'day', week: 'week', month: 'month' } as const;

/** A number with a word after it (hours, days) */
function UnitInput({ id, label, value, onChange, unit, hint }: { id: string, label: string, value: string, onChange: (v: string) => void, unit: string, hint?: string }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{label}</label>
            <div className="flex"><Input id={id} inputMode="decimal" className="rounded-r-none" value={value} onChange={(e) => onChange(e.target.value)} />
                <span className="h-10 inline-flex items-center rounded-r-md border border-l-0 bg-secondary px-3 text-sm">{unit}</span></div>
            {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        </div>
    );
}

/**
 * Host area > Free servers: every account can have a small server for a set time
 */
export default function HostFreePage() {
    const swr = useApi<FreeResp>('/hosting/free');
    const [s, setS] = useState<FreeSettings | null>(null);
    const [locked, setLocked] = useState(true);
    const [free, setFree] = useState({ minutes: '', carry: '' });
    const data = swr.data;
    useEffect(() => {
        if (!data) return;
        const planId = data.settings.planId ?? data.plans.find((p) => /free/i.test(p.name))?.id ?? data.plans[0]?.id ?? null;
        setS({ ...data.settings, planId });
        setLocked(data.plans.find((p) => p.id === planId)?.locked ?? true);
        setFree({ minutes: hours(data.settings.minutes), carry: hours(data.settings.carryMax) });
    }, [data]);
    if (!data || !s) return <>
        <PageHeading title="Free servers" sub="Give every account a small server for a set time, at no cost." />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
    </>;
    const set = (p: Partial<FreeSettings>) => setS({ ...s, ...p });
    const plan = data.plans.find((p) => p.id === s.planId);
    const save = async () => {
        const minutes = Math.round(Number(free.minutes.replace(',', '.')) * 60);
        const carryMax = Math.round(Number(free.carry.replace(',', '.')) * 60);
        if (await act('PUT', '/hosting/free', { ...s, minutes, carryMax, locked }, 'Saved.')) swr.mutate();
    };
    const pickGames = s.games !== null;

    return <>
        <PageHeading title="Free servers" sub="Give every account a small server for a set time, at no cost."
            actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save}>Save</Button>} />
        {!data.plans.length ? (
            <Section title="Free servers">
                <div className="text-sm">Free servers use a plan for their limits. <Link href="/host/plans" className="underline">Make a plan</Link> (like "Free", with 1 GB RAM and 5 GB) first.</div>
            </Section>
        ) : <>
            <Section title="Free servers">
                <CheckRow checked={s.enabled} onChange={(v) => set({ enabled: v })} title="Accounts get a free server" />
                <CheckRow checked={locked} onChange={setLocked} title="Locked: start, stop, restart, admins, allowlist and bans only"
                    hint={`No console, files, plugins or settings. Set on the ${plan?.name ?? 'free'} plan.`} />
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                    <SelectField id="fr-plan" label="Plan" value={String(s.planId ?? '')} onChange={(v) => { set({ planId: Number(v) }); setLocked(data.plans.find((p) => p.id === Number(v))?.locked ?? locked); }}
                        options={data.plans.map((p) => ({ value: String(p.id), label: p.name }))} />
                    <UnitInput id="fr-time" label="Free time" value={free.minutes} onChange={(v) => setFree({ ...free, minutes: v })} unit="hours" />
                    <SelectField id="fr-per" label="Per" value={s.per} onChange={(v) => set({ per: v })}
                        options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="fr-count" className="text-sm font-medium">Free servers per account</label>
                        <Input id="fr-count" inputMode="numeric" value={s.perAccount} onChange={(e) => set({ perAccount: Number(e.target.value.replace(/\D/g, '')) })} /></div>
                </div>
            </Section>
            <Section title="How the time counts">
                <div className="flex flex-col gap-2">
                    <RadioCard name="fr-counts" checked={s.counts === 'running'} onChange={() => set({ counts: 'running' })} title="Only while the server runs" hint="Stopped time isn't counted." />
                    <RadioCard name="fr-counts" checked={s.counts === 'exists'} onChange={() => set({ counts: 'exists' })} title="While the server exists" />
                </div>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <SelectField id="fr-unused" label="Unused time" value={s.unused} onChange={(v) => set({ unused: v })}
                        options={[{ value: 'reset', label: `Resets every ${PER_WORD[s.per]}` }, { value: 'carry', label: 'Carries over' }]} />
                    <UnitInput id="fr-carry" label="Carry over at most" value={free.carry} onChange={(v) => setFree({ ...free, carry: v })} unit="hours" hint="Only used when time carries over." />
                    <SelectField id="fr-up" label="When the time is up" value={s.whenUp} onChange={(v) => set({ whenUp: v })}
                        options={[{ value: 'stop', label: 'Stop the server' }, { value: 'credits', label: 'Switch to paying with credits, if the account has them' }]} />
                </div>
            </Section>
            <Section title="Who can get one">
                <CheckRow checked={s.needEmail} onChange={(v) => set({ needEmail: v })} title="Email checked"
                    hint={data.emailReady ? 'You can also tick Email checked on an account yourself.' : 'Can\'t be used yet: gmAdmin can\'t send the link until email is set up in Settings → Email. Until then it doesn\'t stop anyone. You can also tick Email checked on an account yourself.'} />
                <CheckRow checked={s.needLinked} onChange={(v) => set({ needLinked: v })} title="Steam or Discord linked" hint="Makes it harder to make many accounts." />
                <CheckRow checked={s.notPaying} onChange={(v) => set({ notPaying: v })} title="Not for accounts that already pay for a plan" />
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <SelectField id="fr-games" label="Games" value={pickGames ? 'pick' : 'all'} onChange={(v) => set({ games: v === 'pick' ? (s.games ?? []) : null })}
                        options={[{ value: 'all', label: 'All games' }, { value: 'pick', label: pickGames && s.games!.length ? data.games.filter((g) => s.games!.includes(g.id)).map((g) => g.name).join(', ') : 'Pick games…' }]} />
                    <UnitInput id="fr-remove" label="Remove a free server not started for" value={String(s.removeAfterDays)} onChange={(v) => set({ removeAfterDays: Number(v.replace(/\D/g, '')) })} unit="days" hint="0: never." />
                </div>
                {pickGames && (
                    <div className="grid gap-1.5 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] max-h-60 overflow-auto rounded-lg border p-3">
                        {data.games.map((g) => (
                            <CheckRow key={g.id} checked={!!s.games?.includes(g.id)} title={g.name}
                                onChange={(v) => set({ games: v ? [...(s.games ?? []), g.id] : (s.games ?? []).filter((x) => x !== g.id) })} />
                        ))}
                    </div>
                )}
            </Section>
            {plan && <p className="text-xs text-muted-foreground m-0">The {plan.name} plan has {plan.gives.slice(0, -1).join(', ') || 'no limits set'}. Change them in <Link href="/host/plans" className="underline">Plans</Link>.</p>}
        </>}
    </>;
}
