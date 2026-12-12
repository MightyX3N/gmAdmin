import { useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon, LockIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Note, PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { cn } from '@/lib/utils';
import { can, useApp, useAppId } from './appsApi';

export type PlayersResp = {
    players: { userId: number, name: string, firstSeen: number, lastSeen: number, allowed: boolean, banned: boolean }[];
    allow: { userId: number, name: string, by: string, at: number }[];
    bans: { id: number, userId: number, name: string, reason: string, until: number | null, by: string, at: number }[];
    settings: { on: boolean, allowlist: boolean, enforce: 'signin' | 'api' };
    enforced: boolean;
    keySet: boolean;
    logDays: number;
    apiUrl: string;
};
const when = (t: number) => {
    const m = Math.round((Date.now() - t) / 60_000);
    if (m < 2) return 'Just now';
    if (m < 60) return `${m} minutes ago`;
    if (m < 60 * 24) return `${Math.round(m / 60)} hours ago`;
    if (m < 60 * 48) return 'Yesterday';
    return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';

/** An app's Players: who uses it (signed in with gmAdmin), its allow list and bans, like a game's */
export default function AppPlayersPage() {
    const id = useAppId();
    const app = useApp(id, 30_000);
    const swr = useApi<PlayersResp>(`/gmadmin/apps/${id}/players`);
    const confirm = useOpenConfirmDialog();
    const [tab, setTab] = useState<'users' | 'allow' | 'bans'>('users');
    const [who, setWho] = useState('');
    const [reason, setReason] = useState('');
    const [days, setDays] = useState('');
    const d = swr.data;
    if (!d || !app.data) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    const canSet = can(app.data, 'app.settings');
    const appName = app.data.gm.name;
    const reload = () => swr.mutate();
    const allow = async (name: string) => { if (await act('POST', `/gmadmin/apps/${id}/players/allow`, { name }, `${name} is on the allow list.`)) { setWho(''); reload(); } };
    const unallow = async (userId: number) => { if (await act('DELETE', `/gmadmin/apps/${id}/players/allow/${userId}`, undefined, 'Taken off the allow list.')) reload(); };
    const ban = async (name: string, why = reason, length = days) => {
        if (await act('POST', `/gmadmin/apps/${id}/players/bans`, { name, reason: why, days: length ? Number(length) : null }, `${name} is banned.`)) { setWho(''); setReason(''); setDays(''); reload(); }
    };
    const unban = async (banId: number) => { if (await act('DELETE', `/gmadmin/apps/${id}/players/bans/${banId}`, undefined, 'Ban taken back.')) reload(); };
    const tabs = [['users', `Users · ${d.players.length}`], ['allow', 'Allow list'], ['bans', `Bans · ${d.bans.length}`]] as const;
    return <>
        <PageHeading title="Players" sub="Who uses this app, and who may." />
        <div className={cn('rounded-xl border p-3.5 flex gap-2.5 items-center flex-wrap', d.enforced ? 'bg-zinc-900' : 'bg-amber-950/40 border-amber-800')}>
            <LockIcon className={cn('size-[18px] shrink-0', d.enforced ? 'text-green-300' : 'text-amber-300')} />
            <span className="text-sm flex-1 min-w-[240px]">
                {!d.settings.on ? 'Players are off for this app: anyone who can reach it can use it.'
                    : d.enforced ? (d.settings.enforce === 'signin'
                        ? <>Enforced at <b>Sign in with gmAdmin</b>: someone banned{d.settings.allowlist ? ', or not on the allow list,' : ''} can't sign in to {appName}.</>
                        : <>Enforced <b>through gmAdmin's API</b>: {appName} asks gmAdmin who may join.</>)
                        : <>Nothing checks these lists yet{d.settings.enforce === 'signin' ? `: ${appName} doesn't sign people in with gmAdmin` : ': nothing has asked gmAdmin\'s API'}, so they're only lists.</>}
            </span>
            {canSet && <Button variant="outline" asChild><Link href={`/app/${id}/settings#players`}>Settings</Link></Button>}
        </div>
        <div role="tablist" aria-label="Players" className="flex gap-1 border-b">
            {tabs.map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                    className={cn('px-3.5 py-2.5 text-sm -mb-px border-b-2', tab === k ? 'border-blue-400 text-white font-semibold' : 'border-transparent text-muted-foreground')}>{label}</button>
            ))}
        </div>
        {tab === 'users' && (
            <Section title="">
                {!d.players.length ? <p className="text-sm text-muted-foreground m-0">Nobody has signed in yet.</p> : (
                    <StackTable><table className="w-full text-sm">
                        <thead><tr><th>Name</th><th>Last seen</th><th></th><th></th></tr></thead>
                        <tbody>{d.players.map((p) => (
                            <tr key={p.userId} data-player={p.name}>
                                <td><b>{p.name}</b></td><td>{when(p.lastSeen)}</td>
                                <td>{p.banned ? <span className="inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full bg-red-950 text-red-300">Banned</span> : p.allowed ? <Tag tone="green">On the allow list</Tag> : null}</td>
                                <td>{canSet && <div className="flex gap-1.5 justify-end flex-wrap">
                                    {p.allowed ? <Button variant="outline" size="sm" onClick={() => unallow(p.userId)}>Remove from allow list</Button>
                                        : <Button variant="outline" size="sm" onClick={() => allow(p.name)}>Add to allow list</Button>}
                                    {!p.banned && <Button variant="destructive" size="sm" onClick={() => confirm({ title: `Ban ${p.name}?`, message: `They can't sign in to ${appName} any more.`, confirmBtnVariant: 'destructive', onConfirm: () => ban(p.name, '', '') } as any)}>Ban</Button>}
                                </div>}</td>
                            </tr>
                        ))}</tbody>
                    </table></StackTable>
                )}
            </Section>
        )}
        {tab === 'allow' && <>
            <Section title="">
                {!d.settings.allowlist && d.settings.on && <Note>The allow list is off: everyone who isn't banned may use it. Turn it on in Settings → Players.</Note>}
                {!d.allow.length ? <p className="text-sm text-muted-foreground m-0">Nobody on it.</p> : (
                    <StackTable><table className="w-full text-sm">
                        <thead><tr><th>Name</th><th>Added</th><th></th></tr></thead>
                        <tbody>{d.allow.map((a) => (
                            <tr key={a.userId}><td><b>{a.name}</b></td><td>{when(a.at)} · by {a.by}</td>
                                <td>{canSet && <Button variant="outline" size="sm" onClick={() => unallow(a.userId)}>Remove</Button>}</td></tr>
                        ))}</tbody>
                    </table></StackTable>
                )}
            </Section>
            {canSet && (
                <form className="flex gap-2 flex-wrap" onSubmit={(e) => { e.preventDefault(); if (who.trim()) allow(who.trim()); }}>
                    <input aria-label="Account" placeholder="Their gmAdmin name or email" value={who} onChange={(e) => setWho(e.target.value)} className={cn(inputCls, 'flex-1 min-w-[220px] max-w-[360px]')} />
                    <Button type="submit" disabled={!who.trim()}>Add to the allow list</Button>
                </form>
            )}
        </>}
        {tab === 'bans' && <>
            <Section title="">
                {!d.bans.length ? <p className="text-sm text-muted-foreground m-0">Nobody is banned.</p> : (
                    <StackTable><table className="w-full text-sm">
                        <thead><tr><th>Name</th><th>Why</th><th>Until</th><th>By</th><th></th></tr></thead>
                        <tbody>{d.bans.map((b) => (
                            <tr key={b.id}><td><b>{b.name}</b></td><td>{b.reason || '—'}</td><td>{b.until ? new Date(b.until).toLocaleDateString() : 'Forever'}</td><td>{b.by}</td>
                                <td>{canSet && <Button variant="outline" size="sm" onClick={() => unban(b.id)}>Take back</Button>}</td></tr>
                        ))}</tbody>
                    </table></StackTable>
                )}
            </Section>
            {canSet && (
                <form className="flex gap-2 flex-wrap" onSubmit={(e) => { e.preventDefault(); if (who.trim()) ban(who.trim()); }}>
                    <input aria-label="Account" placeholder="Their gmAdmin name or email" value={who} onChange={(e) => setWho(e.target.value)} className={cn(inputCls, 'flex-1 min-w-[200px] max-w-[300px]')} />
                    <input aria-label="Why" placeholder="Why (optional)" value={reason} onChange={(e) => setReason(e.target.value)} className={cn(inputCls, 'flex-1 min-w-[180px] max-w-[300px]')} />
                    <select aria-label="How long" value={days} onChange={(e) => setDays(e.target.value)} className={inputCls}>
                        <option value="">Forever</option><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option>
                    </select>
                    <Button type="submit" variant="destructive" disabled={!who.trim()}>Ban</Button>
                </form>
            )}
        </>}
    </>;
}
