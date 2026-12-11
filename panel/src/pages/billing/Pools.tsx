import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Section, Tag } from '@/components/gm/bits';
import { act, api, formatMb, useApi } from '@/pages/hosting/api';
import { cn } from '@/lib/utils';
import { CheckRow, Cr, RadioCard } from './bits';
import type { PoolFull } from './PoolCard';

export type ExtraPool = {
    id: number, kind: 'test' | 'given' | 'received', label: string,
    size: { memory: number | null, disk: number | null, cpu: number | null, servers: number | null, ports: number | null },
    used: { memory: number, disk: number, cpu: number, ports: number, items: number },
    classId: number | null, className: string | null, endsAt: number | null, price: number, period: string | null, paidUntil: number | null,
    items: { kind: 'server' | 'app', id: string, name: string, memory: number, disk: number, fromMain: boolean }[],
};
export type TestInfo = {
    on: boolean, max: { memory: number, disk: number, cpu: number, servers: number, days: number }, paid: boolean,
    perDay: { memory: number, disk: number, item: number }, blocked: string | null,
    waiting: { id: number, memory: number, disk: number, servers: number, days: number, price: number } | null, classes: string[],
    toPay?: { url: string, memory: number, disk: number, servers: number, days: number } | null,
};
export type Transfer = {
    id: number, kind: 'server' | 'app' | 'pool' | 'main', what: any, from: string, to: string, upgrade: 'sender' | 'receiver' | null, paid: number,
    tier: { name: string, price: number, period: string | null } | null, fits: boolean, needs: any, status: string, fromHost?: boolean,
};
export type PoolsResp = { main: PoolFull, pools: ExtraPool[], test: TestInfo, transfers: { incoming: Transfer[], outgoing: Transfer[] } };
export const usePools = () => useApi<PoolsResp>('/gmadmin/pools', { refreshInterval: 30_000 });

const PERIOD_NOUN: Record<string, string> = { hour: 'hour', day: 'day', week: 'week', month: 'month', year: 'year' };
const dayText = (ts: number) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
/** "1 d 23 h left" */
export const leftText = (ts: number) => {
    const ms = Math.max(0, ts - Date.now());
    const d = Math.floor(ms / 86_400_000);
    const h = Math.floor((ms % 86_400_000) / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    return d ? `${d} d ${h} h left` : h ? `${h} h ${m} min left` : `${m} min left`;
};
export const poolName = (p: Pick<ExtraPool, 'kind' | 'label'>) => p.kind === 'test' ? 'Test pool' : p.label;
const itemsText = (n: number) => n === 1 ? '1 server or app' : `${n} servers and apps`;

function Bar({ label, used, limit, format, amber }: { label: string, used: number, limit: number | null, format: (n: number) => string, amber?: boolean }) {
    const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <div className="flex justify-between gap-2 text-sm"><span>{label}</span><span className="text-muted-foreground whitespace-nowrap">{format(used)} of {limit === null ? 'no limit' : format(limit)}</span></div>
            <div className="h-2 rounded-full bg-secondary overflow-hidden">
                <div className={cn('h-full rounded-full', pct >= 95 ? 'bg-destructive' : pct >= 75 ? 'bg-warning' : amber ? 'bg-amber-500' : 'bg-info')} style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

/** A pool as a card: its name, its tag, a line, buttons, and its bars */
function PoolBox({ name, tag, tone, line, right, used, size, amber }: {
    name: string, tag: string, tone: 'blue' | 'amber' | 'green', line?: React.ReactNode, right?: React.ReactNode,
    used: { memory: number, disk: number, items: number }, size: { memory: number | null, disk: number | null, servers: number | null }, amber?: boolean,
}) {
    return (
        <div className={cn('rounded-xl border bg-card p-4 flex flex-col gap-2.5', amber && 'border-amber-800')} data-pool={name}>
            <div className="flex gap-2 items-center flex-wrap">
                <b>{name}</b><Tag tone={tone}>{tag}</Tag>{line}
                <div className="flex-1" />{right}
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                <Bar label="RAM" used={used.memory} limit={size.memory} format={formatMb} amber={amber} />
                <Bar label="Storage" used={used.disk} limit={size.disk} format={formatMb} amber={amber} />
                <Bar label="Servers and apps" used={used.items} limit={size.servers} format={String} amber={amber} />
            </div>
        </div>
    );
}

/** Credits & billing: the main pool and every extra pool, with Upgrade, Transfer and Cancel */
export function YourPools({ d, renewal, mine, onDone }: { d: PoolsResp, renewal?: { at: number, price: number } | null, mine: boolean, onDone: () => void }) {
    const [transfer, setTransfer] = useState<{ kind: 'main' | 'pool', id?: number, label: string } | null>(null);
    const m = d.main;
    const cancel = async (p: ExtraPool) => {
        if (await act('POST', `/gmadmin/pools/${p.id}/cancel`, {}, `${p.label} ends on ${dayText(p.paidUntil!)}.`)) onDone();
    };
    return (
        <Section title="Your pools">
            <PoolBox name="Your pool" tag={m.name} tone="blue" used={{ memory: m.used.memory, disk: m.used.disk, items: m.used.servers }} size={m.limits}
                line={<span className="text-xs text-muted-foreground">Main{renewal ? <> · renews {dayText(renewal.at)} for <Cr n={renewal.price} /></> : ''}</span>}
                right={mine && <>
                    <Button variant="outline" size="sm" className="h-9" onClick={() => setTransfer({ kind: 'main', label: 'your pool' })}>Transfer</Button>
                </>} />
            {d.pools.map((p) => {
                const test = p.kind === 'test';
                const line = test ? (p.endsAt ? <span className="text-sm text-amber-300">{leftText(p.endsAt)}</span> : null)
                    : p.kind === 'given' ? <span className="text-xs text-muted-foreground">Given by the host · {p.endsAt ? `ends ${dayText(p.endsAt)}` : 'no end'}</span>
                        : <span className="text-xs text-muted-foreground">{p.price && p.period ? <>You pay <Cr n={p.price} /> a {PERIOD_NOUN[p.period]}{p.endsAt ? ` · ends ${dayText(p.endsAt)}` : p.paidUntil ? ` · next ${dayText(p.paidUntil)}` : ''}</> : p.endsAt ? `Ends ${dayText(p.endsAt)}` : 'No end'}</span>;
                return (
                    <PoolBox key={p.id} name={test ? 'Test pool' : p.kind === 'given' ? 'Extra pool' : p.label} tag={test ? 'TEST' : p.kind === 'received' && p.label.startsWith('From ') ? 'Extra pool' : p.label}
                        tone={test ? 'amber' : p.kind === 'given' ? 'green' : 'blue'} amber={test}
                        used={{ memory: p.used.memory, disk: p.used.disk, items: p.used.items }} size={p.size} line={line}
                        right={mine && <>
                            <Button variant="outline" size="sm" className="h-9" onClick={() => setTransfer({ kind: 'pool', id: p.id, label: p.label })}>Transfer</Button>
                            {p.price > 0 && !p.endsAt && <Button variant="outline" size="sm" className="h-9" onClick={() => cancel(p)}>Cancel</Button>}
                        </>} />
                );
            })}
            {d.pools.length > 0 && <p className="text-xs text-muted-foreground m-0">Cancel: the pool ends at its next payment, not before. When an extra pool ends, what is in it is deleted unless you move it to another pool first; you are warned a day and an hour before.</p>}
            {transfer && <TransferPoolDialog what={transfer} onClose={(done) => { setTransfer(null); if (done) onDone(); }} />}
        </Section>
    );
}

/** Add server: the extra pools next to the main pool card (the test pool with its time left) */
export function ExtraPoolCards({ d }: { d: PoolsResp | undefined }) {
    if (!d?.pools.length) return null;
    return <>{d.pools.map((p) => {
        const test = p.kind === 'test';
        return (
            <PoolBox key={p.id} name={test ? 'Test pool' : p.label} tag={test ? 'TEST' : p.kind === 'given' ? 'Extra pool' : 'Extra pool'} tone={test ? 'amber' : p.kind === 'given' ? 'green' : 'blue'} amber={test}
                used={{ memory: p.used.memory, disk: p.used.disk, items: p.used.items }} size={p.size}
                line={<>{p.endsAt && <span className={cn('text-sm', test ? 'text-amber-300' : 'text-muted-foreground')}>{leftText(p.endsAt)}</span>}
                    <span className="text-xs text-muted-foreground">{test ? (p.price ? 'Paid per day' : 'Free') + ' · asked for, given by the host' : p.kind === 'given' ? 'Given by the host' : ''}</span></>} />
        );
    })}</>;
}

/** Credits & billing → Test pool: ask for one (sliders), or see the request waiting */
export function TestPoolAsk({ info, name, onDone }: { info: TestInfo, name: string, onDone: () => void }) {
    const mx = info.max;
    const gbStep = (mb: number) => mb >= 4096 ? 1024 : 512;
    const [ask, setAsk] = useState({ memory: Math.min(mx.memory, Math.max(512, Math.round(mx.memory / 2 / 512) * 512)), disk: Math.min(mx.disk, Math.max(1024, Math.round(mx.disk / 2 / 1024) * 1024)), servers: Math.max(1, Math.ceil(mx.servers / 2)), days: Math.min(2, mx.days) });
    if (!info.on) return null;
    const price = info.paid ? Math.ceil(ask.memory / 1024 * info.perDay.memory + ask.disk / 1024 * info.perDay.disk + ask.servers * info.perDay.item) : 0;
    const send = async () => { if (await act('POST', '/gmadmin/pools/test', ask, 'Asked for a test pool.')) onDone(); };
    const takeBack = async () => { if (await act('DELETE', '/gmadmin/pools/test', undefined, 'Taken back.')) onDone(); };
    const slider = (key: 'memory' | 'disk' | 'servers', label: string, max: number, step: number, text: (v: number) => string) => (
        <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex justify-between text-sm"><label htmlFor={`tp-${key}`}>{label}</label><b>{text(ask[key])}</b></div>
            <input id={`tp-${key}`} type="range" min={key === 'servers' ? 1 : step} max={max} step={step} value={ask[key]} aria-label={label}
                onChange={(e) => setAsk({ ...ask, [key]: Number(e.target.value) })} className="accent-blue-600" />
        </div>
    );
    const sizeLine = (s: { memory: number, disk: number, servers: number, days: number }) => `${formatMb(s.memory)} RAM · ${formatMb(s.disk)} storage · ${itemsText(s.servers)} · ${s.days} day${s.days === 1 ? '' : 's'}`;
    return (
        <Section title="Test pool">
            {info.toPay ? (
                <div className="rounded-xl border bg-card p-4 flex gap-2.5 items-center flex-wrap">
                    <Tag tone="green">Accepted</Tag>
                    <span className="text-sm">{sizeLine(info.toPay)}. It starts when it is paid.</span>
                    <div className="flex-1" />
                    <a href={info.toPay.url} className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white">Pay for it</a>
                </div>
            ) : info.waiting ? (
                <div className="rounded-xl border bg-card p-4 flex gap-2.5 items-center flex-wrap">
                    <Tag tone="amber">Waiting for the host</Tag>
                    <span className="text-sm">{sizeLine(info.waiting)}</span>
                    <div className="flex-1" />
                    <Button variant="outline" onClick={takeBack}>Take it back</Button>
                </div>
            ) : info.blocked ? <p className="text-sm text-muted-foreground m-0">{info.blocked}</p> : <>
                <p className="text-sm text-muted-foreground m-0">Try things with more than your pool has, for a while. Up to {formatMb(mx.memory)} RAM, {formatMb(mx.disk)} storage, {itemsText(mx.servers)}, {mx.days} day{mx.days === 1 ? '' : 's'}.</p>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    {slider('memory', 'RAM', mx.memory, gbStep(mx.memory), formatMb)}
                    {slider('disk', 'Storage', mx.disk, 1024, formatMb)}
                    {slider('servers', 'Servers and apps', mx.servers, 1, String)}
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <label htmlFor="tp-days" className="text-sm">For</label>
                        <select id="tp-days" className="h-10 rounded-md border bg-background px-3 text-sm" value={ask.days} onChange={(e) => setAsk({ ...ask, days: Number(e.target.value) })}>
                            {Array.from({ length: mx.days }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} day{n === 1 ? '' : 's'}</option>)}
                        </select>
                    </div>
                </div>
                <div className="rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[220px]">{price ? <><Cr n={price} /> a day, paid on the billing site each day it runs.</> : 'Free.'} The host looks at it first; you see it here when it is given.</span>
                    <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={send}>Ask for a test pool</Button>
                </div>
            </>}
        </Section>
    );
}

/** Transfer a whole pool (Credits & billing → Transfer) */
function TransferPoolDialog({ what, onClose }: { what: { kind: 'main' | 'pool', id?: number, label: string }, onClose: (done: boolean) => void }) {
    const [to, setTo] = useState('');
    const send = async () => {
        if (await act('POST', '/gmadmin/transfers', { kind: what.kind, id: what.id, to }, `Sent to ${to}. It is theirs when they accept.`)) onClose(true);
    };
    return (
        <Dialog open onOpenChange={(o) => !o && onClose(false)}>
            <DialogContent className="max-w-[640px]">
                <DialogHeader>
                    <DialogTitle>{what.kind === 'main' ? 'Transfer your pool' : `Transfer the pool "${what.label}"`}</DialogTitle>
                    <DialogDescription>The pool and everything in it become theirs. If it costs credits, they pay from its next payment.</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="tpool-to" className="text-sm">To</label>
                    <input id="tpool-to" className="h-10 rounded-md border bg-background px-3 text-sm" value={to} onChange={(e) => setTo(e.target.value)} />
                    <span className="text-xs text-muted-foreground">Their name or email.</span>
                </div>
                {what.kind === 'main' && <p className="text-xs text-muted-foreground m-0">Your main pool: you get a new one on the first tier, empty.</p>}
                <DialogFooter>
                    <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
                    <Button className="bg-blue-600 hover:bg-blue-500 text-white" disabled={!to.trim()} onClick={send}>Send</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Transfer a server or app (its Settings → Transfer): says when it doesn't fit, and who pays the upgrade */
export function TransferItemDialog({ kind, id, name, onClose }: { kind: 'server' | 'app', id: string, name: string, onClose: (done: boolean) => void }) {
    const [to, setTo] = useState('');
    const [check, setCheck] = useState<any>(null);
    const [who, setWho] = useState<'sender' | 'receiver'>('sender');
    useEffect(() => {
        setCheck(null);
        if (!to.trim()) return;
        const t = setTimeout(() => {
            api('GET', `/gmadmin/transfers/check?kind=${kind}&id=${encodeURIComponent(id)}&to=${encodeURIComponent(to.trim())}`).then(setCheck).catch(() => setCheck(null));
        }, 400);
        return () => clearTimeout(t);
    }, [to, kind, id]);
    const needs = check && check.found && !check.fits ? check.needs : null;
    const send = async () => {
        if (await act('POST', '/gmadmin/transfers', { kind, id, to, upgrade: needs ? (needs.kind === 'units' ? 'receiver' : who) : undefined }, `Sent to ${to}. It is theirs when they accept.`)) onClose(true);
    };
    const price = check?.price;
    return (
        <Dialog open onOpenChange={(o) => !o && onClose(false)}>
            <DialogContent className="max-w-[640px]">
                <DialogHeader>
                    <DialogTitle>Transfer {name}</DialogTitle>
                    <DialogDescription>It becomes theirs, in one of their pools. You lose access to it (they can keep you as an admin when they accept).</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="titem-to" className="text-sm">To</label>
                    <input id="titem-to" className="h-10 rounded-md border bg-background px-3 text-sm" value={to} onChange={(e) => setTo(e.target.value)} />
                    <span className="text-xs text-muted-foreground">{check && !check.found ? 'No account with that name or email.' : 'Their name or email.'}</span>
                </div>
                {needs && <>
                    <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-3 text-sm">
                        It doesn't fit in {check.username}'s pool. {needs.kind === 'tier' ? `It fits when their pool is ${needs.name}.` : `It fits when their pool is ${formatMb(needs.size.memory)} RAM and ${formatMb(needs.size.disk)} storage.`}
                    </div>
                    {needs.kind === 'tier' ? (
                        <div className="flex flex-col gap-2">
                            <RadioCard name="tsu" checked={who === 'sender'} onChange={() => setWho('sender')} title="I pay the upgrade"
                                hint={price?.period ? <>Their pool becomes {needs.name} now; you pay <Cr n={price.price} /> for this {PERIOD_NOUN[price.period]}. After that they pay, or cancel.</> : `Their pool becomes ${needs.name} now.`} />
                            <RadioCard name="tsu" checked={who === 'receiver'} onChange={() => setWho('receiver')} title="They decide"
                                hint={price?.period ? <>When they accept, they are asked to upgrade to {needs.name} (<Cr n={price.price} /> a {PERIOD_NOUN[price.period]}).</> : `When they accept, they are asked to upgrade to ${needs.name}.`} />
                        </div>
                    ) : <p className="text-xs text-muted-foreground m-0">When they accept, they make their pool that big.</p>}
                </>}
                <DialogFooter>
                    <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
                    <Button className="bg-blue-600 hover:bg-blue-500 text-white" disabled={!check?.found} onClick={send}>Send</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Shared with others → Given to you: transfers waiting for this account */
export function GivenToYou({ d, onDone }: { d: PoolsResp, onDone: () => void }) {
    const out = d.transfers.outgoing;
    if (!d.transfers.incoming.length && !out.length) return null;
    return (
        <Section title="Given to you">
            {d.transfers.incoming.map((t) => <Incoming key={t.id} t={t} pools={d.pools} onDone={onDone} />)}
            {out.map((t) => (
                <div key={t.id} className="rounded-xl border bg-card p-4 flex gap-2.5 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[220px]">You are giving <b>{t.what?.name ?? 'it'}</b> to {t.to}. Waiting for them to accept.</span>
                    <Button variant="outline" onClick={async () => { if (await act('POST', `/gmadmin/transfers/${t.id}/drop`, {}, 'Taken back.')) onDone(); }}>Take it back</Button>
                </div>
            ))}
        </Section>
    );
}

function Incoming({ t, pools, onDone }: { t: Transfer, pools: ExtraPool[], onDone: () => void }) {
    const [into, setInto] = useState<string>('main');
    const [keep, setKeep] = useState(t.kind !== 'server' && t.kind !== 'app');
    const item = t.kind === 'server' || t.kind === 'app';
    const fromHost = !!t.fromHost;
    const who = fromHost ? 'the host' : t.from;
    const upgradeNeeded = item && into === 'main' && !t.fits;
    const accept = async () => {
        if (await act('POST', `/gmadmin/transfers/${t.id}/accept`, { intoPoolId: into === 'main' ? null : Number(into), keepAdmin: keep }, 'Accepted.')) onDone();
    };
    const decline = async () => { if (await act('POST', `/gmadmin/transfers/${t.id}/drop`, {}, 'Declined.')) onDone(); };
    const w = t.what ?? {};
    return (
        <div className="rounded-xl border bg-card p-4 flex flex-col gap-2.5" data-transfer={t.id}>
            <div className="flex gap-2 items-center flex-wrap">
                <b>{fromHost ? `The host gives you ${item ? `a ${t.kind}` : 'a pool'}` : `${t.from} wants to give you ${item ? `a ${t.kind}` : 'a pool'}`}</b>
                <Tag tone={item ? 'plain' : t.kind === 'pool' && w.kind === 'given' ? 'green' : 'blue'}>{w.name ?? '?'}</Tag>
                <span className="text-xs text-muted-foreground">{item ? `${formatMb(w.memory)} RAM · ${formatMb(w.disk)}` : w.size ? `${formatMb(w.size.memory)} RAM · ${formatMb(w.size.disk)} · ${itemsText(w.size.servers ?? 0)}${w.items !== undefined ? ` · ${Array.isArray(w.items) ? w.items.length : w.items} in it` : ''}` : ''}</span>
            </div>
            {item && (
                <div className="flex flex-col gap-1.5 max-w-[320px]">
                    <label htmlFor={`into-${t.id}`} className="text-sm">Into</label>
                    <select id={`into-${t.id}`} className="h-10 rounded-md border bg-background px-3 text-sm" value={into} onChange={(e) => setInto(e.target.value)}>
                        <option value="main">Your pool</option>
                        {pools.map((p) => <option key={p.id} value={p.id}>Extra pool: {poolName(p)}</option>)}
                    </select>
                </div>
            )}
            {upgradeNeeded && t.needs && (
                <p className="text-sm m-0">{t.upgrade === 'sender' && t.paid
                    ? <>It doesn't fit in your pool. {t.from} pays the upgrade to <b>{t.needs.name}</b> for this {PERIOD_NOUN[t.tier?.period ?? 'month']}; after that you pay <Cr n={t.tier?.price ?? 0} /> a {PERIOD_NOUN[t.tier?.period ?? 'month']}, or cancel.</>
                    : t.needs.kind === 'tier' ? <>It doesn't fit in your pool. Accepting upgrades your pool to <b>{t.needs.name}</b>{t.tier?.period ? <> for <Cr n={t.tier.price} /> a {PERIOD_NOUN[t.tier.period]} (now, then each {PERIOD_NOUN[t.tier.period]})</> : ''}.</>
                        : <>It doesn't fit in your pool. Accepting makes your pool {formatMb(t.needs.size.memory)} RAM and {formatMb(t.needs.size.disk)} storage (<Cr n={t.needs.price} /> a {PERIOD_NOUN[t.needs.period]}).</>}</p>
            )}
            {!item && t.kind !== 'pool' && w.price ? <p className="text-sm m-0">{w.paidUntil ? `It is paid until ${dayText(w.paidUntil)}. After that you pay ` : 'You pay '}<Cr n={w.price} /> a {PERIOD_NOUN[w.period] ?? w.period}; cancel any time before.</p> : null}
            {t.kind === 'pool' && w.price ? <p className="text-sm m-0">{w.paidUntil ? `It is paid until ${dayText(w.paidUntil)}. After that you pay ` : 'You pay '}<Cr n={w.price} /> a {PERIOD_NOUN[w.period] ?? w.period}; cancel any time before.</p> : null}
            <CheckRow checked={keep} onChange={setKeep} title={`Keep ${who} as an admin${item ? '' : ' of its servers'}`} hint={item ? 'With the same permissions as now. You can change or remove them later.' : undefined} />
            <div className="flex gap-2 flex-wrap">
                <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={accept}>{upgradeNeeded && !(t.upgrade === 'sender' && t.paid) ? 'Accept and upgrade' : 'Accept'}</Button>
                <Button variant="outline" onClick={decline}>Decline</Button>
            </div>
        </div>
    );
}

/** Add server / Add app: which pool it is made in */
export function PoolSelect({ d, value, onChange, id = 'pool-pick' }: { d: PoolsResp | undefined, value: string, onChange: (v: string) => void, id?: string }) {
    if (!d || !d.pools.length) return null;
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">Pool</label>
            <select id={id} className="h-10 rounded-md border bg-background px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
                <option value="main">Your pool</option>
                {d.pools.map((p) => <option key={p.id} value={String(p.id)}>{poolName(p)}</option>)}
            </select>
        </div>
    );
}
/** What is left in the pool picked: RAM, storage */
export const leftIn = (d: PoolsResp | undefined, value: string) => {
    if (!d) return null;
    if (value === 'main') {
        const m = d.main;
        return { memory: m.limits.memory === null ? null : Math.max(0, m.limits.memory - m.used.memory), disk: m.limits.disk === null ? null : Math.max(0, m.limits.disk - m.used.disk), pool: null as ExtraPool | null };
    }
    const p = d.pools.find((x) => String(x.id) === value);
    if (!p) return null;
    return { memory: p.size.memory === null ? null : Math.max(0, p.size.memory - p.used.memory), disk: p.size.disk === null ? null : Math.max(0, p.size.disk - p.used.disk), pool: p };
};

/** A server's or app's Settings: the pool it is in, and moving it to another */
export type ItemPool = {
    poolId: number | null, fromMain: boolean, mainMemory: number | null, memory: number,
    /** whether it fits in the main pool at the size it has now, and the nearest upgrade when not */
    fitsMain: boolean, upgrade: any, mainRoom: number | null,
};
export function ItemPoolCard({ kind, id, info, pools, onDone }: { kind: 'server' | 'app', id: string, info: ItemPool, pools: PoolsResp | undefined, onDone: () => void }) {
    if (!pools) return null;
    const move = async (poolId: number | null, opts: { keep?: boolean, upgrade?: any } = {}, done?: string) => {
        if (await act('POST', '/gmadmin/pools/move', { kind, id, poolId, ...opts }, done ?? 'Moved.')) onDone();
    };
    const test = pools.pools.find((p) => p.kind === 'test');
    const inPool = info.poolId === null ? null : pools.pools.find((p) => p.id === info.poolId) ?? null;
    const others = pools.pools.filter((p) => p.id !== info.poolId && p.kind !== 'test');
    const up = info.upgrade;
    const upPrice = up?.kind === 'tier' ? (up.prices.month !== undefined ? { period: 'month', price: up.prices.month } : Object.entries(up.prices).map(([period, price]) => ({ period, price: price as number }))[0]) : null;
    //an upgrade is bought on the billing site; then it can move back at its size
    const upgradeButton = up?.buyUrl ? (
        <a href={up.buyUrl} className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white">
            {up.kind === 'tier' ? `Upgrade to ${up.name} first` : `Make my pool ${formatMb(up.size.memory)} first`}
        </a>
    ) : null;
    const upLine = up ? <p className="text-xs text-muted-foreground m-0">{up.kind === 'tier'
        ? <>{up.name} is the nearest tier it fits in{upPrice ? <> (<Cr n={upPrice.price} /> a {PERIOD_NOUN[upPrice.period]})</> : ''}.</>
        : <>Your pool becomes {formatMb(up.size.memory)} RAM and {formatMb(up.size.disk)} storage (<Cr n={up.price} /> a {PERIOD_NOUN[up.period]}).</>}</p> : null;
    const endsTag = inPool?.endsAt ? ` · ends in ${leftText(inPool.endsAt).replace(' left', '')}` : '';
    return (
        <div className={cn('rounded-xl border bg-card p-4 flex flex-col gap-2.5', inPool?.kind === 'test' && 'border-amber-800')} data-testid="item-pool">
            <div className="flex gap-2 items-center flex-wrap"><b>Pool</b>
                {inPool ? <Tag tone={inPool.kind === 'test' ? 'amber' : inPool.kind === 'given' ? 'green' : 'blue'}>{poolName(inPool)}{endsTag}</Tag> : <Tag tone="blue">Your pool</Tag>}
            </div>
            {!inPool && <>
                <p className="text-sm m-0">It is in your pool ({formatMb(info.memory)} RAM).{test ? ` You have a test pool${test.endsAt ? ` until ${dayText(test.endsAt)}` : ''}: move it there to try it with more.` : ''}</p>
                {(test || others.length > 0) && <div className="flex gap-2 flex-wrap">
                    {test && <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={() => move(test.id)}>Move to the test pool</Button>}
                    {others.map((p) => <Button key={p.id} variant="outline" onClick={() => move(p.id)}>Move to {poolName(p)}</Button>)}
                </div>}
                {test && <p className="text-xs text-muted-foreground m-0">It keeps its place in your pool. While it is in the test pool you can give it more RAM and storage; when the test ends it is back in your pool with {formatMb(info.memory)}, as before.</p>}
            </>}
            {inPool && info.fromMain && <>
                <p className="text-sm m-0">It has {formatMb(info.memory)} RAM in the {poolName(inPool).toLowerCase()}.{info.memory !== info.mainMemory ? (info.fitsMain
                    ? ` Your pool has room for it at this size too.`
                    : ` Your pool has room for ${formatMb(info.mainRoom ?? 0)}, so it doesn't fit there at this size.`) : ''}</p>
                <div className="flex gap-2 flex-wrap">
                    {info.memory !== info.mainMemory && (info.fitsMain
                        ? <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={() => move(null, { keep: true })}>Back to your pool with {formatMb(info.memory)}</Button>
                        : upgradeButton)}
                    <Button variant="outline" onClick={() => move(null)}>Back to your pool with {formatMb(info.mainMemory ?? 0)}</Button>
                </div>
                {info.memory !== info.mainMemory && !info.fitsMain && upLine}
            </>}
            {inPool && !info.fromMain && <>
                <p className="text-sm m-0">{inPool.endsAt
                    ? `It was made in ${inPool.kind === 'test' ? 'the test pool' : `"${inPool.label}"`}, so it is deleted when it ends (${new Date(inPool.endsAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}). Move it to your pool to keep it.`
                    : `It is in "${inPool.label}".`}</p>
                <div className="flex gap-2 flex-wrap">
                    {info.fitsMain ? <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={() => move(null)}>Move to your pool</Button> : upgradeButton}
                    {others.map((p) => <Button key={p.id} variant="outline" onClick={() => move(p.id)}>Move to {poolName(p)}</Button>)}
                </div>
                {!info.fitsMain && upLine}
                {inPool.endsAt && <p className="text-xs text-muted-foreground m-0">If it doesn't fit in your pool, this asks you to upgrade first. You are warned a day and an hour before it ends.</p>}
            </>}
        </div>
    );
}
