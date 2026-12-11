import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Section, StackTable, Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog, useOpenPromptDialog } from '@/hooks/dialogs';
import { act, api, formatMb, useApi } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { CheckRow, Cr, num } from '@/pages/billing/bits';
import type { NodeClass, PoolFull } from '@/pages/billing/PoolCard';
import { leftText, poolName, type ExtraPool } from '@/pages/billing/Pools';
import { switchServer } from '@/lib/currentServer';
import { cn } from '@/lib/utils';
import { RoleTag, type Role } from './roles/rolesApi';

type Overview = {
    id: number, uuid: string, username: string, email: string, emailChecked: boolean, createdAt: number, lastSeen: number | null, master: boolean, isSelf: boolean,
    signIn: string[], roles: { id: number, name: string, color: string, system: string | null, source: string }[], allRoles: Role[],
    pool: PoolFull, pools: ExtraPool[], mode: 'tiers' | 'units', tiers: { id: number, name: string }[], classes: NodeClass[],
    /** kept by the billing site (Paymenter); undefined without it */
    credits?: number, billingUrl: string | null,
    items: { kind: 'server' | 'app', id: string, name: string, game: string, pool: string, part: string }[],
    linked: { where: string, as: string | null }[],
};
type Limits = { memory: number | null, disk: number | null, cpu: number | null, ports: number | null, servers: number | null };

const TABS = ['Overview', 'Pool', 'Node classes', 'Servers & apps', 'Billing', 'Linked'] as const;
type Tab = typeof TABS[number];
const AVATAR = ['bg-cyan-600', 'bg-pink-600', 'bg-violet-600', 'bg-emerald-600', 'bg-orange-600', 'bg-blue-600'];
const day = (ts: number) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const when = (ts: number) => new Date(ts).toDateString() === new Date().toDateString() ? `today ${new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : day(ts);
const SOURCE: Record<string, string> = { kofi: 'a Ko-fi membership', api: 'the API', discord: 'Discord', new: 'being a new account', paymenter: 'Paymenter' };

/**
 * Host area → Accounts & hosting → an account: its roles, pool, node classes, servers and apps, billing and links, by tabs.
 * Each tab saves only what changed.
 */
export default function HostAccountEditPage() {
    const { id } = useParams<{ id: string }>();
    const swr = useApi<Overview>(`/hosting/accounts/${id}/overview`);
    const d = swr.data;
    const [tab, setTab] = useState<Tab>((new URLSearchParams(window.location.search).get('tab') as Tab) || 'Overview');
    const openConfirm = useOpenConfirmDialog();
    const openPrompt = useOpenPromptDialog();
    //Overview
    const [roles, setRoles] = useState<number[] | null>(null);
    const [email, setEmail] = useState<string | null>(null);
    const [checked, setChecked] = useState<boolean | null>(null);
    const [password, setPassword] = useState('');
    //Pool
    const [poolKind, setPoolKind] = useState<string | null>(null);
    const [limits, setLimits] = useState<Limits | null>(null);
    //Node classes
    const [classes, setClasses] = useState<Record<number, boolean> | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!d) return;
        setRoles(d.roles.map((r) => r.id));
        setEmail(d.email);
        setChecked(d.emailChecked);
        const k = d.pool.kind === 'tier' ? `t${d.pool.tierId}` : d.pool.kind === 'units' ? 'units' : 'own';
        setPoolKind(k);
        setLimits(d.pool.limits);
        setClasses(Object.fromEntries(d.classes.filter((c) => !c.included).map((c) => [c.id, !!c.has])));
    }, [d?.id, swr.data]);
    if (!d || roles === null || poolKind === null || limits === null || classes === null) {
        return swr.error ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div>
            : <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    }
    const startKind = d.pool.kind === 'tier' ? `t${d.pool.tierId}` : d.pool.kind === 'units' ? 'units' : 'own';
    const myRoles = roles.map((rid) => d.allRoles.find((r) => r.id === rid)).filter(Boolean) as Role[];
    const isHost = d.roles.some((r) => r.system === 'owner') || myRoles.some((r) => r.perms.includes('all_permissions') || r.system === 'admin');

    const save = async () => {
        setBusy(true);
        let ok = true;
        try {
            if (tab === 'Overview') {
                if (JSON.stringify([...roles].sort()) !== JSON.stringify(d.roles.map((r) => r.id).sort())) await api('PUT', `/hosting/accounts/${d.id}/roles`, { roleIds: roles });
                if ((email ?? '') !== d.email || checked !== d.emailChecked) await api('POST', '/gmadmin/admins/email', { name: d.username, email: (email ?? '').trim(), checked });
                if (password) await api('PUT', `/hosting/accounts/${d.id}/password`, { password });
            } else if (tab === 'Pool') {
                const part = poolKind === 'own' ? (poolKind !== startKind || JSON.stringify(limits) !== JSON.stringify(d.pool.limits) ? { limits } : null)
                    : poolKind === startKind ? null : poolKind === 'units' ? { free: true } : { tierId: Number(poolKind.slice(1)) };
                if (part) {
                    const r = await api<any>('POST', '/gmadmin/admins/hosting', { name: d.username, ...part });
                    if (r?.error) throw new Error(r.error);
                }
            } else if (tab === 'Node classes') {
                const start = Object.fromEntries(d.classes.filter((c) => !c.included).map((c) => [c.id, !!c.has]));
                if (JSON.stringify(classes) !== JSON.stringify(start)) {
                    const r = await api<any>('POST', '/gmadmin/admins/hosting', { name: d.username, classes });
                    if (r?.error) throw new Error(r.error);
                }
            }
        } catch (error) {
            ok = false;
            const { txToast } = await import('@/components/TxToaster');
            txToast.error({ title: 'Not saved', msg: (error as Error).message });
        }
        setBusy(false);
        if (ok) {
            setPassword('');
            const { txToast } = await import('@/components/TxToaster');
            txToast.success('Saved.');
            swr.mutate();
        }
    };
    const credits = (sign: 1 | -1) => openPrompt({
        title: sign > 0 ? `Give credits to ${d.username}` : `Take credits from ${d.username}`,
        message: 'Added to (or taken from) their credits on the billing site.', placeholder: '500', submitLabel: sign > 0 ? 'Give' : 'Take',
        onSubmit: async (v) => {
            const amount = Number(String(v).replace(/[\s,]/g, ''));
            if (!Number.isInteger(amount) || amount <= 0) return;
            if (await act('POST', `/hosting/accounts/${d.id}/credits`, { amount: amount * sign }, 'Done.')) swr.mutate();
        },
    });
    const logout = async () => { await act('POST', `/hosting/accounts/${d.id}/logout`, {}, `${d.username} is logged out everywhere.`); };
    const remove = () => openConfirm({
        title: `Delete ${d.username}?`, message: 'They can\'t log in anymore. Their servers and apps stay until you remove them.', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/users/${d.id}`, undefined, 'Deleted.')) navigate('/host/accounts'); },
    } as any);
    const unlink = async (what: string) => { if (await act('POST', `/hosting/accounts/${d.id}/unlink`, { what }, 'Unlinked.')) swr.mutate(); };

    const tabs = (
        <>
            <div role="tablist" aria-label="Account" className="hidden sm:flex gap-1 flex-wrap border-b">
                {TABS.map((t) => (
                    <button key={t} role="tab" aria-selected={t === tab} onClick={() => setTab(t)}
                        className={cn('px-3.5 py-2.5 text-sm -mb-px border-b-2', t === tab ? 'border-amber-500 text-foreground font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground')}>{t}</button>
                ))}
            </div>
            <div className="sm:hidden flex flex-col gap-1.5">
                <label htmlFor="acc-part" className="text-sm font-medium">Part</label>
                <select id="acc-part" className="h-10 rounded-md border bg-background px-3 text-sm" value={tab} onChange={(e) => setTab(e.target.value as Tab)}>
                    {TABS.map((t) => <option key={t}>{t}</option>)}
                </select>
            </div>
        </>
    );
    const rolesNote = (() => {
        const bits: string[] = [];
        for (const r of d.roles) if (r.source !== 'host' && SOURCE[r.source]) bits.push(`${r.name} came from ${SOURCE[r.source]}.`);
        return bits.join(' ');
    })();
    return <>
        <Link href="/host/accounts" className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground"><ChevronLeftIcon className="size-4" />Accounts &amp; hosting</Link>
        <div className="flex gap-3 items-center flex-wrap">
            <span className={cn('size-12 rounded-[10px] inline-flex items-center justify-center font-bold text-lg text-white', AVATAR[d.id % AVATAR.length])}>{d.username.charAt(0).toUpperCase()}</span>
            <div className="flex-1 min-w-[200px]">
                <h1 className="m-0 text-2xl font-bold">{d.username}</h1>
                <div className="flex gap-1.5 flex-wrap mt-1">{d.roles.map((r) => <RoleTag key={r.id} name={r.name} color={r.color} />)}</div>
            </div>
            {['Overview', 'Pool', 'Node classes'].includes(tab) && <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy} onClick={save}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button>}
        </div>
        {tabs}

        {tab === 'Overview' && <>
            <Section title="Roles">
                <div className="flex gap-2 flex-wrap items-center">
                    {myRoles.map((r) => (
                        <span key={r.id} className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold" data-has-role={r.name}>{r.name}
                            {r.system !== 'owner' && <button type="button" aria-label={`Take away ${r.name}`} className="text-muted-foreground hover:text-foreground" onClick={() => setRoles(roles.filter((x) => x !== r.id))}><XIcon className="size-3.5" /></button>}
                        </span>
                    ))}
                    <select aria-label="Give a role" className="h-10 rounded-md border bg-background px-3 text-sm" value="" onChange={(e) => e.target.value && setRoles([...roles, Number(e.target.value)])}>
                        <option value="">Give a role…</option>
                        {d.allRoles.filter((r) => !roles.includes(r.id) && r.system !== 'owner').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                </div>
                {rolesNote && <p className="text-xs text-muted-foreground m-0">{rolesNote}</p>}
            </Section>
            <Section title="Account">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="ao1" className="text-sm font-medium">Name</label><Input id="ao1" value={d.username} disabled /></div>
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="ao2" className="text-sm font-medium">Email</label><Input id="ao2" type="email" value={email ?? ''} onChange={(e) => setEmail(e.target.value)} /></div>
                </div>
                <CheckRow checked={!!checked} disabled={!(email ?? '').trim()} onChange={setChecked} title="Email checked" hint="You know it's theirs, so they don't need the link." />
                <div className="flex flex-col gap-1.5 max-w-[420px]"><label htmlFor="ao3" className="text-sm font-medium">Password</label>
                    <Input id="ao3" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                    <span className="text-xs text-muted-foreground">Empty: no change.</span></div>
                <div className="text-sm text-muted-foreground">Made {day(d.createdAt)}{d.lastSeen ? ` · last here ${when(d.lastSeen)}` : ''}{d.signIn.length ? ` · signs in with ${d.signIn.join(' and ')}` : ''}</div>
            </Section>
            {!d.isSelf && !d.master && (
                <Section title="Danger zone">
                    <div className="flex gap-2 flex-wrap"><Button variant="outline" onClick={logout}>Log out everywhere</Button><Button variant="destructive" onClick={remove}>Delete account</Button></div>
                </Section>
            )}
        </>}

        {tab === 'Pool' && (isHost ? <Section title="Main pool"><p className="text-sm text-muted-foreground m-0">A host has no pool: everything is theirs.</p></Section> : <>
            <Section title="Main pool">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pp1" className="text-sm font-medium">{d.mode === 'units' ? 'Size' : 'Tier'}</label>
                        <select id="pp1" className="h-10 rounded-md border bg-background px-3 text-sm" value={poolKind} onChange={(e) => setPoolKind(e.target.value)}>
                            {d.mode === 'tiers' && d.tiers.map((t) => <option key={t.id} value={`t${t.id}`}>{t.name}</option>)}
                            {d.mode === 'units' && <option value="units">{d.pool.kind === 'units' && d.pool.paid ? 'What they bought (per unit)' : 'The free pool'}</option>}
                            <option value="own">Its own size</option>
                        </select><span className="text-xs text-muted-foreground">Or set its own size.</span></div>
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pp2" className="text-sm font-medium">Paid until</label>
                        <Input id="pp2" disabled value={poolKind !== startKind ? '—' : d.pool.paid?.source === 'host' || d.pool.kind === 'own' ? 'Given by you: no end.' : d.pool.paid?.until ? day(d.pool.paid.until) : 'Nothing to pay'} /></div>
                    <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="pp3" className="text-sm font-medium">Paid with</label>
                        <Input id="pp3" disabled value={d.pool.paid?.source === 'host' || d.pool.kind === 'own' ? 'Given by you' : d.pool.paid?.period === 'external' ? 'Paid elsewhere' : d.pool.paid ? 'Credits' : '—'} /></div>
                </div>
                {poolKind === 'own' && (
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))]">
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">RAM</span><SizeInput value={limits.memory} allowEmpty placeholder="No limit" onChange={(v) => setLimits({ ...limits, memory: v })} /></div>
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Storage</span><SizeInput value={limits.disk} allowEmpty placeholder="No limit" onChange={(v) => setLimits({ ...limits, disk: v })} /></div>
                        {(['cpu', 'ports', 'servers'] as const).map((k) => (
                            <div key={k} className="flex flex-col gap-1.5"><label htmlFor={`pl-${k}`} className="text-sm font-medium">{{ cpu: 'CPU (%)', ports: 'Ports', servers: 'Servers and apps' }[k]}</label>
                                <Input id={`pl-${k}`} inputMode="numeric" placeholder="No limit" value={limits[k] ?? ''} onChange={(e) => setLimits({ ...limits, [k]: e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')) })} /></div>
                        ))}
                    </div>
                )}
                <p className="text-xs text-muted-foreground m-0">Using now: {formatMb(d.pool.used.memory)} RAM, {formatMb(d.pool.used.disk)} storage, {d.pool.used.servers} server{d.pool.used.servers === 1 ? '' : 's'} and apps.</p>
            </Section>
            <ExtraPools d={d} onDone={() => swr.mutate()} />
        </>)}

        {tab === 'Node classes' && (
            <Section title="Node classes">
                <div className="flex gap-4 flex-wrap">
                    {d.classes.map((c) => (
                        <CheckRow key={c.id} checked={c.included || !!classes[c.id]} disabled={c.included} onChange={(v) => setClasses({ ...classes, [c.id]: v })} title={c.name}
                            hint={c.access && c.access.source !== 'host' && c.access.price ? <>Bought: <Cr n={c.access.price} /> a {c.access.period}{c.access.paidUntil ? `, renews ${day(c.access.paidUntil)}` : ''}</> : c.included ? 'Included for everyone' : undefined} />
                    ))}
                </div>
                <p className="text-xs text-muted-foreground m-0">Ticked by you: given, free. Bought ones show what they pay.</p>
            </Section>
        )}

        {tab === 'Servers & apps' && (
            <Section title="Servers & apps">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Name</th><th>Game or app</th><th>Pool</th><th>Their part</th><th></th></tr></thead>
                        <tbody>
                            {d.items.map((it) => (
                                <tr key={`${it.kind}-${it.id}`} className="border-t [&>td]:py-2.5 [&>td]:pr-4">
                                    <td data-label="Name" className="font-semibold">{it.name}</td><td data-label="Game or app">{it.game}</td><td data-label="Pool">{it.pool}</td><td data-label="Their part">{it.part}</td>
                                    <td><div className="flex justify-end"><Button variant="outline" size="sm" className="h-9" onClick={() => it.kind === 'app' ? navigate(`/app/${it.id}`) : switchServer(it.id, '/server/console')}>Open</Button></div></td>
                                </tr>
                            ))}
                            {!d.items.length && <tr><td colSpan={5} className="py-3 text-muted-foreground">None.</td></tr>}
                        </tbody>
                    </table>
                </StackTable>
            </Section>
        )}

        {tab === 'Billing' && (
            <Section title="Billing">
                {d.billingUrl ? <>
                    <div className="flex gap-3 items-center flex-wrap">
                        <span className="flex-1"><b>Credits</b> <Cr n={d.credits ?? 0} /></span>
                        <Button variant="outline" onClick={() => credits(1)}>Give credits</Button>
                        <Button variant="outline" onClick={() => credits(-1)}>Take credits</Button>
                    </div>
                    <p className="text-xs text-muted-foreground m-0">Their invoices, what renews and their history are in Paymenter's admin (<a className="underline" href={`${d.billingUrl}/admin`} target="_blank" rel="noopener noreferrer">open it</a>).</p>
                </> : <p className="text-sm text-muted-foreground m-0">Nothing is paid for here: there is no billing system yet (Host area → Payments).</p>}
            </Section>
        )}

        {tab === 'Linked' && (
            <Section title="Linked accounts">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Where</th><th>As</th><th>Status</th><th></th></tr></thead>
                        <tbody>
                            {d.linked.map((l) => (
                                <tr key={l.where} className="border-t [&>td]:py-2.5 [&>td]:pr-4"><td data-label="Where" className="font-semibold">{l.where}</td><td data-label="As">{l.as ?? '—'}</td>
                                    <td data-label="Status">{l.as ? 'Linked' : 'Not linked'}</td>
                                    <td><div className="flex justify-end">{l.as && (l.where === 'Discord' || l.where === 'Steam') ? <Button variant="outline" size="sm" className="h-9" onClick={() => unlink(l.where)}>Unlink</Button> : null}</div></td></tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
                <p className="text-xs text-muted-foreground m-0">Unlink stops roles being given there; their account there is kept.</p>
            </Section>
        )}
    </>;
}

/** Pool tab: the extra pools it has, and giving a pool */
function ExtraPools({ d, onDone }: { d: Overview, onDone: () => void }) {
    const [form, setForm] = useState({ label: '', how: 'none', until: '', days: '7', memory: 6144 as number | null, disk: 40960 as number | null, cpu: '', servers: '2', ports: '', classId: '' });
    const [change, setChange] = useState<ExtraPool | null>(null);
    const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
    const give = async () => {
        const b: any = { label: form.label, memory: form.memory, disk: form.disk, cpu: form.cpu ? Number(form.cpu) : null, servers: form.servers ? Number(form.servers) : null, ports: form.ports ? Number(form.ports) : null, classId: form.classId || null };
        if (form.how === 'until') b.endsAt = form.until;
        if (form.how === 'days') b.days = Number(form.days);
        if (await act('POST', `/hosting/accounts/${d.id}/pools`, b, `${form.label} given.`)) { set({ label: '' }); onDone(); }
    };
    const end = async (p: ExtraPool) => { if (await act('DELETE', `/hosting/pools/${p.id}`, undefined, `${poolName(p)} ended.`)) onDone(); };
    const saveChange = async () => {
        if (!change) return;
        if (await act('PATCH', `/hosting/pools/${change.id}`, { label: change.label, memory: change.size.memory, disk: change.size.disk, servers: change.size.servers }, 'Saved.')) { setChange(null); onDone(); }
    };
    return <>
        <Section title="Extra pools">
            {d.pools.length ? (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Label</th><th>Size</th><th>Ends</th><th></th></tr></thead>
                        <tbody>
                            {d.pools.map((p) => (
                                <tr key={p.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4">
                                    <td data-label="Label"><Tag tone={p.kind === 'test' ? 'amber' : p.kind === 'given' ? 'green' : 'blue'}>{p.label}</Tag></td>
                                    <td data-label="Size">{formatMb(p.size.memory)} RAM · {formatMb(p.size.disk)} · {p.size.servers ?? 'any'} servers and apps</td>
                                    <td data-label="Ends">{p.endsAt ? `${day(p.endsAt)} (${leftText(p.endsAt)})` : 'No end'}</td>
                                    <td><div className="flex gap-1.5 justify-end flex-wrap"><Button variant="outline" size="sm" className="h-9" onClick={() => setChange(p)}>Change</Button><Button variant="outline" size="sm" className="h-9" onClick={() => end(p)}>End</Button></div></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
            ) : <p className="text-sm text-muted-foreground m-0">None.</p>}
            {change && (
                <div className="rounded-xl border bg-card p-4 flex flex-col gap-3">
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]">
                        <div className="flex flex-col gap-1.5"><label htmlFor="pc1" className="text-sm font-medium">Label</label><Input id="pc1" value={change.label} onChange={(e) => setChange({ ...change, label: e.target.value })} /></div>
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">RAM</span><SizeInput value={change.size.memory} onChange={(v) => setChange({ ...change, size: { ...change.size, memory: v } })} /></div>
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Storage</span><SizeInput value={change.size.disk} onChange={(v) => setChange({ ...change, size: { ...change.size, disk: v } })} /></div>
                        <div className="flex flex-col gap-1.5"><label htmlFor="pc4" className="text-sm font-medium">Servers and apps</label><Input id="pc4" inputMode="numeric" value={change.size.servers ?? ''} onChange={(e) => setChange({ ...change, size: { ...change.size, servers: e.target.value ? Number(e.target.value.replace(/\D/g, '')) : null } })} /></div>
                    </div>
                    <div className="flex gap-2"><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={saveChange}>Save</Button><Button variant="outline" onClick={() => setChange(null)}>Cancel</Button></div>
                </div>
            )}
        </Section>
        <Section title="Give a pool">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                <div className="flex flex-col gap-1.5"><label htmlFor="gp1" className="text-sm font-medium">Label</label><Input id="gp1" value={form.label} onChange={(e) => set({ label: e.target.value })} /><span className="text-xs text-muted-foreground">Shown on the pool, to them and you.</span></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="gp2" className="text-sm font-medium">How long</label>
                    <select id="gp2" className="h-10 rounded-md border bg-background px-3 text-sm" value={form.how} onChange={(e) => set({ how: e.target.value })}>
                        <option value="none">No end</option><option value="until">Until a date</option><option value="days">For some days</option>
                    </select>
                    {form.how === 'until' && <Input type="date" aria-label="Until" value={form.until} onChange={(e) => set({ until: e.target.value })} />}
                    {form.how === 'days' && <Input inputMode="numeric" aria-label="Days" value={form.days} onChange={(e) => set({ days: e.target.value.replace(/\D/g, '') })} />}
                </div>
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]">
                <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">RAM</span><SizeInput value={form.memory} onChange={(v) => set({ memory: v })} /></div>
                <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Storage</span><SizeInput value={form.disk} onChange={(v) => set({ disk: v })} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="gp5" className="text-sm font-medium">CPU (%)</label><Input id="gp5" inputMode="numeric" placeholder="No limit" value={form.cpu} onChange={(e) => set({ cpu: e.target.value.replace(/\D/g, '') })} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="gp6" className="text-sm font-medium">Servers and apps</label><Input id="gp6" inputMode="numeric" value={form.servers} onChange={(e) => set({ servers: e.target.value.replace(/\D/g, '') })} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="gp7" className="text-sm font-medium">Ports</label><Input id="gp7" inputMode="numeric" placeholder="No limit" value={form.ports} onChange={(e) => set({ ports: e.target.value.replace(/\D/g, '') })} /></div>
            </div>
            {d.classes.length > 1 && (
                <div className="flex flex-col gap-1.5 max-w-[240px]"><label htmlFor="gp8" className="text-sm font-medium">Nodes</label>
                    <select id="gp8" className="h-10 rounded-md border bg-background px-3 text-sm" value={form.classId} onChange={(e) => set({ classId: e.target.value })}>
                        <option value="">The ones they have</option>
                        {d.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select></div>
            )}
            <div><Button className="bg-blue-600 hover:bg-blue-500 text-white" disabled={!form.label.trim()} onClick={give}>Give the pool</Button></div>
            <p className="text-xs text-muted-foreground m-0">Free for them. Give it to yourself to set servers up in it first, then transfer it with what is in it.</p>
        </Section>
    </>;
}
