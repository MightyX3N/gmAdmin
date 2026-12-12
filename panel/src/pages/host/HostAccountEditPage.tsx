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
import { CheckRow } from '@/pages/billing/bits';
import { gb, type Pool } from '@/pages/pools/poolsApi';
import type { Product } from '@/pages/shop/shopApi';
import { switchServer } from '@/lib/currentServer';
import { cn } from '@/lib/utils';
import { RoleTag, type Role } from './roles/rolesApi';

type Overview = {
    id: number, uuid: string, username: string, email: string, emailChecked: boolean, createdAt: number, lastSeen: number | null, master: boolean, isSelf: boolean,
    signIn: string[], roles: { id: number, name: string, color: string, system: string | null, source: string }[], allRoles: Role[],
    pools: Pool[],
    /** the credits wallet (null when the host doesn't use credits) */
    credits: number | null,
    items: { kind: 'server' | 'app', id: string, name: string, game: string, pool: string, part: string }[],
    linked: { where: string, as: string | null }[],
};

const TABS = ['Overview', 'Pools', 'Servers & apps', 'Billing', 'Linked'] as const;
type Tab = typeof TABS[number];
const AVATAR = ['bg-cyan-600', 'bg-pink-600', 'bg-violet-600', 'bg-emerald-600', 'bg-orange-600', 'bg-blue-600'];
const day = (ts: number) => new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const when = (ts: number) => new Date(ts).toDateString() === new Date().toDateString() ? `today ${new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : day(ts);
const SOURCE: Record<string, string> = { kofi: 'a Ko-fi membership', api: 'the API', discord: 'Discord', new: 'being a new account', shop: 'the shop' };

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
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!d) return;
        setRoles(d.roles.map((r) => r.id));
        setEmail(d.email);
        setChecked(d.emailChecked);
    }, [d?.id, swr.data]);
    if (!d || roles === null) {
        return swr.error ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div>
            : <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    }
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
            {tab === 'Overview' && <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy} onClick={save}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button>}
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

        {tab === 'Pools' && (isHost ? <Section title="Pools"><p className="text-sm text-muted-foreground m-0">A host has no pool: everything is theirs.</p></Section> : <AccountPools d={d} onDone={() => swr.mutate()} />)}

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

        {tab === 'Billing' && <AccountBilling d={d} openPrompt={openPrompt} />}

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

/** Pools tab: its pools (one per node) and giving a pool, free */
function AccountPools({ d, onDone }: { d: Overview, onDone: () => void }) {
    const shop = useApi<{ products: Product[], nodes: { id: number, name: string }[] }>('/hosting/shop');
    const openConfirm = useOpenConfirmDialog();
    const [form, setForm] = useState({ productId: '', nodeId: '', until: '', memory: 4096 as number | null, disk: 20480 as number | null, servers: '2', ports: '4' });
    const [edit, setEdit] = useState<Pool | null>(null);
    const set = (p: Partial<typeof form>) => setForm({ ...form, ...p });
    const products = shop.data?.products ?? [];
    const nodes = (shop.data?.nodes ?? []).filter((n) => !d.pools.some((p) => p.node?.id === n.id));
    const nodeId = form.nodeId || String(nodes[0]?.id ?? '');
    const give = async () => {
        const b: any = { nodeId: Number(nodeId), endsAt: form.until ? new Date(form.until).getTime() : null };
        if (form.productId) b.productId = Number(form.productId);
        else Object.assign(b, { memory: form.memory, disk: form.disk, servers: form.servers ? Number(form.servers) : null, ports: form.ports ? Number(form.ports) : null });
        if (await act('POST', `/hosting/accounts/${d.id}/pools`, b, 'Pool given.')) { set({ until: '' }); onDone(); }
    };
    const end = (p: Pool) => openConfirm({
        title: `End ${p.label}?`, message: 'Everything in it is deleted: its servers, apps and databases.', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/pools/${p.id}`, undefined, `${p.label} ended.`)) onDone(); },
    } as any);
    const saveEdit = async () => {
        if (!edit) return;
        if (await act('PATCH', `/hosting/pools/${edit.id}`, { label: edit.label, memory: edit.size.memory, disk: edit.size.disk, servers: edit.size.servers, ports: edit.size.ports, endsAt: edit.endsAt }, 'Saved.')) { setEdit(null); onDone(); }
    };
    const using = (p: Pool) => [
        p.size.memory !== null ? `${gb(p.used.memory)} of ${gb(p.size.memory)}` : `${gb(p.used.memory)}`,
        `${p.used.items}${p.size.servers !== null ? ` of ${p.size.servers}` : ''} servers`,
        `${p.used.ports}${p.size.ports !== null ? ` of ${p.size.ports}` : ''} ports`,
    ].join(' · ');
    const planOf = (p: Pool) => p.sub ? `${p.plan} · shop, ${p.sub.status === 'active' && p.sub.paidUntil ? `renews ${day(p.sub.paidUntil)}` : p.sub.status}`
        : `${p.plan || 'Given by you'}${p.kind === 'given' && p.plan && p.plan !== 'Given by the host' ? ' · given by you' : ''} · ${p.endsAt ? `ends ${day(p.endsAt)}` : 'no end'}`;
    return <>
        <Section title={`Pools · ${d.pools.length}`}>
            {d.pools.length ? (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>Pool</th><th>Node</th><th>Plan</th><th>Using</th><th></th></tr></thead>
                        <tbody>{d.pools.map((p) => (
                            <tr key={p.id} data-pool={p.label}>
                                <td><b>{p.label}</b>{p.status !== 'active' && <> <Tag tone="amber">{p.status === 'paused' ? 'Paused' : 'Moving'}</Tag></>}</td>
                                <td>{p.node?.name ?? '—'}</td><td>{planOf(p)}</td><td>{using(p)}</td>
                                <td><div className="flex gap-1.5 flex-wrap justify-end">
                                    <Button variant="outline" size="sm" asChild><Link href={`/host/pools/${p.id}/ports`}>Ports</Link></Button>
                                    <Button variant="outline" size="sm" asChild><Link href={`/host/pools/${p.id}/location`}>Move</Link></Button>
                                    {!p.sub && <Button variant="outline" size="sm" onClick={() => setEdit(p)}>Edit</Button>}
                                    {!p.sub && <Button variant="destructive" size="sm" onClick={() => end(p)}>End</Button>}
                                </div></td>
                            </tr>
                        ))}</tbody>
                    </table>
                </StackTable>
            ) : <p className="text-sm text-muted-foreground m-0">None.</p>}
            {edit && (
                <div className="rounded-xl border bg-card p-4 flex flex-col gap-3">
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]">
                        <div className="flex flex-col gap-1.5"><label htmlFor="pe1" className="text-sm font-medium">Name</label><Input id="pe1" value={edit.label} onChange={(e) => setEdit({ ...edit, label: e.target.value })} /></div>
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Memory</span><SizeInput value={edit.size.memory} allowEmpty placeholder="No limit" onChange={(v) => setEdit({ ...edit, size: { ...edit.size, memory: v } })} /></div>
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Disk</span><SizeInput value={edit.size.disk} allowEmpty placeholder="No limit" onChange={(v) => setEdit({ ...edit, size: { ...edit.size, disk: v } })} /></div>
                        {(['servers', 'ports'] as const).map((k) => (
                            <div key={k} className="flex flex-col gap-1.5"><label htmlFor={`pe-${k}`} className="text-sm font-medium">{k === 'servers' ? 'Servers and apps' : 'Ports'}</label>
                                <Input id={`pe-${k}`} inputMode="numeric" placeholder="No limit" value={edit.size[k] ?? ''} onChange={(e) => setEdit({ ...edit, size: { ...edit.size, [k]: e.target.value ? Number(e.target.value.replace(/\D/g, '')) : null } })} /></div>
                        ))}
                        <div className="flex flex-col gap-1.5"><label htmlFor="pe6" className="text-sm font-medium">Until</label>
                            <Input id="pe6" type="date" value={edit.endsAt ? new Date(edit.endsAt).toISOString().slice(0, 10) : ''} onChange={(e) => setEdit({ ...edit, endsAt: e.target.value ? new Date(e.target.value).getTime() : null })} /><span className="text-xs text-muted-foreground">Empty: no end.</span></div>
                    </div>
                    <div className="flex gap-2"><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={saveEdit}>Save</Button><Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button></div>
                </div>
            )}
        </Section>
        <Section title="Give a pool, free">
            {!nodes.length ? <p className="text-sm text-muted-foreground m-0">They have a pool on every node already (one per node).</p> : <>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                    <div className="flex flex-col gap-1.5"><label htmlFor="gp1" className="text-sm font-medium">Plan</label>
                        <select id="gp1" className="h-10 rounded-md border bg-background px-3 text-sm" value={form.productId} onChange={(e) => set({ productId: e.target.value })}>
                            {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            <option value="">Its own size</option>
                        </select><span className="text-xs text-muted-foreground">Its sizes come from the product; or set them here.</span></div>
                    <div className="flex flex-col gap-1.5"><label htmlFor="gp2" className="text-sm font-medium">Node</label>
                        <select id="gp2" className="h-10 rounded-md border bg-background px-3 text-sm" value={nodeId} onChange={(e) => set({ nodeId: e.target.value })}>
                            {nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </select></div>
                    <div className="flex flex-col gap-1.5"><label htmlFor="gp3" className="text-sm font-medium">Until</label>
                        <Input id="gp3" type="date" value={form.until} onChange={(e) => set({ until: e.target.value })} /><span className="text-xs text-muted-foreground">Empty: no end.</span></div>
                </div>
                {!form.productId && (
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))]">
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Memory</span><SizeInput value={form.memory} allowEmpty placeholder="No limit" onChange={(v) => set({ memory: v })} /></div>
                        <div className="flex flex-col gap-1.5"><span className="text-sm font-medium">Disk</span><SizeInput value={form.disk} allowEmpty placeholder="No limit" onChange={(v) => set({ disk: v })} /></div>
                        <div className="flex flex-col gap-1.5"><label htmlFor="gp6" className="text-sm font-medium">Servers and apps</label><Input id="gp6" inputMode="numeric" placeholder="No limit" value={form.servers} onChange={(e) => set({ servers: e.target.value.replace(/\D/g, '') })} /></div>
                        <div className="flex flex-col gap-1.5"><label htmlFor="gp7" className="text-sm font-medium">Ports</label><Input id="gp7" inputMode="numeric" placeholder="No limit" value={form.ports} onChange={(e) => set({ ports: e.target.value.replace(/\D/g, '') })} /></div>
                    </div>
                )}
                <div><Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={give}>Give pool</Button></div>
            </>}
            <p className="text-xs text-muted-foreground m-0">A given pool works like a bought one, without payment. Their bought pools are changed in the shop, by them.</p>
        </Section>
    </>;
}

/** Billing tab: the credits wallet, plans that renew and orders, from the shop */
function AccountBilling({ d, openPrompt }: { d: Overview, openPrompt: ReturnType<typeof useOpenPromptDialog> }) {
    const swr = useApi<{ credits: number, creditsOn: boolean, creditsName: string, history: { created_at: number, what: string, amount: number }[], subs: any[], orders: any[] }>(`/hosting/accounts/${d.id}/billing`);
    const openConfirm = useOpenConfirmDialog();
    const b = swr.data;
    if (!b) return <div className="flex justify-center py-8"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    const credits = (sign: 1 | -1) => openPrompt({
        title: sign > 0 ? `Give ${b.creditsName} to ${d.username}` : `Take ${b.creditsName} from ${d.username}`,
        message: 'Added to (or taken from) their credits wallet.', placeholder: '500', submitLabel: sign > 0 ? 'Give' : 'Take',
        onSubmit: async (v) => {
            const amount = Number(String(v).replace(/[\s,]/g, ''));
            if (!Number.isInteger(amount) || amount <= 0) return;
            if (await act('POST', `/hosting/accounts/${d.id}/credits`, { amount: amount * sign }, 'Done.')) swr.mutate();
        },
    });
    const post = (path: string, ok: string) => async () => { if (await act('POST', path, {}, ok)) swr.mutate(); };
    return <>
        {b.creditsOn && (
            <Section title="Credits wallet">
                <div className="flex gap-3 items-center flex-wrap">
                    <span className="flex-1 text-xl font-bold">{b.credits.toLocaleString('en-US')} {b.creditsName}</span>
                    <Button variant="outline" onClick={() => credits(1)}>Give credits</Button>
                    <Button variant="outline" onClick={() => credits(-1)}>Take credits</Button>
                </div>
                {b.history.length > 0 && (
                    <StackTable><table className="w-full text-sm">
                        <thead><tr><th>Date</th><th>What</th><th>Credits</th></tr></thead>
                        <tbody>{b.history.map((h, i) => <tr key={i}><td>{day(h.created_at)}</td><td>{h.what}</td><td>{h.amount > 0 ? '+' : '−'}{Math.abs(h.amount).toLocaleString('en-US')}</td></tr>)}</tbody>
                    </table></StackTable>
                )}
            </Section>
        )}
        <Section title="Plans">
            {!b.subs.length ? <p className="text-sm text-muted-foreground m-0">None.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>Pool</th><th>Plan</th><th>Each period</th><th>Paid with</th><th></th><th></th></tr></thead>
                    <tbody>{b.subs.map((s) => (
                        <tr key={s.id}><td>{s.pool?.label ?? '—'}</td><td>{s.product?.name}{s.options?.length ? ` + ${s.options.join(', ')}` : ''}</td><td>{s.priceText}</td><td>{s.payName ?? s.pay}</td>
                            <td>{s.status === 'active' ? <Tag tone="green">Active</Tag> : <Tag>{s.status === 'cancelled' ? `Cancelled: ends ${s.paidUntil ? day(s.paidUntil) : ''}` : 'Payment failed'}</Tag>}</td>
                            <td>{s.status !== 'cancelled' && <Button variant="outline" size="sm" onClick={() => openConfirm({ title: 'Cancel this plan?', message: 'It runs to the end of what was paid, then the pool ends.', confirmBtnVariant: 'destructive', onConfirm: post(`/hosting/shop/subs/${s.id}/cancel`, 'Cancelled.') } as any)}>Cancel</Button>}</td></tr>
                    ))}</tbody>
                </table></StackTable>
            )}
        </Section>
        <Section title="Orders">
            {!b.orders.length ? <p className="text-sm text-muted-foreground m-0">None.</p> : (
                <StackTable><table className="w-full text-sm">
                    <thead><tr><th>Order</th><th>What</th><th>Amount</th><th></th><th></th></tr></thead>
                    <tbody>{b.orders.map((o) => (
                        <tr key={o.id}><td>#{o.id} · {day(o.at)}</td><td>{o.what}</td><td>{o.amountText}</td>
                            <td>{o.status === 'paid' ? <Tag tone="green">Paid</Tag> : <Tag>{o.status === 'refunded' ? 'Refunded' : o.status === 'failed' ? 'Failed' : 'Not paid'}</Tag>}</td>
                            <td>{o.canRefund && <Button variant="outline" size="sm" onClick={() => openConfirm({ title: `Refund order #${o.id}?`, message: `${o.amountText} goes back (${o.payName}).`, confirmBtnVariant: 'destructive', onConfirm: post(`/hosting/shop/orders/${o.id}/refund`, 'Refunded.') } as any)}>Refund</Button>}</td></tr>
                    ))}</tbody>
                </table></StackTable>
            )}
            <p className="text-xs text-muted-foreground m-0">From the shop. Refunds go back through Stripe or PayPal; credit payments go back to the wallet.</p>
        </Section>
    </>;
}
