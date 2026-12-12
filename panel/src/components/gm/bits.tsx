import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Link } from 'wouter';
import type { ServerSummary } from '@/pages/gmadmin/ServersPage';

/** A page's title, a line under it, and its buttons on the right */
export function PageHeading({ title, sub, actions }: { title: ReactNode, sub?: ReactNode, actions?: ReactNode }) {
    return (
        <div className="flex items-end gap-3 flex-wrap">
            <div className="flex-1 min-w-[240px]">
                <h1 className="m-0 text-[26px] font-bold leading-tight">{title}</h1>
                {sub ? <p className="mt-1 mb-0 text-sm text-muted-foreground">{sub}</p> : null}
            </div>
            {actions ? <div className="flex gap-2 flex-wrap">{actions}</div> : null}
        </div>
    );
}

/** A card with a title and an optional button row */
export function Section({ title, extra, children, className }: { title: ReactNode, extra?: ReactNode, children: ReactNode, className?: string }) {
    return (
        <section className={cn('rounded-xl border bg-card p-4 flex flex-col gap-3 min-w-0', className)}>
            <div className="flex items-center gap-2 flex-wrap">
                <h2 className="m-0 text-base font-semibold flex-1">{title}</h2>
                {extra}
            </div>
            {children}
        </section>
    );
}

const PILLS = {
    online: ['Online', 'bg-green-950 text-green-300'],
    starting: ['Starting', 'bg-amber-950 text-amber-300'],
    stopped: ['Stopped', 'bg-secondary text-muted-foreground'],
    eula: ['Waiting: EULA', 'bg-amber-950 text-amber-300'],
    crashloop: ['Stopped: keeps crashing', 'bg-red-950 text-red-300'],
    failed: ['Install failed', 'bg-red-950 text-red-300'],
    offline: ['Not answering', 'bg-red-950 text-red-300'],
    installing: ['Installing', 'bg-blue-950 text-blue-300'],
    suspended: ['Suspended', 'bg-amber-950 text-amber-300'],
    notset: ['Not set up', 'bg-secondary text-muted-foreground'],
    waiting: ['Waiting for its network folder', 'bg-amber-950 text-amber-300'],
    crashed: ['Stopped unexpectedly', 'bg-red-950 text-red-300'],
    updating: ['Updating', 'bg-blue-950 text-blue-300'],
    backup: ['Backing up', 'bg-blue-950 text-blue-300'],
    removing: ['Removing', 'bg-secondary text-muted-foreground'],
    port: ['Its port is taken', 'bg-red-950 text-red-300'],
} as const;
export type PillKind = keyof typeof PILLS;

export const pillKindOf = (s: ServerSummary): PillKind => {
    //an app: the state its agent says
    const app = (s as { appState?: string }).appState;
    if (app) {
        const map: Record<string, PillKind> = {
            installing: 'installing', running: 'online', starting: 'starting', stopped: 'stopped', waiting: 'waiting',
            failed: 'failed', crashed: 'crashed', updating: 'updating', backup: 'backup', removing: 'removing',
        };
        return map[app] ?? 'stopped';
    }
    if (s.install === 'installing') return 'installing';
    if (s.install === 'install_failed') return 'failed';
    if (s.install === 'suspended') return 'suspended';
    if (s.hold?.reason === 'eula') return 'eula';
    if (s.hold?.reason === 'crashloop') return 'crashloop';
    if ((s as { portTaken?: unknown }).portTaken && !s.running) return 'port';
    if (!s.configured) return 'notset';
    if (!s.running) return 'stopped';
    return s.health === 'ONLINE' ? 'online' : 'starting';
};

/** A server's state as a coloured pill with a dot */
export function StatusPill({ server, kind }: { server?: ServerSummary, kind?: PillKind }) {
    const k = kind ?? (server ? pillKindOf(server) : 'stopped');
    const [text, color] = PILLS[k];
    return (
        <span className={cn('inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-[3px] rounded-full whitespace-nowrap', color)}>
            <span className="size-[7px] rounded-full bg-current" />{text}
        </span>
    );
}

/** A thin usage bar: amber from 75%, red from 90% */
export function Meter({ pct }: { pct: number }) {
    const p = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
    const color = p >= 90 ? 'bg-red-400' : p >= 75 ? 'bg-amber-400' : 'bg-blue-400';
    return <div className="h-1.5 rounded-full bg-secondary overflow-hidden"><div className={cn('h-full rounded-full', color)} style={{ width: `${p}%` }} /></div>;
}

/** Tabs that switch what the page shows (a row of buttons, the picked one filled) */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string, value: T, options: { id: T, label: ReactNode }[], onChange: (id: T) => void }) {
    return (
        <div role="tablist" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-[10px] border bg-background p-1 w-fit max-w-full">
            {options.map((o) => (
                <button key={o.id} type="button" role="tab" aria-selected={value === o.id} onClick={() => onChange(o.id)}
                    className={`rounded-md px-3.5 min-h-9 text-sm font-medium transition-colors ${value === o.id ? 'bg-zinc-700 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
                    {o.label}
                </button>
            ))}
        </div>
    );
}

/** A small rounded label (On, Off, Built in...) */
export function Tag({ children, tone = 'plain' }: { children: ReactNode, tone?: 'plain' | 'blue' | 'green' | 'amber' }) {
    const tones = { plain: 'bg-zinc-700 text-zinc-200', blue: 'bg-blue-900 text-blue-200', green: 'bg-green-900 text-green-200', amber: 'bg-amber-950 text-amber-300' };
    return <span className={cn('inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full whitespace-nowrap', tones[tone])}>{children}</span>;
}

/**
 * A table that turns into one card per row on narrow screens (under 640px): each cell gets its column's name
 * before it, so nothing needs sideways scrolling on a phone
 */
export function StackTable({ children, className }: { children: ReactNode, className?: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const label = () => {
            const heads = [...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
            el.querySelectorAll('tbody tr').forEach((tr) => {
                [...tr.children].forEach((td, i) => {
                    const colspan = Number(td.getAttribute('colspan') ?? 1);
                    const text = colspan > 1 ? '' : heads[i] ?? '';
                    if (td.getAttribute('data-label') !== text) td.setAttribute('data-label', text);
                });
            });
        };
        label();
        const mo = new MutationObserver(label);
        mo.observe(el, { childList: true, subtree: true });
        return () => mo.disconnect();
    });
    return <div ref={ref} className={cn('gm-stack overflow-x-auto', className)}>{children}</div>;
}

/** "‹ Your pools": back to the page this one belongs to */
export function BackLink({ href, children }: { href: string, children: ReactNode }) {
    return (
        <Link href={href} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground w-fit">
            <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>{children}
        </Link>
    );
}

/** A small grey line under a part of a page */
export function Note({ children }: { children: ReactNode }) {
    return <p className="text-xs text-muted-foreground m-0">{children}</p>;
}

/** Numbered steps (how far something is): done in green, the current one in blue */
export function StepList({ steps }: { steps: { text: ReactNode, state: 'done' | 'now' | 'waiting' | 'failed' }[] }) {
    const colour = { done: 'bg-green-900', now: 'bg-blue-900', waiting: 'bg-zinc-700', failed: 'bg-red-900' };
    return (
        <ol className="m-0 p-0 list-none flex flex-col gap-2.5">
            {steps.map((s, i) => (
                <li key={i} className="text-sm flex gap-2.5 items-center" data-state={s.state}>
                    <span className={cn('size-[22px] rounded-full inline-flex items-center justify-center text-xs font-bold shrink-0', colour[s.state])}>{i + 1}</span>
                    <span className="flex-1">{s.text}</span>
                </li>
            ))}
        </ol>
    );
}
