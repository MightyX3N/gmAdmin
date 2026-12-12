import { useState } from 'react';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StackTable } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { CheckRow } from './bits';
import { TransfersWaiting } from '@/pages/pools/TransfersWaiting';

type SharePerm = 'manage' | 'create' | 'delete' | 'billing' | 'invite';
type Share = { id: number, owner: string, user: string, perms: SharePerm[], servers: string[], serverNames: string[], status: 'pending' | 'accepted' };
type SharesResp = { mine: Share[], withMe: Share[], servers: { id: string, name: string }[], canInviteFor: { ownerId: number, owner: string }[] };

const PERMS: { id: SharePerm, title: string, hint?: string }[] = [
    { id: 'manage', title: 'Use and manage my servers and apps', hint: 'Like being an admin on all of them. Pick which servers below.' },
    { id: 'create', title: 'Make new servers from my resources', hint: 'Uses my RAM, storage and server count; I stay the owner and pay.' },
    { id: 'delete', title: 'Delete my servers' },
    { id: 'billing', title: 'See my plans and billing' },
    { id: 'invite', title: 'Invite others' },
];
const PERM_SHORT: Record<SharePerm, string> = { manage: 'Use and manage my servers', create: 'Make new servers', delete: 'Delete servers', billing: 'See billing', invite: 'Invite others' };
const PERM_THEIRS: Record<SharePerm, string> = { manage: 'use and manage', create: 'make new servers', delete: 'delete servers', billing: 'see billing', invite: 'invite others' };

type Draft = { id: number | null, who: string, perms: SharePerm[], servers: string[], ownerId: number | null };
const EMPTY: Draft = { id: null, who: '', perms: ['manage'], servers: [], ownerId: null };

/**
 * Shared with others (top right menu): let other accounts use what your plans give you
 */
export default function SharedPage() {
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const swr = useApi<SharesResp>(`/gmadmin/shares${draft.ownerId ? `?owner=${draft.ownerId}` : ''}`, { keepPreviousData: true });
    const openConfirm = useOpenConfirmDialog();
    const pools = useApi<{ transfers: any }>('/gmadmin/pools', { refreshInterval: 15000 });
    const d = swr.data;
    if (!d) return <><PageHeading title="Shared with others" sub="Servers and pools shared with you, and given to you." />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div></>;

    const togglePerm = (p: SharePerm, on: boolean) => setDraft({ ...draft, perms: on ? [...draft.perms, p] : draft.perms.filter((x) => x !== p) });
    const toggleServer = (id: string, on: boolean) => setDraft({ ...draft, servers: on ? [...draft.servers, id] : draft.servers.filter((x) => x !== id) });
    const focusForm = () => setTimeout(() => document.getElementById('in-who')?.focus(), 50);
    const send = async () => {
        const ok = draft.id
            ? await act('POST', `/gmadmin/shares/${draft.id}`, { perms: draft.perms, servers: draft.servers }, 'Saved.')
            : await act('POST', '/gmadmin/shares/invite', { who: draft.who, perms: draft.perms, servers: draft.servers, ownerId: draft.ownerId ?? undefined }, `Invite sent to ${draft.who}.`);
        if (ok) { setDraft(EMPTY); swr.mutate(); }
    };
    const remove = (s: Share, mine: boolean) => openConfirm({
        title: mine ? `Remove ${s.user}?` : s.status === 'pending' ? `Decline ${s.owner}'s invite?` : `Leave ${s.owner}'s servers?`,
        message: mine ? 'They can\'t use your servers anymore.' : 'You can\'t use their servers anymore.',
        confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('POST', `/gmadmin/shares/${s.id}/remove`, {}, 'Done.')) swr.mutate(); },
    });
    const accept = async (s: Share) => { if (await act('POST', `/gmadmin/shares/${s.id}/accept`, {}, `You can now use ${s.owner}'s servers.`)) swr.mutate(); };

    return <>
        <PageHeading title="Shared with others" sub="Servers and pools shared with you, and given to you."
            actions={<Button onClick={() => { setDraft(EMPTY); focusForm(); }}><PlusIcon className="size-4 mr-2" />Invite</Button>} />
        <TransfersWaiting incomingOnly transfers={pools.data?.transfers} onChange={() => { pools.mutate(); swr.mutate(); }} />
        <Section title="People you invited">
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Account</th><th>Can</th><th>Status</th><th></th></tr></thead>
                    <tbody>
                        {d.mine.map((s) => (
                            <tr key={s.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-share={s.user}>
                                <td className="font-semibold">{s.user}</td>
                                <td>{s.perms.map((p) => PERM_SHORT[p]).join(' · ')}{s.perms.includes('manage') && s.serverNames.length ? <div className="text-xs text-muted-foreground">{s.serverNames.join(', ')}</div> : null}</td>
                                <td className="text-muted-foreground">{s.status === 'accepted' ? 'Accepted' : `Waiting for ${s.user}`}</td>
                                <td><div className="flex gap-1.5 flex-wrap justify-end">
                                    <Button size="sm" variant="outline" className="h-9" onClick={() => { setDraft({ id: s.id, who: s.user, perms: s.perms, servers: s.servers, ownerId: null }); focusForm(); }}>Edit</Button>
                                    <Button size="sm" variant="outline" className="h-9 text-destructive-inline" onClick={() => remove(s, true)}>Remove</Button>
                                </div></td>
                            </tr>
                        ))}
                        {!d.mine.length && <tr><td colSpan={4} className="py-3 text-muted-foreground">Nobody yet.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
        </Section>
        <Section title={draft.id ? `Edit ${draft.who}'s invite` : 'Invite someone'}>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5"><label htmlFor="in-who" className="text-sm font-medium">Account name or email</label>
                    <Input id="in-who" value={draft.who} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, who: e.target.value })} /></div>
                {!draft.id && d.canInviteFor.length > 0 && (
                    <div className="flex flex-col gap-1.5"><label htmlFor="in-owner" className="text-sm font-medium">To</label>
                        <select id="in-owner" className="h-10 rounded-md border bg-background px-3 text-sm" value={draft.ownerId ?? ''}
                            onChange={(e) => setDraft({ ...draft, ownerId: e.target.value ? Number(e.target.value) : null, servers: [] })}>
                            <option value="">My servers</option>
                            {d.canInviteFor.map((o) => <option key={o.ownerId} value={o.ownerId}>{o.owner}'s servers</option>)}
                        </select></div>
                )}
            </div>
            <div className="flex flex-col gap-2">
                {PERMS.map((p) => <CheckRow key={p.id} checked={draft.perms.includes(p.id)} onChange={(v) => togglePerm(p.id, v)} title={p.title} hint={p.hint} />)}
            </div>
            {draft.perms.includes('manage') && (
                <div>
                    <div className="text-sm font-semibold mb-1.5">Which servers</div>
                    {d.servers.length ? (
                        <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]">
                            {d.servers.map((s) => <CheckRow key={s.id} checked={draft.servers.includes(s.id)} onChange={(v) => toggleServer(s.id, v)} title={s.name} />)}
                        </div>
                    ) : <div className="text-sm text-muted-foreground">You have no servers to share yet.</div>}
                </div>
            )}
            <div className="flex gap-2 flex-wrap">
                <Button onClick={send} disabled={!draft.id && !draft.who.trim()}>{draft.id ? 'Save' : 'Send invite'}</Button>
                {draft.id && <Button variant="outline" onClick={() => setDraft(EMPTY)}>Cancel</Button>}
            </div>
        </Section>
        <Section title="Shared with you">
            {d.withMe.length ? d.withMe.map((s) => (
                <div key={s.id} className="flex gap-2 items-center flex-wrap text-sm" data-shared-by={s.owner}>
                    <div className="flex-1 min-w-[220px]">
                        {s.owner} {s.status === 'pending' ? 'invites you to' : 'shares'}{' '}
                        {s.serverNames.length ? <b>{s.serverNames.join(', ')}</b> : 'their plans'} with you: {s.perms.map((p) => PERM_THEIRS[p]).join(', ')}.
                    </div>
                    {s.status === 'pending'
                        ? <><Button size="sm" className="h-9" onClick={() => accept(s)}>Accept</Button><Button size="sm" variant="outline" className="h-9" onClick={() => remove(s, false)}>Decline</Button></>
                        : <Button size="sm" variant="outline" className="h-9" onClick={() => remove(s, false)}>Leave</Button>}
                </div>
            )) : <div className="text-sm text-muted-foreground">Nothing is shared with you.</div>}
        </Section>
        <p className="text-xs text-muted-foreground m-0">An invite can be for some servers and apps only (Which servers). Admins inside a game are on that server's Admins page.</p>
    </>;
}
