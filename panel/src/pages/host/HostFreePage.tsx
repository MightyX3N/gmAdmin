import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { CheckRow, RadioCard, SelectField } from '@/pages/billing/bits';
import type { Tier } from '@/pages/billing/PoolCard';

type FreeSettings = { counts: 'running' | 'exists', unused: 'reset' | 'carry', carryMax: number, needEmail: boolean, removeAfterDays: number };
type FreeResp = { settings: FreeSettings, emailReady: boolean, first: Tier | null, mode: 'tiers' | 'units' };

const hours = (min: number) => String(+(min / 60).toFixed(2));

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
 * Host area > Free servers: the first tier (where accounts start, at no cost): who can use it and how its time counts
 */
export default function HostFreePage() {
    const swr = useApi<FreeResp>('/hosting/free');
    const [s, setS] = useState<FreeSettings | null>(null);
    const [carry, setCarry] = useState('');
    const data = swr.data;
    useEffect(() => {
        if (!data) return;
        setS(data.settings);
        setCarry(hours(data.settings.carryMax));
    }, [data]);
    const sub = 'The first tier: where accounts start, at no cost.';
    if (!data || !s) return <>
        <PageHeading title="Free servers" sub={sub} />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
    </>;
    const set = (p: Partial<FreeSettings>) => setS({ ...s, ...p });
    const save = async () => {
        if (await act('PUT', '/hosting/free', { ...s, carryMax: Math.round(Number(carry.replace(',', '.')) * 60) }, 'Saved.')) swr.mutate();
    };
    const first = data.first;

    return <>
        <PageHeading title="Free servers" sub={sub} actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save}>Save</Button>} />
        <Section title="The first tier">
            {data.mode === 'units'
                ? <div className="text-sm">Accounts pay per unit: every account has the free pool set in <Link href="/host/pricing" className="underline">Pricing</Link>.</div>
                : first
                    ? <div className="text-sm"><b>{first.name}</b>: {first.gives}{first.time ? `, ${first.time.text}` : ''}{first.locked ? ', locked' : ''}. Change it in <Link href="/host/pricing" className="underline">Pricing</Link>.</div>
                    : <div className="text-sm">There are no tiers yet. <Link href="/host/pricing" className="underline">Add them in Pricing</Link> (like "Free", with 1 GB RAM and 5 GB).</div>}
        </Section>
        <Section title="Who can get one">
            <CheckRow checked={s.needEmail} onChange={(v) => set({ needEmail: v })} title="Email checked"
                hint={data.emailReady ? 'You can also tick Email checked on an account yourself.' : 'Can\'t be used yet: gmAdmin can\'t send the link until email is set up in Settings → Email. Until then it doesn\'t stop anyone. You can also tick Email checked on an account yourself.'} />
            <div className="max-w-[320px]">
                <UnitInput id="fr-remove" label="Remove a server of the first tier not started for" value={String(s.removeAfterDays)} onChange={(v) => set({ removeAfterDays: Number(v.replace(/\D/g, '')) })} unit="days" hint="0: never." />
            </div>
        </Section>
        <Section title="How a time limit counts">
            <div className="flex flex-col gap-2">
                <RadioCard name="fr-counts" checked={s.counts === 'running'} onChange={() => set({ counts: 'running' })} title="Only while a server runs" hint="Stopped time isn't counted." />
                <RadioCard name="fr-counts" checked={s.counts === 'exists'} onChange={() => set({ counts: 'exists' })} title="While a server exists" />
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <SelectField id="fr-unused" label="Unused time" value={s.unused} onChange={(v) => set({ unused: v })}
                    options={[{ value: 'reset', label: 'Resets' }, { value: 'carry', label: 'Carries over' }]} />
                <UnitInput id="fr-carry" label="Carry over at most" value={carry} onChange={setCarry} unit="hours" hint="Only used when time carries over." />
            </div>
            <p className="text-xs text-muted-foreground m-0">A tier's time limit (like 2 h a day) is set on the tier in Pricing.</p>
        </Section>
    </>;
}
