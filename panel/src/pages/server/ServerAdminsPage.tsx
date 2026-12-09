import { useEffect, useState } from 'react';
import { CopyIcon, Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading, Section } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { copyText } from '@/pages/hosting/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';

type Row = { name: string, role: 'Owner' | 'Host' | 'Admin', permissions: string[] | null };
type Resp = { admins: Row[], permissions: { id: string, label: string }[], canManage: boolean, me: string };

const roleTag = (role: Row['role']) => role === 'Owner'
    ? 'bg-blue-950 text-blue-200' : role === 'Host' ? 'bg-amber-950 text-amber-300' : 'bg-secondary text-foreground';

/**
 * The people who can manage this server, and what each may do on it
 */
export default function ServerAdminsPage({ api = '/gmadmin/server-admins', what = 'server' }: { api?: string, what?: 'server' | 'app' }) {
    const swr = useApi<Resp>(api);
    const openConfirm = useOpenConfirmDialog();
    const [editing, setEditing] = useState<string | null>(null);
    const [perms, setPerms] = useState<string[]>([]);
    const [newName, setNewName] = useState('');
    const [password, setPassword] = useState<{ name: string, password: string } | null>(null);
    const data = swr.data;
    const editRow = data?.admins.find((a) => a.name === editing);
    useEffect(() => { if (editRow) setPerms(editRow.permissions ?? []); }, [editing]);

    if (!data) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    const labelOf = (id: string) => data.permissions.find((p) => p.id === id)?.label ?? id;
    const save = async (name: string, permissions: string[]) => {
        const out = await act<{ password?: string }>('POST', api, { name, permissions }, 'Saved.');
        if (out?.password) setPassword({ name, password: out.password });
        swr.mutate();
        return !!out;
    };
    const remove = (name: string) => openConfirm({
        title: `Remove ${name}?`, message: `They can't manage this ${what} anymore.`,
        onConfirm: async () => { await act('POST', api, { name, remove: true }, `${name} was removed.`); setEditing(null); swr.mutate(); },
    });

    return <>
        <PageHeading title="Admins" sub={`People who can manage this ${what}, and what each may do.`} />
        <Section title={`Admins of this ${what}`}>
            <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground">{['Name', 'Role', 'Can', ''].map((h, i) => <th key={i} className="font-medium p-2 border-b">{h}</th>)}</tr></thead>
                    <tbody>
                        {data.admins.map((a) => (
                            <tr key={a.name} className="border-b last:border-b-0" data-admin={a.name}>
                                <td className="p-2.5 font-semibold whitespace-nowrap">{a.name}{a.name.toLowerCase() === data.me.toLowerCase() ? ' (you)' : ''}</td>
                                <td className="p-2.5"><span className={`inline-flex text-xs font-semibold px-2.5 py-[3px] rounded-full ${roleTag(a.role)}`}>{a.role}</span></td>
                                <td className="p-2.5">{a.permissions ? (a.permissions.length ? a.permissions.map(labelOf).join(', ') : 'Nothing yet') : 'Everything'}</td>
                                <td className="p-2.5 text-right">{a.role === 'Admin' && data.canManage && <Button size="sm" variant="outline" onClick={() => setEditing(a.name)}>Edit</Button>}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {data.canManage && (
                <form className="flex gap-2 flex-wrap" onSubmit={async (e) => {
                    e.preventDefault();
                    const name = newName.trim();
                    if (name && await save(name, [])) { setNewName(''); setEditing(name); }
                }}>
                    <Input aria-label="Account name" placeholder="Account name (an existing one, or a new one)" value={newName} onChange={(e) => setNewName(e.target.value)} className="flex-1 min-w-[220px]" />
                    <Button type="submit" disabled={!newName.trim()}><PlusIcon className="size-4 mr-2" />Add admin</Button>
                </form>
            )}
        </Section>
        {editRow && editRow.role === 'Admin' && (
            <Section title={`${editRow.name} can`}>
                <div className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))]">
                    {data.permissions.map((p) => (
                        <label key={p.id} className="flex gap-2.5 items-center text-sm cursor-pointer">
                            <Checkbox checked={perms.includes(p.id)} onCheckedChange={(v) => setPerms(v ? [...perms, p.id] : perms.filter((x) => x !== p.id))} />
                            {p.label}
                        </label>
                    ))}
                </div>
                <div className="flex gap-2 flex-wrap">
                    <Button onClick={() => save(editRow.name, perms)}>Save</Button>
                    <Button variant="outline" onClick={() => setEditing(null)}>Close</Button>
                    <Button variant="outline" className="text-destructive-inline ml-auto" onClick={() => remove(editRow.name)}>Remove from this {what}</Button>
                </div>
            </Section>
        )}
        <Dialog open={!!password} onOpenChange={(o) => !o && setPassword(null)}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{password?.name} was added</DialogTitle>
                    <DialogDescription>A new account: give them this temporary password. They choose their own on the first login.</DialogDescription>
                </DialogHeader>
                <div className="flex gap-2">
                    <Input readOnly value={password?.password ?? ''} className="font-mono text-center" />
                    <Button variant="outline" onClick={() => copyText(password?.password ?? '')} aria-label="Copy"><CopyIcon className="size-4" /></Button>
                </div>
            </DialogContent>
        </Dialog>
    </>;
}
