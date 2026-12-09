import type { ReactNode } from 'react';
import { CircleDollarSignIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export const PERIODS = ['hour', 'day', 'week', 'month', 'year'] as const;
export type Period = typeof PERIODS[number];
export const PERIOD_ADJ: Record<Period, string> = { hour: 'Hourly', day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' };
export type Prices = Partial<Record<Period, number>>;

export type Plan = {
    id: number, name: string, kind: 'both' | 'games' | 'apps', groupId: number | null, whole: boolean,
    memory: number | null, disk: number | null, cpu: number | null, servers: number | null, games: number[] | null,
    prices: Prices, billed: 'exists' | 'running', onEmpty: 'default' | 'remove' | 'grace' | 'keep',
    locked: boolean, shareable: boolean, public: boolean, self_pick: boolean, free: boolean, gives: string[], accounts: number, serverCount: number,
};

export const num = (n: number) => n.toLocaleString('en-US');

/** A number of credits with the coin before it */
export function Cr({ n, className }: { n: number | string, className?: string }) {
    return (
        <span className={cn('inline-flex items-center gap-1 whitespace-nowrap', className)}>
            <CircleDollarSignIcon className="size-3.5 text-green-300" aria-hidden />{typeof n === 'number' ? num(n) : n}
        </span>
    );
}

/** One of a few choices, as a card with a line under it (the picked one has an amber border) */
export function RadioCard({ name, checked, onChange, title, hint }: { name: string, checked: boolean, onChange: () => void, title: ReactNode, hint?: ReactNode }) {
    return (
        <label className={cn('flex gap-3 items-start p-3 border rounded-[10px] cursor-pointer', checked ? 'border-amber-500' : 'border-border')}>
            <input type="radio" name={name} checked={checked} onChange={onChange} className="size-[18px] mt-0.5 accent-blue-600 shrink-0" />
            <span className="text-sm"><b className="text-foreground">{title}</b>{hint && <><br /><span className="text-xs text-muted-foreground">{hint}</span></>}</span>
        </label>
    );
}

/** A tick box with a line under it */
export function CheckRow({ checked, onChange, title, hint, disabled }: { checked: boolean, onChange: (v: boolean) => void, title: ReactNode, hint?: ReactNode, disabled?: boolean }) {
    return (
        <label className={cn('flex gap-2.5 items-start text-sm', disabled && 'opacity-60')}>
            <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="size-[18px] mt-px accent-blue-600 shrink-0" />
            <span>{title}{hint && <><br /><span className="text-xs text-muted-foreground">{hint}</span></>}</span>
        </label>
    );
}

/** A labelled select */
export function SelectField<T extends string>({ id, label, value, onChange, options, hint }: {
    id: string, label: ReactNode, value: T, onChange: (v: T) => void, options: { value: T, label: string }[], hint?: ReactNode,
}) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{label}</label>
            <select id={id} className="h-10 rounded-md border bg-background px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value as T)}>
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        </div>
    );
}

/** "in 4 h", "in 3 days", "1 Jan" */
export const whenText = (ts: number | null) => {
    if (!ts) return '—';
    const ms = ts - Date.now();
    if (ms <= 0) return 'now';
    if (ms < 3_600_000) return `in ${Math.max(1, Math.round(ms / 60_000))} min`;
    if (ms < 86_400_000) return `in ${Math.round(ms / 3_600_000)} h`;
    return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
/** 1 h 20 min */
export const durText = (ms: number) => {
    const m = Math.max(0, Math.round(ms / 60_000));
    const h = Math.floor(m / 60);
    return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
};
/** What 100 credits are worth in the host's first currency, like "100 credits = $1.00" */
export const rateText = (rates: Record<string, number>, name: string) => {
    const [cur, rate] = Object.entries(rates)[0] ?? [];
    if (!cur) return '';
    const money = (100 / rate).toLocaleString(undefined, { style: 'currency', currency: cur });
    return `100 ${name} = ${money}`;
};
export const moneyOf = (credits: number, rates: Record<string, number>) => {
    const [cur, rate] = Object.entries(rates)[0] ?? [];
    if (!cur) return '';
    return (credits / rate).toLocaleString(undefined, { style: 'currency', currency: cur });
};
