import { txToast } from "@/components/TxToaster";
import { PageHeader } from "@/components/page-header";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
    AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { formatMb, type PoolInfo, type Server } from "./api";

export function Field({ label, hint, children, className }: { label: string, hint?: React.ReactNode, children: React.ReactNode, className?: string }) {
    return (
        <div className={cn("grid gap-1.5 content-start", className)}>
            <Label>{label}</Label>
            {children}
            {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
    );
}

/**
 * A size in MB, typed in MB or GB
 */
export function SizeInput({ value, onChange, allowEmpty, placeholder, id }: {
    value: number | null;
    onChange: (mb: number | null) => void;
    allowEmpty?: boolean;
    placeholder?: string;
    id?: string;
}) {
    const [unit, setUnit] = useState<'MB' | 'GB'>(value !== null && value >= 1024 && value % 1024 === 0 ? 'GB' : 'MB');
    const shown = value === null ? '' : String(unit === 'GB' ? +(value / 1024).toFixed(3) : value);
    const [text, setText] = useState(shown);
    useEffect(() => { setText(shown); }, [value, unit]);
    const commit = (t: string) => {
        setText(t);
        if (t.trim() === '') return onChange(allowEmpty ? null : 0);
        const n = Number(t.replace(',', '.'));
        if (Number.isFinite(n) && n >= 0) onChange(Math.round(unit === 'GB' ? n * 1024 : n));
    };
    return (
        <div className="flex">
            <Input
                id={id}
                inputMode="decimal"
                className="rounded-r-none"
                value={text}
                placeholder={placeholder}
                onChange={(e) => commit(e.target.value)}
            />
            <select
                className="h-10 rounded-r-md border border-l-0 border-input bg-secondary px-2 text-sm"
                value={unit}
                onChange={(e) => setUnit(e.target.value as 'MB' | 'GB')}
                aria-label="Unit"
            >
                <option>MB</option>
                <option>GB</option>
            </select>
        </div>
    );
}

export function UsageBar({ label, used, limit, format = formatMb, hint }: {
    label: string;
    used: number;
    limit: number | null;
    format?: (n: number) => string;
    hint?: string;
}) {
    const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
    return (
        <div className="grid gap-1.5 min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                <span className="font-medium">{label}</span>
                <span className="text-muted-foreground whitespace-nowrap">
                    {format(used)} / {limit === null ? 'Unlimited' : format(limit)}
                </span>
            </div>
            <div className="h-2 rounded-full bg-secondary overflow-hidden">
                <div
                    className={cn("h-full rounded-full transition-all", pct >= 95 ? "bg-destructive" : pct >= 75 ? "bg-warning" : "bg-info")}
                    style={{ width: limit === null ? '0%' : `${pct}%` }}
                />
            </div>
            {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        </div>
    );
}

export function PoolBars({ pool, className }: { pool: PoolInfo, className?: string }) {
    const { limits, used } = pool;
    return (
        <div className={cn("grid gap-4 sm:grid-cols-2 xl:grid-cols-4", className)}>
            <UsageBar label="RAM" used={used.memory} limit={limits.memory} hint="Counts while a server is running" />
            <UsageBar label="Storage" used={used.disk} limit={limits.disk} hint="Counts for every server" />
            <UsageBar label="CPU" used={used.cpu} limit={limits.cpu} format={(n) => `${n}%`} hint="Counts while a server is running (100% = 1 core)" />
            <UsageBar label="Ports" used={used.ports} limit={limits.ports} format={(n) => String(n)} hint="Counts for every server" />
        </div>
    );
}

export const stateInfo = (s: Pick<Server, 'status' | 'state'>) => {
    if (s.status === 'installing') return { label: 'Installing', cls: 'bg-info/15 text-info-inline border-info/40' };
    if (s.status === 'install_failed') return { label: 'Install failed', cls: 'bg-destructive/15 text-destructive-inline border-destructive/40' };
    if (s.status === 'suspended') return { label: 'Suspended', cls: 'bg-warning/15 text-warning-inline border-warning/40' };
    if (s.state === 'running') return { label: 'Online', cls: 'bg-success/15 text-success-inline border-success/40' };
    if (s.state === 'starting') return { label: 'Starting', cls: 'bg-info/15 text-info-inline border-info/40' };
    if (s.state === 'stopping') return { label: 'Stopping', cls: 'bg-warning/15 text-warning-inline border-warning/40' };
    return { label: 'Offline', cls: 'bg-secondary text-muted-foreground border-border' };
};

export function StatusBadge({ server, className }: { server: Pick<Server, 'status' | 'state'>, className?: string }) {
    const info = stateInfo(server);
    return (
        <span className={cn("inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold tracking-wide uppercase", info.cls, className)}>
            <span className={cn("size-1.5 rounded-full bg-current", (server.state === 'starting' || server.status === 'installing') && "animate-pulse")} />
            {info.label}
        </span>
    );
}

export function Empty({ icon, title, children }: { icon: React.ReactNode, title: string, children?: React.ReactNode }) {
    return (
        <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-muted-foreground [&>svg]:size-10">
            {icon}
            <div className="text-base font-medium text-foreground">{title}</div>
            {children}
        </div>
    );
}

export function ConfirmButton({ label, title, message, onConfirm, variant = 'outline-destructive', icon, confirmText, size, ariaLabel }: {
    label: string, size?: any, ariaLabel?: string, title: string, message: React.ReactNode, onConfirm: () => Promise<void> | void,
    variant?: any, icon?: React.ReactNode, confirmText?: string,
}) {
    const [open, setOpen] = useState(false);
    const [typed, setTyped] = useState('');
    return (<>
        <Button variant={variant} size={size} aria-label={ariaLabel} onClick={() => { setTyped(''); setOpen(true); }}>{icon}{size === 'icon' ? null : label}</Button>
        <AlertDialog open={open} onOpenChange={setOpen}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    <AlertDialogDescription asChild><div>{message}</div></AlertDialogDescription>
                </AlertDialogHeader>
                {confirmText && (
                    <Field label={`Type "${confirmText}" to confirm`}>
                        <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
                    </Field>
                )}
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        disabled={!!confirmText && typed !== confirmText}
                        onClick={() => onConfirm()}
                    >{label}</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    </>);
}


/** "0.1.0 (d70ea7a), built 7 Dec 2026, 20:25" in the viewer's own time */
export const buildText = (b: { version: string, commit: string, builtAt: string }) => {
    const when = b.builtAt ? new Date(b.builtAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    return `${b.version}${b.commit ? ` (${b.commit})` : ''}${when ? `, built ${when}` : ''}`;
};

/** Page title in the panel's own style, with actions on the right */
export function PageTitle({ title, icon, children, parentName, parentLink }: { title: string, icon?: React.ReactNode, children?: React.ReactNode, parentName?: string, parentLink?: string }) {
    return (
        <PageHeader title={title} icon={icon} parentName={parentName} parentLink={parentLink}>
            {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
        </PageHeader>
    );
}

export const copyText = (text: string) => {
    navigator.clipboard?.writeText(text)
        .then(() => txToast.success('Copied'))
        .catch(() => txToast.error({ title: 'Error', msg: 'Could not copy' }));
};
