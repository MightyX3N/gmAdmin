import { useState } from 'react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { api } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { CheckRow } from '@/pages/billing/bits';
import { Section } from '@/components/gm/bits';
import { GameTile } from '@/components/gm/GameTile';
import { gb } from './poolsApi';

type Into = { id: number, label: string, fits: boolean, why: string };
type Transfer = {
    id: number; kind: 'server' | 'app' | 'pool'; from: string; to: string; at: number;
    what: any & { name: string, into?: Into[] };
};
export type Transfers = { incoming: Transfer[], outgoing: Transfer[] };

function Incoming({ t, onChange }: { t: Transfer, onChange: () => void }) {
    const into = t.what?.into ?? [];
    const [pick, setPick] = useState<number | null>(into.find((p: Into) => p.fits)?.id ?? into[0]?.id ?? null);
    const [keep, setKeep] = useState(true);
    const [busy, setBusy] = useState(false);
    const chosen = into.find((p: Into) => p.id === pick);
    const act = async (accept: boolean) => {
        setBusy(true);
        try {
            if (accept) await api('POST', `/gmadmin/transfers/${t.id}/accept`, { intoPoolId: pick, keepAdmin: keep });
            else await api('POST', `/gmadmin/transfers/${t.id}/drop`, {});
            txToast.success(accept ? 'It is yours now.' : 'Declined.');
            onChange();
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    if (t.kind === 'pool') {
        const w = t.what ?? {};
        const pay = w.paidUntil ? `paid until ${new Date(w.paidUntil).toLocaleDateString()}, then ${w.price ? `${(w.price / 100).toFixed(2)}` : ''}${w.credits ? `${w.price ? ' or ' : ''}${w.credits} credits` : ''} a month from you; cancel any time before` : 'given by the host';
        return (
            <div className="rounded-xl border bg-card p-4 flex flex-col gap-2.5" data-transfer={t.id}>
                <div className="text-sm"><b>{t.from}</b> wants to give you a pool</div>
                <div className="text-sm">{w.name} · {w.plan || 'Pool'} · {w.used?.items ?? 0} server{w.used?.items === 1 ? '' : 's'} in it · {pay}.</div>
                <CheckRow checked={keep} onChange={setKeep} title={`Keep ${t.from} as an admin of its servers`} />
                <div className="flex gap-2 flex-wrap"><Button disabled={busy} onClick={() => act(true)}>Accept</Button><Button variant="outline" disabled={busy} onClick={() => act(false)}>Decline</Button></div>
            </div>
        );
    }
    return (
        <div className="rounded-xl border bg-card p-4 flex flex-col gap-2.5" data-transfer={t.id}>
            <div className="text-sm"><b>{t.from}</b> wants to give you {t.kind === 'app' ? 'an app' : 'a server'}</div>
            <div className="flex gap-2.5 items-center">
                <GameTile name={t.what?.game ?? t.what?.name ?? '?'} size={36} />
                <div><b>{t.what?.name}</b><div className="text-xs text-muted-foreground">{gb(t.what?.memory)} · {gb(t.what?.disk)}{t.what?.node ? ` · ${t.what.node}` : ''}</div></div>
            </div>
            {into.length ? (
                <label className="flex flex-col gap-1 max-w-[320px] text-sm">Into
                    <select value={pick ?? ''} onChange={(e) => setPick(Number(e.target.value))} className="h-10 rounded-md border bg-background px-2">
                        {into.map((p: Into) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                    <span className="text-xs text-muted-foreground">Only your pools on {t.what?.node ?? 'its node'}.</span>
                </label>
            ) : null}
            {(!into.length || (chosen && !chosen.fits)) && (
                <div className="rounded-lg border border-amber-700 bg-zinc-900 p-3 flex gap-2 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[220px]">{into.length ? `It doesn't fit: ${chosen?.why}` : `You have no pool on ${t.what?.node ?? 'its node'}. Get one in the shop first.`}</span>
                    <Button variant="outline" asChild><Link href="/shop">{into.length ? 'Change plan' : 'Open the shop'}</Link></Button>
                </div>
            )}
            <CheckRow checked={keep} onChange={setKeep} title={`Keep ${t.from} as an admin`} hint="With the same permissions as now." />
            <div className="flex gap-2 flex-wrap"><Button disabled={busy || !chosen?.fits} onClick={() => act(true)}>Accept</Button><Button variant="outline" disabled={busy} onClick={() => act(false)}>Decline</Button></div>
        </div>
    );
}

/** Given to you (waiting for you to accept), and what you are giving (you can take it back) */
export function TransfersWaiting({ transfers, onChange, incomingOnly }: { transfers?: Transfers, onChange: () => void, incomingOnly?: boolean }) {
    if (!transfers) return null;
    const takeBack = async (t: Transfer) => {
        try {
            await api('POST', `/gmadmin/transfers/${t.id}/drop`, {});
            txToast.success('Taken back.');
            onChange();
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
        }
    };
    return <>
        {transfers.incoming.length > 0 && (
            <Section title="Given to you">{transfers.incoming.map((t) => <Incoming key={t.id} t={t} onChange={onChange} />)}</Section>
        )}
        {!incomingOnly && transfers.outgoing.length > 0 && (
            <Section title="Waiting for them to accept">
                {transfers.outgoing.map((t) => (
                    <div key={t.id} className="flex gap-2 items-center flex-wrap text-sm">
                        <span className="flex-1 min-w-[200px]"><b>{t.what?.name}</b> to {t.to}</span>
                        <Button variant="outline" size="sm" onClick={() => takeBack(t)}>Take back</Button>
                    </div>
                ))}
            </Section>
        )}
    </>;
}

/** Send a server, an app or a whole pool to another account (it becomes theirs when they accept) */
export function TransferForm({ kind, id, title, text, onDone, onCancel }: { kind: 'server' | 'app' | 'pool', id: string | number, title: string, text: string, onDone: () => void, onCancel: () => void }) {
    const [to, setTo] = useState('');
    const [check, setCheck] = useState<{ found: boolean, username?: string, fits?: boolean, why?: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const look = async () => {
        if (!to.trim() || kind === 'pool') return setCheck(null);
        try {
            setCheck(await api('GET', `/gmadmin/transfers/check?kind=${kind}&id=${encodeURIComponent(String(id))}&to=${encodeURIComponent(to.trim())}`));
        } catch { setCheck(null); }
    };
    const send = async () => {
        setBusy(true);
        try {
            await api('POST', '/gmadmin/transfers', { kind, id, to: to.trim() });
            txToast.success('Sent. It becomes theirs when they accept.');
            onDone();
        } catch (error) {
            txToast.error({ title: 'Couldn\'t send it', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="rounded-xl border bg-card p-4 flex flex-col gap-3" data-testid="transfer-form">
            <b>{title}</b>
            <span className="text-sm">{text}</span>
            <label className="flex flex-col gap-1 max-w-[320px] text-sm">To
                <input value={to} onChange={(e) => { setTo(e.target.value); setCheck(null); }} onBlur={look} className="h-10 rounded-md border bg-background px-3" />
                <span className="text-xs text-muted-foreground">Their name or email.</span>
            </label>
            {check && (
                <div className="rounded-lg border bg-zinc-900 p-3 flex flex-col gap-1">
                    <span className="text-sm">{!check.found ? 'No account has that name or email.' : check.fits ? `It fits in one of ${check.username}'s pools.` : `${check.why}`}</span>
                    {check.found && !check.fits && <span className="text-xs text-muted-foreground">They can make room or change their plan when they accept. Nothing is paid by you.</span>}
                </div>
            )}
            <div className="flex gap-2 flex-wrap"><Button variant="outline" onClick={onCancel}>Cancel</Button><Button disabled={busy || !to.trim()} onClick={send}>Send</Button></div>
        </div>
    );
}
