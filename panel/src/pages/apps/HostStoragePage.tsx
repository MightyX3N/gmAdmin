import { useEffect, useRef, useState } from 'react';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Meter, PageHeading, Section, StackTable, StatusPill } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { bytesText, type BackupPlan } from './appsApi';
import FolderPicker, { type Picked } from './FolderPicker';
import { AgentOrError } from './AgentCard';

type Usage = { total: number, free: number, used: number };
type Share = { id: number, name: string, host: string, share: string, username: string, connected: boolean, problem?: string, usage?: Usage, usedBy: string[] | null };
type NasResp = {
    ssd: Usage, shares: Share[], canManage: boolean, filesNas: boolean, appsSize: number,
    backups: { plan: BackupPlan }, roots: { id: string, label: string, connected: boolean }[],
    node: { id: number, name: string },
};

const space = (u?: Usage) => u && u.total ? `${bytesText(u.used)} of ${bytesText(u.total)}` : '—';

/** Change a share's login, connect it again, or remove it */
function ShareDialog({ share, onClose, onChanged }: { share: Share | null, onClose: () => void, onChanged: () => void }) {
    const [user, setUser] = useState('');
    const [pass, setPass] = useState('');
    const [busy, setBusy] = useState(false);
    const openConfirm = useOpenConfirmDialog();
    useEffect(() => { setUser(share?.username ?? ''); setPass(''); }, [share?.id]);
    if (!share) return null;
    const run = async (fn: () => Promise<unknown>) => { setBusy(true); const ok = await fn(); setBusy(false); if (ok) { onChanged(); onClose(); } };
    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{share.name}</DialogTitle>
                    <DialogDescription className="font-mono">//{share.host}/{share.share}</DialogDescription>
                </DialogHeader>
                {share.problem && <div className="text-sm text-amber-300">{share.problem}</div>}
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                    <div className="flex flex-col gap-1.5"><label htmlFor="sh-user" className="text-sm font-medium">User</label><Input id="sh-user" value={user} onChange={(e) => setUser(e.target.value)} /></div>
                    <div className="flex flex-col gap-1.5"><label htmlFor="sh-pass" className="text-sm font-medium">Password</label><Input id="sh-pass" type="password" placeholder="Unchanged" value={pass} onChange={(e) => setPass(e.target.value)} /></div>
                </div>
                <DialogFooter className="flex-wrap gap-2">
                    <Button variant="outline" className="text-destructive-inline mr-auto" disabled={busy} onClick={() => openConfirm({
                        title: `Remove ${share.name}?`,
                        message: share.usedBy?.length ? `${share.usedBy.join(', ')} use${share.usedBy.length === 1 ? 's' : ''} it: remove ${share.usedBy.length === 1 ? 'that app' : 'those apps'} or pick other folders first.` : 'It is disconnected from this machine. Nothing on the NAS is deleted.',
                        actionLabel: 'Remove',
                        confirmBtnVariant: 'destructive',
                        onConfirm: () => run(() => act('DELETE', `/gmadmin/nas/shares/${share.id}`, undefined, `${share.name} was removed.`)),
                    })}>Remove</Button>
                    <Button variant="outline" disabled={busy} onClick={() => run(() => act('POST', `/gmadmin/nas/shares/${share.id}/reconnect`, {}, 'Connected.'))}>Connect again</Button>
                    <Button disabled={busy || (!pass && user === share.username)} onClick={() => run(() => act('PUT', `/gmadmin/nas/shares/${share.id}/login`, { username: user, password: pass }, 'Saved.'))}>Save login</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Host area → NAS & storage: SMB shares (connected before Docker starts apps), backups of apps, this machine's disk */
export default function HostStoragePage() {
    const swr = useApi<NasResp>('/gmadmin/nas', { refreshInterval: 15_000 });
    const d = swr.data;
    const addRef = useRef<HTMLElement>(null);
    const [form, setForm] = useState({ host: '', share: '', username: '', password: '', name: '' });
    const [found, setFound] = useState<string[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<Share | null>(null);
    const [plan, setPlan] = useState<{ root: string, path: string, when: string, hour: number, keep: number, newApps: boolean } | null>(null);
    const [picking, setPicking] = useState(false);
    useEffect(() => {
        const p = d?.backups.plan;
        if (p && !plan) setPlan({ root: p.root, path: p.path, when: p.when, hour: p.hour, keep: p.keep, newApps: p.newApps });
    }, [d?.backups.plan]);
    if (!d) return swr.error
        ? <><PageHeading title="NAS & storage" sub="Your NAS for the big files; this machine keeps each app's own data." /><AgentOrError error={swr.error} onInstalled={() => swr.mutate()} /></>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;

    const add = async () => {
        setBusy(true);
        const ok = await act('POST', '/gmadmin/nas/shares', { name: form.name || form.share, host: form.host, share: form.share, username: form.username, password: form.password }, `${form.share} was added and connected.`);
        setBusy(false);
        if (ok) { setForm({ host: '', share: '', username: '', password: '', name: '' }); setFound(null); swr.mutate(); }
    };
    const listShares = async () => {
        setBusy(true);
        const out = await act<{ shares: string[] }>('POST', '/gmadmin/nas/list', { host: form.host, username: form.username, password: form.password });
        setBusy(false);
        if (out) setFound(out.shares);
    };
    const savePlan = async (p = plan) => {
        if (!p) return;
        const out = await act('PUT', '/gmadmin/app-backups', p, 'Saved.');
        if (out) swr.mutate();
    };
    const rootLabel = (p: { root: string, path: string }) => {
        const r = d.roots.find((x) => x.id === p.root)?.label.replace(/ \(NAS\)$/, '');
        return p.root ? [r ?? p.root, ...p.path.split('/').filter(Boolean)].join(' / ') : 'Not chosen';
    };
    const ssdPct = d.ssd.total ? (d.ssd.used / d.ssd.total) * 100 : 0;
    const appsPct = d.ssd.total ? (d.appsSize / d.ssd.total) * 100 : 0;
    const f = (k: keyof typeof form) => ({ value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value }) });

    return <>
        <PageHeading title="NAS & storage" sub="Your NAS for the big files; this machine keeps each app's own data."
            actions={<Button onClick={() => addRef.current?.scrollIntoView({ behavior: 'smooth' })}><PlusIcon className="size-4 mr-2" />Add a share</Button>} />
        <Section title="Shares">
            <StackTable>
                <table>
                    <thead><tr><th>Share</th><th>Status</th><th>Used by</th><th>Space</th><th></th></tr></thead>
                    <tbody>
                        {d.shares.map((s) => (
                            <tr key={s.id} data-share={s.name}>
                                <td data-label="Share" className="font-semibold">{s.name}<div className="text-xs text-muted-foreground font-mono font-normal">//{s.host}/{s.share}</div></td>
                                <td data-label="Status"><StatusPill kind={s.connected ? 'online' : 'stopped'} /></td>
                                <td data-label="Used by" className="text-sm">{s.usedBy?.length ? s.usedBy.join(', ') : '—'}</td>
                                <td data-label="Space" className="text-sm">{space(s.usage)}</td>
                                <td><Button size="sm" variant="outline" onClick={() => setEditing(s)}>Edit</Button></td>
                            </tr>
                        ))}
                        {!d.shares.length && <tr><td colSpan={5} className="text-sm text-muted-foreground">No shares yet.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-sm m-0">Shares are connected before Docker starts apps at boot. When a share comes back after being away, the apps that use it are started again.</p>
            <CheckRow checked={d.filesNas} onChange={async (on) => { await act('PUT', '/gmadmin/nas/files-nas', { on }); swr.mutate(); }}
                title="Show shares as folders on the Files pages of apps that use them" />
        </Section>
        <section ref={addRef} className="rounded-xl border bg-card p-4 flex flex-col gap-3 min-w-0">
            <h2 className="m-0 text-base font-semibold">Add a share (SMB)</h2>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                <div className="flex flex-col gap-1.5"><label htmlFor="s1" className="text-sm font-medium">NAS address</label><Input id="s1" placeholder="192.168.1.20" {...f('host')} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="s2" className="text-sm font-medium">Share</label>
                    {found?.length ? (
                        <select id="s2" className="h-10 rounded-md border bg-background px-3 text-sm" value={form.share} onChange={(e) => setForm({ ...form, share: e.target.value })}>
                            <option value="">Pick one</option>
                            {found.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                    ) : <Input id="s2" placeholder="Media" {...f('share')} />}
                </div>
                <div className="flex flex-col gap-1.5"><label htmlFor="s3" className="text-sm font-medium">User</label><Input id="s3" autoComplete="off" {...f('username')} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="s4" className="text-sm font-medium">Password</label><Input id="s4" type="password" autoComplete="new-password" {...f('password')} /></div>
            </div>
            <div className="flex gap-2 flex-wrap">
                <Button disabled={busy || !form.host.trim() || !form.share.trim()} onClick={add}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Add share</Button>
                <Button variant="outline" disabled={busy || !form.host.trim()} onClick={listShares}>List the NAS's shares</Button>
            </div>
        </section>
        <Section title="Backups of apps">
            {plan && <>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <span className="text-sm font-medium">Back up to</span>
                        <div className="flex gap-2 items-center min-h-10">
                            <span className="text-sm flex-1 min-w-0 [overflow-wrap:anywhere]">{rootLabel(plan)}</span>
                            <Button size="sm" variant="outline" onClick={() => setPicking(!picking)}>Change</Button>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="b2" className="text-sm font-medium">When</label>
                        <div className="flex gap-2">
                            <select aria-label="How often" className="h-10 rounded-md border bg-background px-3 text-sm flex-1" value={plan.when} onChange={(e) => setPlan({ ...plan, when: e.target.value })}>
                                <option value="daily">Every night</option><option value="weekly">Every week (Sunday)</option><option value="off">Only by hand</option>
                            </select>
                            <select id="b2" aria-label="At" className="h-10 rounded-md border bg-background px-3 text-sm" value={plan.hour} disabled={plan.when === 'off'} onChange={(e) => setPlan({ ...plan, hour: Number(e.target.value) })}>
                                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                            </select>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="b3" className="text-sm font-medium">Keep</label>
                        <div className="flex gap-2 items-center"><Input id="b3" type="number" min={1} max={60} value={plan.keep} onChange={(e) => setPlan({ ...plan, keep: Number(e.target.value) })} className="w-24" /><span className="text-sm">backups per app</span></div>
                    </div>
                </div>
                {picking && <FolderPicker node={d.node.id} start={plan.root ? { root: plan.root, path: plan.path } : null}
                    onPick={(p: Picked) => { setPlan({ ...plan, root: p.root, path: p.path }); setPicking(false); }} onCancel={() => setPicking(false)} />}
                <CheckRow checked={plan.newApps} onChange={(v) => setPlan({ ...plan, newApps: v })} title="Back up new apps by themselves" />
                {d.backups.plan.problem && <div className="text-sm text-amber-300">{d.backups.plan.problem}</div>}
                <div className="flex gap-2 flex-wrap">
                    <Button disabled={!plan.root} onClick={() => savePlan()}>Save</Button>
                    <Button variant="outline" disabled={!d.backups.plan.set} onClick={() => act('POST', '/gmadmin/app-backups/run', {}, 'Backing up all apps now.')}>Back up all apps now</Button>
                </div>
            </>}
        </Section>
        <Section title="This machine">
            <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                <div className="flex flex-col gap-1.5"><div className="text-sm">This machine's SSD: {bytesText(d.ssd.used)} / {bytesText(d.ssd.total)}</div><Meter pct={ssdPct} /></div>
                <div className="flex flex-col gap-1.5"><div className="text-sm">Apps' own data: {bytesText(d.appsSize)}</div><Meter pct={appsPct} /></div>
            </div>
        </Section>
        <ShareDialog share={editing} onClose={() => setEditing(null)} onChanged={() => swr.mutate()} />
    </>;
}
