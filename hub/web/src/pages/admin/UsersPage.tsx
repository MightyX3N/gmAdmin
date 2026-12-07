import { useState } from "react";
import { Loader2Icon, PencilIcon, PlusIcon, SearchIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, formatMb, useApi, type User } from "../../api";
import { PageTitle } from "../../components/Layout";
import { ConfirmButton, Field, SizeInput } from "../../components/bits";
import { useAuth } from "../../main";

type Form = {
    username: string;
    email: string;
    password: string;
    isAdmin: boolean;
    canCreate: boolean;
    externalId: string;
    memory: number | null;
    disk: number | null;
    cpu: string;
    ports: string;
};
const emptyForm: Form = {
    username: '', email: '', password: '', isAdmin: false, canCreate: true, externalId: '',
    memory: 4096, disk: 20480, cpu: '200', ports: '5',
};

export function UserDialog({ user, open, onClose, onSaved }: { user: User | null, open: boolean, onClose: () => void, onSaved: () => void }) {
    const [form, setForm] = useState<Form>(emptyForm);
    const [busy, setBusy] = useState(false);
    const [lastUser, setLastUser] = useState<User | null | undefined>(undefined);
    if (open && lastUser !== user) {
        setLastUser(user);
        setForm(user ? {
            username: user.username, email: user.email, password: '', isAdmin: user.isAdmin, canCreate: user.canCreate,
            externalId: user.externalId ?? '',
            memory: user.pool.limits.memory, disk: user.pool.limits.disk,
            cpu: user.pool.limits.cpu === null ? '' : String(user.pool.limits.cpu),
            ports: user.pool.limits.ports === null ? '' : String(user.pool.limits.ports),
        } : emptyForm);
    }
    if (!open && lastUser !== undefined) setLastUser(undefined);
    const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const body = {
            username: form.username,
            email: form.email,
            password: form.password || undefined,
            isAdmin: form.isAdmin,
            canCreate: form.canCreate,
            externalId: form.externalId.trim() || null,
            limits: {
                memory: form.memory,
                disk: form.disk,
                cpu: form.cpu === '' ? null : Number(form.cpu),
                ports: form.ports === '' ? null : Number(form.ports),
            },
        };
        const ok = user
            ? await act('PATCH', `/api/admin/users/${user.id}`, body, 'Account saved')
            : await act('POST', '/api/admin/users', body, 'Account created');
        setBusy(false);
        if (ok) { onSaved(); onClose(); }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
                <form onSubmit={save} className="grid gap-5">
                    <DialogHeader><DialogTitle>{user ? `Edit ${user.username}` : 'New account'}</DialogTitle></DialogHeader>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Username"><Input value={form.username} onChange={(e) => set('username', e.target.value)} required /></Field>
                        <Field label="Email"><Input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} required /></Field>
                        <Field label={user ? 'New password' : 'Password'} hint={user ? 'Leave empty to keep it.' : 'Leave empty to make a random one (they can be given a new one later).'}>
                            <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} />
                        </Field>
                        <Field label="External id" hint="Optional: the id of this customer in your shop or billing system.">
                            <Input value={form.externalId} onChange={(e) => set('externalId', e.target.value)} />
                        </Field>
                    </div>
                    <div className="grid gap-2">
                        <div className="font-semibold">Resource pool</div>
                        <p className="text-sm text-muted-foreground -mt-1">Shared by all of the account's servers. RAM and CPU count while a server is running; storage and ports always count. Leave a field empty for no limit.</p>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="RAM"><SizeInput value={form.memory} onChange={(v) => set('memory', v)} allowEmpty placeholder="Unlimited" /></Field>
                            <Field label="Storage"><SizeInput value={form.disk} onChange={(v) => set('disk', v)} allowEmpty placeholder="Unlimited" /></Field>
                            <Field label="CPU (%)" hint="100% = 1 core."><Input inputMode="numeric" placeholder="Unlimited" value={form.cpu} onChange={(e) => set('cpu', e.target.value.replace(/\D/g, ''))} /></Field>
                            <Field label="Ports"><Input inputMode="numeric" placeholder="Unlimited" value={form.ports} onChange={(e) => set('ports', e.target.value.replace(/\D/g, ''))} /></Field>
                        </div>
                    </div>
                    <div className="grid gap-3">
                        <label className="flex items-center justify-between gap-3 text-sm">
                            <span><span className="font-medium">Can create servers</span><br /><span className="text-muted-foreground">Off: only you (or your shop) can give this account servers.</span></span>
                            <Switch checked={form.canCreate} onCheckedChange={(v) => set('canCreate', v)} />
                        </label>
                        <label className="flex items-center justify-between gap-3 text-sm">
                            <span><span className="font-medium">Host admin</span><br /><span className="text-muted-foreground">Full control of the hub: accounts, nodes, games and every server.</span></span>
                            <Switch checked={form.isAdmin} onCheckedChange={(v) => set('isAdmin', v)} />
                        </label>
                    </div>
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                        <Button type="submit" disabled={busy}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}{user ? 'Save' : 'Create account'}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export default function UsersPage() {
    const { user: me } = useAuth();
    const usersSwr = useApi<User[]>('/api/admin/users');
    const [editing, setEditing] = useState<User | null>(null);
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const list = (usersSwr.data ?? []).filter((u) => {
        const t = search.trim().toLowerCase();
        return !t || u.username.toLowerCase().includes(t) || u.email.toLowerCase().includes(t) || (u.externalId ?? '').includes(t);
    });
    const remove = async (u: User) => {
        if (await act('DELETE', `/api/admin/users/${u.id}`, undefined, 'Account deleted')) usersSwr.mutate();
    };
    const lim = (used: number, limit: number | null, fmt: (n: number) => string) => `${fmt(used)} / ${limit === null ? '∞' : fmt(limit)}`;

    return (
        <div>
            <PageTitle title="Accounts" icon={<UsersIcon />}>
                <Button onClick={() => { setEditing(null); setOpen(true); }}><PlusIcon className="size-4 mr-1" /> New account</Button>
            </PageTitle>
            <div className="relative max-w-md mb-4">
                <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search accounts" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Card className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="text-left text-xs text-muted-foreground border-b">
                        <tr>
                            <th className="p-3 font-semibold">Account</th>
                            <th className="p-3 font-semibold hidden md:table-cell">Servers</th>
                            <th className="p-3 font-semibold hidden lg:table-cell">RAM running</th>
                            <th className="p-3 font-semibold hidden lg:table-cell">Storage</th>
                            <th className="p-3 font-semibold hidden xl:table-cell">CPU</th>
                            <th className="p-3 font-semibold hidden xl:table-cell">Ports</th>
                            <th className="p-3" />
                        </tr>
                    </thead>
                    <tbody>
                        {usersSwr.isLoading && <tr><td colSpan={7} className="p-8 text-center"><Loader2Icon className="size-5 animate-spin inline" /></td></tr>}
                        {list.map((u) => (
                            <tr key={u.id} className="border-b last:border-b-0 hover:bg-secondary/30">
                                <td className="p-3">
                                    <div className="font-medium flex items-center gap-2">
                                        {u.username}
                                        {u.isAdmin && <span className="text-[10px] font-semibold uppercase tracking-wider rounded bg-accent/20 text-accent px-1.5 py-0.5">Admin</span>}
                                        {!u.canCreate && <span className="text-[10px] font-semibold uppercase tracking-wider rounded bg-secondary text-muted-foreground px-1.5 py-0.5">No self-service</span>}
                                    </div>
                                    <div className="text-xs text-muted-foreground">{u.email}{u.externalId ? ` · ext ${u.externalId}` : ''}</div>
                                </td>
                                <td className="p-3 hidden md:table-cell">{u.pool.used.servers}</td>
                                <td className="p-3 hidden lg:table-cell">{lim(u.pool.used.memory, u.pool.limits.memory, formatMb)}</td>
                                <td className="p-3 hidden lg:table-cell">{lim(u.pool.used.disk, u.pool.limits.disk, formatMb)}</td>
                                <td className="p-3 hidden xl:table-cell">{lim(u.pool.used.cpu, u.pool.limits.cpu, (n) => `${n}%`)}</td>
                                <td className="p-3 hidden xl:table-cell">{lim(u.pool.used.ports, u.pool.limits.ports, String)}</td>
                                <td className="p-3 text-right whitespace-nowrap">
                                    <Button size="icon" variant="ghost" aria-label={`Edit ${u.username}`} onClick={() => { setEditing(u); setOpen(true); }}><PencilIcon className="size-4" /></Button>
                                    {u.id !== me?.id && (
                                        <ConfirmButton
                                            label="Delete account" size="icon" variant="ghost-destructive" ariaLabel={`Delete ${u.username}`}
                                            icon={<Trash2Icon className="size-4" />}
                                            title={`Delete ${u.username}?`}
                                            message="The account is deleted for good. Accounts that still have servers can't be deleted."
                                            onConfirm={() => remove(u)}
                                        />
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </Card>
            <UserDialog user={editing} open={open} onClose={() => setOpen(false)} onSaved={() => usersSwr.mutate()} />
        </div>
    );
}
