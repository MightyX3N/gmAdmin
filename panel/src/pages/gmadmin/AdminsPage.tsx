import { useMemo, useState } from "react";
import { CopyIcon, Loader2Icon, PencilIcon, PlusIcon, ShieldCheckIcon, Trash2Icon, TriangleAlertIcon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { txToast } from "@/components/TxToaster";
import { act, api, formatMb, useApi, type PoolInfo } from "@/pages/hosting/api";
import type { NodeClass, PoolFull } from "@/pages/billing/PoolCard";
import { ConfirmButton, Empty, Field, PageTitle, SizeInput, copyText } from "@/pages/hosting/bits";
import { cn } from "@/lib/utils";
import { StackTable } from "@/components/gm/bits";
import { useOpenPromptDialog } from "@/hooks/dialogs";
import { Cr } from "@/pages/billing/bits";
import { navigate } from "wouter/use-browser-location";
import { RoleTag } from "@/pages/host/roles/rolesApi";

type Perm = { id: string, label: string, global: boolean, dangerous: boolean, group: 'players' | 'panel' };
type AdminRow = {
    name: string;
    master: boolean;
    isSelf: boolean;
    steamId: string;
    discordId: string;
    permissions: string[];
    servers: Record<string, string[]> | null;
    pool: (PoolInfo & { canCreate: boolean }) | null;
    billing: {
        userId: number, credits: number | null, email: string | null, emailChecked: boolean,
        pool: PoolFull, classes: NodeClass[], roles: { id: number, name: string, color: string, system: string | null }[],
    } | null;
};
type Limits = { memory?: number | null, disk?: number | null, cpu?: number | null, ports?: number | null, servers?: number | null };
type AdminsResp = {
    admins: AdminRow[];
    permissions: Perm[];
    servers: { id: string, name: string }[];
    canEditMaster: boolean;
    isFullAdmin: boolean;
    myPermissions: string[];
    myServers: Record<string, string[]> | null;
    /** hosting on: accounts have pools */
    hosting: { defaults: Limits, emailReady: boolean, mode: 'tiers' | 'units', tiers: { id: number, name: string }[] } | null;
};

/** The legacy admin actions answer with { type, message } */
const adminAction = async (action: 'add' | 'edit' | 'delete', body: object) => {
    try {
        const out = await api<any>('POST', `/adminManager/${action}`, body);
        if (out?.type === 'danger' || out?.type === 'error') throw new Error(String(out.message ?? out.msg ?? 'Failed.').replace(/<br>/g, ' '));
        return out;
    } catch (error) {
        txToast.error({ title: 'Error', msg: (error as Error).message });
        return null;
    }
};

function PermChecklist({ perms, value, onChange, disabled, testId }: {
    perms: Perm[];
    value: string[];
    onChange: (v: string[]) => void;
    disabled?: (p: Perm) => boolean;
    testId?: string;
}) {
    const groups = [
        { key: 'panel', title: 'Panel' },
        { key: 'players', title: 'Players & in-game menu' },
    ] as const;
    const toggle = (id: string, on: boolean) => onChange(on ? [...new Set([...value, id])] : value.filter((v) => v !== id));
    return (
        <div className="grid gap-4 sm:grid-cols-2" data-testid={testId}>
            {groups.map((g) => {
                const list = perms.filter((p) => p.group === g.key);
                if (!list.length) return null;
                return (
                    <div key={g.key} className="grid gap-1.5 content-start">
                        <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{g.title}</div>
                        {list.map((p) => (
                            <label key={p.id} className={cn("flex items-center gap-2 text-sm", disabled?.(p) && "opacity-50")}>
                                <Checkbox
                                    checked={value.includes(p.id)}
                                    disabled={disabled?.(p)}
                                    onCheckedChange={(c) => toggle(p.id, c === true)}
                                    data-perm={p.id}
                                />
                                <span className={cn(p.dangerous && "text-warning-inline")}>{p.label}</span>
                            </label>
                        ))}
                    </div>
                );
            })}
        </div>
    );
}

function AdminDialog({ data, editing, open, onOpenChange, onSaved }: {
    data: AdminsResp;
    editing: AdminRow | null;
    open: boolean;
    onOpenChange: (o: boolean) => void;
    onSaved: (password?: string) => void;
}) {
    const isNew = !editing;
    const [name, setName] = useState(editing?.name ?? '');
    const [steam, setSteam] = useState(editing?.steamId ?? '');
    const [discord, setDiscord] = useState(editing?.discordId ?? '');
    const [perms, setPerms] = useState<string[]>(editing?.permissions ?? []);
    //per server: every server the same, or only some servers each with its own permissions
    const editorLimited = !data.isFullAdmin && !!data.myServers;
    const [scope, setScope] = useState<'all' | 'some'>(editing?.servers || editorLimited ? 'some' : 'all');
    const [servers, setServers] = useState<Record<string, string[]>>(editing?.servers ?? {});
    const [saving, setSaving] = useState(false);
    //hosting: if they can make servers, and their pool: a tier, the size they bought per unit, or its own size
    const acPool = editing?.billing?.pool;
    const startPool: Limits = acPool?.limits ?? editing?.pool?.limits ?? data.hosting?.defaults ?? {};
    const [canCreate, setCanCreate] = useState(editing?.pool?.canCreate ?? true);
    const [limits, setLimits] = useState<Limits>(startPool);
    const tiers = data.hosting?.mode === 'tiers' ? data.hosting.tiers : [];
    const startKind = !acPool || acPool.kind === 'own' || acPool.kind === 'open' ? (tiers.length || data.hosting?.mode === 'units' ? (acPool?.kind === 'own' ? 'own' : isNew ? (tiers[0] ? `t${tiers[0].id}` : 'units') : 'own') : 'own')
        : acPool.kind === 'tier' ? `t${acPool.tierId}` : 'units';
    const [poolKind, setPoolKind] = useState<string>(startKind);
    const startClasses = Object.fromEntries((editing?.billing?.classes ?? []).filter((c) => !c.included).map((c) => [c.id, !!c.has]));
    const [classes, setClasses] = useState<Record<number, boolean>>(startClasses);
    //email: the host can type it and say it's checked (no link needed)
    const [email, setEmail] = useState(editing?.billing?.email ?? '');
    const [emailChecked, setEmailChecked] = useState(editing?.billing?.emailChecked ?? false);
    const emailChanged = email.trim() !== (editing?.billing?.email ?? '') || emailChecked !== (editing?.billing?.emailChecked ?? false);

    const isAll = perms.includes('all_permissions');
    const globalPerms = data.permissions.filter((p) => p.global);
    const serverPerms = data.permissions.filter((p) => !p.global);
    const canGive = (p: Perm, serverId?: string) => {
        if (data.isFullAdmin) return true;
        if (serverId && data.myServers) return data.myServers[serverId]?.includes(p.id) ?? false;
        return data.myPermissions.includes(p.id);
    };

    const save = async () => {
        setSaving(true);
        const body: any = {
            name: name.trim(),
            citizenfxID: steam.trim(),
            discordID: discord.trim(),
            permissions: scope === 'all' || isAll ? perms : perms.filter((p) => globalPerms.some((g) => g.id === p)),
            servers: isAll ? null : scope === 'all' ? null : servers,
        };
        const out = await adminAction(isNew ? 'add' : 'edit', body);
        if (out && data.hosting && data.isFullAdmin && !isAll) {
            try {
                //only what changed: giving a tier again would end what they paid for
                const poolPart = poolKind === 'own' ? (poolKind !== startKind || JSON.stringify(limits) !== JSON.stringify(startPool) ? { limits } : {})
                    : poolKind === startKind ? {} : poolKind === 'units' ? { free: true } : { tierId: Number(poolKind.slice(1)) };
                const classPart = JSON.stringify(classes) !== JSON.stringify(startClasses) ? { classes } : {};
                const r = await api<any>('POST', '/gmadmin/admins/hosting', { name: body.name, canCreate, ...poolPart, ...classPart });
                if (r?.error) throw new Error(r.error);
            } catch (error) {
                txToast.error({ title: 'Pool not saved', msg: (error as Error).message });
            }
        }
        if (out && data.hosting && data.isFullAdmin && !isAll && emailChanged) {
            try {
                const r = await api<any>('POST', '/gmadmin/admins/email', { name: body.name, email: email.trim(), checked: emailChecked });
                if (r?.error) throw new Error(r.error);
            } catch (error) {
                txToast.error({ title: 'Email not saved', msg: (error as Error).message });
            }
        }
        setSaving(false);
        if (!out) return;
        onSaved(out.type === 'showPassword' ? out.password : undefined);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto" data-testid="admin-dialog">
                <DialogHeader>
                    <DialogTitle>{isNew ? 'Add admin' : `Edit ${editing!.name}`}</DialogTitle>
                    <DialogDescription>
                        {isNew ? 'They get a temporary password to log in with, and choose their own on the first login.' : 'Changes apply right away, also in game.'}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4">
                    <div className="grid gap-4 sm:grid-cols-3">
                        <Field label="Username">
                            <Input value={name} disabled={!isNew} onChange={(e) => setName(e.target.value)} placeholder="up to 20 letters, numbers, _ . -" />
                        </Field>
                        <Field label="Steam" hint="SteamID64, STEAM_0:… or a profile link. For the in-game menu.">
                            <Input value={steam} onChange={(e) => setSteam(e.target.value)} />
                        </Field>
                        <Field label="Discord ID" hint="Optional, for the Discord bot.">
                            <Input value={discord} onChange={(e) => setDiscord(e.target.value)} />
                        </Field>
                    </div>

                    {data.isFullAdmin && (
                        <label className="flex items-center gap-2 text-sm font-medium">
                            <Checkbox checked={isAll} onCheckedChange={(c) => setPerms(c === true ? ['all_permissions'] : [])} data-perm="all_permissions" />
                            <span className="text-warning-inline">All permissions</span>
                            <span className="text-muted-foreground font-normal">: every server, and managing gmAdmin itself (servers, nodes, admins)</span>
                        </label>
                    )}

                    {!isAll && (<>
                        <div className="grid gap-2">
                            <div className="text-sm font-medium">Servers</div>
                            <div className="flex flex-wrap gap-2">
                                <Button type="button" size="sm" variant={scope === 'all' ? 'default' : 'outline'} disabled={editorLimited}
                                    onClick={() => setScope('all')} data-testid="scope-all">Every server, same permissions</Button>
                                <Button type="button" size="sm" variant={scope === 'some' ? 'default' : 'outline'}
                                    onClick={() => setScope('some')} data-testid="scope-some">Only some servers</Button>
                            </div>
                        </div>

                        {scope === 'all' ? (
                            <Card className="p-4">
                                <PermChecklist perms={data.permissions.filter((p) => p.id !== 'all_permissions')} value={perms} onChange={setPerms}
                                    disabled={(p) => !canGive(p)} />
                            </Card>
                        ) : (<>
                            {globalPerms.some((p) => p.id !== 'all_permissions') && (
                                <Card className="p-4 grid gap-2">
                                    <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">For gmAdmin itself</div>
                                    {globalPerms.filter((p) => p.id !== 'all_permissions').map((p) => (
                                        <label key={p.id} className={cn("flex items-center gap-2 text-sm", !canGive(p) && "opacity-50")}>
                                            <Checkbox checked={perms.includes(p.id)} disabled={!canGive(p)} data-perm={p.id}
                                                onCheckedChange={(c) => setPerms(c === true ? [...perms, p.id] : perms.filter((x) => x !== p.id))} />
                                            <span className={cn(p.dangerous && "text-warning-inline")}>{p.label}</span>
                                        </label>
                                    ))}
                                </Card>
                            )}
                            {data.servers.map((srv) => {
                                const has = srv.id in servers;
                                return (
                                    <Card key={srv.id} className="p-4 grid gap-3" data-server={srv.id}>
                                        <label className="flex items-center gap-2 font-medium">
                                            <Checkbox checked={has} data-testid={`server-access-${srv.id}`}
                                                onCheckedChange={(c) => setServers((s) => {
                                                    const n = { ...s };
                                                    if (c === true) n[srv.id] = n[srv.id] ?? [];
                                                    else delete n[srv.id];
                                                    return n;
                                                })} />
                                            {srv.name}
                                        </label>
                                        {has && (
                                            <PermChecklist perms={serverPerms} value={servers[srv.id]}
                                                onChange={(v) => setServers((s) => ({ ...s, [srv.id]: v }))}
                                                disabled={(p) => !canGive(p, srv.id)} />
                                        )}
                                    </Card>
                                );
                            })}
                        </>)}
                    </>)}

                    {data.hosting && data.isFullAdmin && !isAll && (
                        <Card className="p-4 grid gap-3" data-testid="pool-editor">
                            <div className="text-sm font-medium">Pool</div>
                            <label className="flex items-center gap-2 text-sm">
                                <Checkbox checked={canCreate} onCheckedChange={(c) => setCanCreate(c === true)} data-testid="pool-can-create" />
                                Can make their own servers and apps on the nodes, from this pool
                            </label>
                            {(tiers.length > 0 || data.hosting.mode === 'units') && (
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <Field label={data.hosting.mode === 'units' ? 'Size' : 'Tier'} hint="Or set its own size below.">
                                        <select className="h-10 rounded-md border bg-background px-3 text-sm" value={poolKind} data-testid="pool-tier" onChange={(e) => setPoolKind(e.target.value)}>
                                            {tiers.map((t) => <option key={t.id} value={`t${t.id}`}>{t.name}</option>)}
                                            {data.hosting.mode === 'units' && <option value="units">{acPool?.kind === 'units' && acPool.paid ? 'What they bought (per unit)' : 'The free pool'}</option>}
                                            <option value="own">Its own size</option>
                                        </select>
                                    </Field>
                                    <Field label="Paid until">
                                        <Input disabled value={poolKind !== startKind ? '—' : acPool?.paid?.source === 'host' || acPool?.kind === 'own' ? 'Given by you: no end.' : acPool?.paid?.until ? new Date(acPool.paid.until).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : acPool?.paid?.period === 'external' ? 'Paid elsewhere' : 'Nothing to pay'} />
                                    </Field>
                                </div>
                            )}
                            {poolKind === 'own' && (
                                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))]">
                                    <Field label="RAM"><SizeInput value={limits.memory ?? null} allowEmpty placeholder="No limit" onChange={(v) => setLimits({ ...limits, memory: v })} /></Field>
                                    <Field label="Storage"><SizeInput value={limits.disk ?? null} allowEmpty placeholder="No limit" onChange={(v) => setLimits({ ...limits, disk: v })} /></Field>
                                    <Field label="CPU (%)">
                                        <Input inputMode="numeric" placeholder="No limit" value={limits.cpu ?? ''}
                                            onChange={(e) => setLimits({ ...limits, cpu: e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')) })} />
                                    </Field>
                                    <Field label="Ports">
                                        <Input inputMode="numeric" placeholder="No limit" value={limits.ports ?? ''} data-testid="pool-ports"
                                            onChange={(e) => setLimits({ ...limits, ports: e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')) })} />
                                    </Field>
                                    <Field label="Servers and apps">
                                        <Input inputMode="numeric" placeholder="No limit" value={limits.servers ?? ''} data-testid="pool-servers"
                                            onChange={(e) => setLimits({ ...limits, servers: e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')) })} />
                                    </Field>
                                </div>
                            )}
                            {acPool && (
                                <p className="text-xs text-muted-foreground m-0">
                                    Using now: {formatMb(acPool.used.memory)} RAM, {formatMb(acPool.used.disk)} storage, {acPool.used.servers} server{acPool.used.servers === 1 ? '' : 's'} and apps.
                                </p>
                            )}
                        </Card>
                    )}

                    {data.hosting && data.isFullAdmin && !isAll && editing?.billing && editing.billing.classes.length > 1 && (
                        <Card className="p-4 grid gap-3" data-testid="class-editor">
                            <div className="text-sm font-medium">Node classes</div>
                            <div className="flex gap-4 flex-wrap">
                                {editing.billing.classes.map((c) => (
                                    <label key={c.id} className="flex items-center gap-2 text-sm" data-class={c.name}>
                                        <Checkbox checked={c.included || !!classes[c.id]} disabled={c.included}
                                            onCheckedChange={(v) => setClasses({ ...classes, [c.id]: v === true })} />
                                        {c.name}
                                    </label>
                                ))}
                            </div>
                            <p className="text-xs text-muted-foreground m-0">Ticked here: given by you, free.</p>
                        </Card>
                    )}

                    {data.hosting && data.isFullAdmin && !isAll && (
                        <Card className="p-4 grid gap-3" data-testid="email-editor">
                            <div className="text-sm font-medium">Email</div>
                            <Field label="Email" hint="Payments find the account by it. Free servers can need it checked.">
                                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" data-testid="acc-email" className="sm:max-w-sm" />
                            </Field>
                            <label className="flex items-start gap-2 text-sm">
                                <Checkbox checked={emailChecked} onCheckedChange={(c) => setEmailChecked(c === true)} disabled={!email.trim()} data-testid="acc-email-checked" className="mt-0.5" />
                                <span>Email checked<br /><span className="text-xs text-muted-foreground">You know it's theirs, so they don't need the link. Untick to make them check it.</span></span>
                            </label>
                        </Card>
                    )}

                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
                    <Button onClick={save} disabled={saving || !name.trim()} data-testid="admin-save">
                        {saving && <Loader2Icon className="mr-2 h-4 w-4 animate-spin" />}{isNew ? 'Add admin' : 'Save'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const accessText = (a: AdminRow, servers: AdminsResp['servers']) => {
    if (a.master) return 'Master account';
    if (a.permissions.includes('all_permissions')) return 'All permissions';
    if (!a.servers) return `${a.permissions.length} permission${a.permissions.length === 1 ? '' : 's'} on every server`;
    const names = Object.keys(a.servers).map((id) => servers.find((s) => s.id === id)?.name ?? id);
    if (!names.length) return 'No servers';
    return names.join(', ');
};

/** What an account is: the host (everything), the owner of servers, or an admin on some servers */
const roleOf = (a: AdminRow) => a.master || a.permissions.includes('all_permissions')
    ? 'Host'
    : a.pool && a.pool.used.servers > 0 ? 'Server owner' : 'Server admin';

export default function AdminsPage({ embedded }: { embedded?: boolean }) {
    const swr = useApi<AdminsResp>('/gmadmin/admins');
    const [dialog, setDialog] = useState<{ open: boolean, editing: AdminRow | null, key: number }>({ open: false, editing: null, key: 0 });
    const [password, setPassword] = useState<string | null>(null);
    const data = swr.data;
    const sorted = useMemo(() => [...(data?.admins ?? [])].sort((a, b) => Number(b.master) - Number(a.master) || a.name.localeCompare(b.name)), [data]);
    const openPrompt = useOpenPromptDialog();
    const giveCredits = (a: AdminRow) => openPrompt({
        title: `Give credits to ${a.name}`,
        message: 'A minus number takes credits away. They are kept on the billing site.',
        placeholder: '500',
        submitLabel: 'Give',
        onSubmit: async (v) => {
            const amount = Number(String(v).replace(/[\s,]/g, ''));
            if (!Number.isInteger(amount) || !amount) return txToast.error({ title: 'Error', msg: 'Give a whole number of credits.' });
            try {
                await api('POST', `/hosting/accounts/${a.billing!.userId}/credits`, { amount });
                txToast.success(`${amount > 0 ? 'Gave' : 'Took'} ${Math.abs(amount)} credits.`);
                swr.mutate();
            } catch (error) {
                txToast.error({ title: 'Error', msg: (error as Error).message });
            }
        },
    });

    if (swr.error) {
        return <div className="w-full px-2 md:px-0">
            <PageTitle title="Admins" icon={<UsersIcon />} />
            <Empty icon={<ShieldCheckIcon />} title="No access">{(swr.error as Error).message}</Empty>
        </div>;
    }
    if (!data) return <div className="p-8 flex justify-center"><Loader2Icon className="animate-spin" /></div>;

    return (
        <div className="w-full min-w-0 flex flex-col gap-4" data-testid="admins-page">
            {embedded ? (
                <section className="rounded-xl border bg-card p-4 flex flex-col gap-3 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="m-0 text-base font-semibold flex-1">Accounts</h2>
                        <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => setDialog({ open: true, editing: null, key: Date.now() })} data-testid="add-admin">
                            <PlusIcon className="mr-2 h-4 w-4" />Add account
                        </Button>
                    </div>
                    <StackTable>
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-muted-foreground">
                                {['Name', 'Roles', 'Servers', 'Pool', 'Credits', ''].map((h, i) => <th key={i} className="font-medium p-2 border-b whitespace-nowrap">{h}</th>)}
                            </tr></thead>
                            <tbody>
                                {sorted.map((a) => {
                                    const role = roleOf(a);
                                    return (
                                        <tr key={a.name} className="border-b last:border-b-0" data-admin={a.name}>
                                            <td className="p-2.5 font-semibold">{a.name}{a.isSelf && <Badge variant="secondary" className="ml-2">You</Badge>}</td>
                                            <td className="p-2.5">
                                                {a.billing?.roles.length ? <span className="inline-flex gap-1 flex-wrap">{a.billing.roles.map((r) => <RoleTag key={r.id} name={r.name} color={r.color} />)}</span>
                                                    : <span className={role === 'Host'
                                                        ? 'inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full bg-amber-950 text-amber-300'
                                                        : 'inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full bg-secondary text-foreground'}>{role}</span>}
                                            </td>
                                            <td className="p-2.5">{role === 'Host' ? 'All' : a.pool?.used.servers ?? 0}</td>
                                            <td className="p-2.5">{a.billing && role !== 'Host'
                                                ? <span className="whitespace-nowrap">{a.billing.pool.name}{a.billing.pool.classes.length > 1 ? ` · ${a.billing.pool.classes.slice(1).join(', ')}` : ''}</span>
                                                : role === 'Server admin' ? accessText(a, data.servers) : '—'}</td>
                                            <td className="p-2.5 whitespace-nowrap">{a.billing ? <>
                                                {a.billing.credits !== null ? <Cr n={a.billing.credits} /> : '—'}
                                                {a.billing.pool.paid?.status === 'unpaid' && <span className="text-amber-300 text-xs"> · not paid</span>}
                                            </> : '—'}</td>
                                            <td className="p-2.5">
                                                <div className="flex gap-1.5 justify-end">
                                                    {a.billing && a.billing.credits !== null && <Button size="sm" variant="outline" onClick={() => giveCredits(a)} aria-label={`Give credits to ${a.name}`}>Give credits</Button>}
                                                    <Button size="sm" variant="outline" disabled={a.isSelf || (a.master && !data.canEditMaster)}
                                                        title={a.isSelf ? 'Change your own account from the menu at the top right' : undefined}
                                                        onClick={() => a.billing ? navigate(`/host/accounts/${a.billing.userId}`) : setDialog({ open: true, editing: a, key: Date.now() })} aria-label={`Edit ${a.name}`}>Edit</Button>
                                                    {!a.master && !a.isSelf && (
                                                        <ConfirmButton label="Delete" size="sm" title={`Delete ${a.name}?`}
                                                            message="They can't log in anymore, and lose their in-game admin menu."
                                                            onConfirm={async () => { if (await adminAction('delete', { name: a.name })) swr.mutate(); }} />
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </StackTable>
                </section>
            ) : <>
            <PageTitle title="Admins">
                <Button size="sm" onClick={() => setDialog({ open: true, editing: null, key: Date.now() })} data-testid="add-admin">
                    <PlusIcon className="mr-2 h-4 w-4" />Add admin
                </Button>
            </PageTitle>
            <Card className="divide-y">
                {sorted.map((a) => (
                    <div key={a.name} className="flex flex-wrap items-center gap-3 p-3" data-admin={a.name}>
                        <div className="grow min-w-0">
                            <div className="font-medium flex items-center gap-2">
                                {a.name}
                                {a.isSelf && <Badge variant="secondary">You</Badge>}
                            </div>
                            <div className="text-sm text-muted-foreground truncate">
                                {accessText(a, data.servers)}
                                {a.steamId && <> · Steam {a.steamId}</>}
                                {a.discordId && <> · Discord {a.discordId}</>}
                            </div>
                        </div>
                        <Button size="sm" variant="outline" disabled={a.isSelf || (a.master && !data.canEditMaster)}
                            title={a.isSelf ? 'Change your own account from the menu at the top right' : undefined}
                            onClick={() => setDialog({ open: true, editing: a, key: Date.now() })} aria-label={`Edit ${a.name}`}>
                            <PencilIcon className="mr-2 h-4 w-4" />Edit
                        </Button>
                        {!a.master && !a.isSelf && (
                            <ConfirmButton
                                label="Delete"
                                size="sm"
                                icon={<Trash2Icon className="mr-2 h-4 w-4" />}
                                title={`Delete ${a.name}?`}
                                message="They can't log in anymore, and lose their in-game admin menu."
                                onConfirm={async () => {
                                    if (await adminAction('delete', { name: a.name })) swr.mutate();
                                }}
                            />
                        )}
                    </div>
                ))}
            </Card>
            </>}
            {dialog.open && (
                <AdminDialog
                    key={dialog.key}
                    data={data}
                    editing={dialog.editing}
                    open={dialog.open}
                    onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))}
                    onSaved={(pwd) => {
                        setDialog((d) => ({ ...d, open: false }));
                        if (pwd) setPassword(pwd);
                        else txToast.success('Saved.');
                        swr.mutate();
                    }}
                />
            )}
            <Dialog open={!!password} onOpenChange={(o) => !o && setPassword(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Admin added</DialogTitle>
                        <DialogDescription>Give them this temporary password. They choose their own on the first login.</DialogDescription>
                    </DialogHeader>
                    <div className="flex gap-2">
                        <Input readOnly value={password ?? ''} className="font-mono text-center" data-testid="new-admin-password" />
                        <Button variant="outline" onClick={() => copyText(password ?? '')} aria-label="Copy"><CopyIcon className="h-4 w-4" /></Button>
                    </div>
                    <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                        <TriangleAlertIcon className="h-3.5 w-3.5" />It is only shown now.
                    </p>
                </DialogContent>
            </Dialog>
        </div>
    );
}
