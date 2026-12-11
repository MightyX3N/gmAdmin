import { useEffect, useState } from 'react';
import { Link, useParams } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act } from '@/pages/hosting/api';
import { CheckRow } from '@/pages/billing/bits';
import { COLOR_NAME, useRoles, type Role } from './rolesApi';

/** Host area → Roles → a role: its name, what it may do, and its Discord and WordPress roles */
export default function HostRoleEditPage() {
    const { id } = useParams<{ id: string }>();
    const swr = useRoles();
    const d = swr.data;
    const isNew = id === 'new';
    const role = d?.roles.find((r) => String(r.id) === id);
    const [draft, setDraft] = useState<Partial<Role> | null>(null);
    const openConfirm = useOpenConfirmDialog();
    useEffect(() => {
        if (!d || draft) return;
        setDraft(isNew ? { name: '', color: 'blue', perms: [], forNew: false, discordRole: null, wpRoles: [] } : role ? { ...role } : null);
    }, [d, role?.id]);
    if (!d || !draft) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    const set = (p: Partial<Role>) => setDraft({ ...draft, ...p });
    const has = (p: string) => draft.perms?.includes(p) || draft.perms?.includes('all_permissions');
    const toggle = (p: string, on: boolean) => set({ perms: on ? [...new Set([...(draft.perms ?? []).filter((x) => x !== 'all_permissions'), p])] : (draft.perms ?? []).filter((x) => x !== p && x !== 'all_permissions') });
    const groups = [...new Set(d.perms.map((p) => p.group))];
    const save = async () => {
        const b = { name: draft.name, color: draft.color, perms: draft.perms, forNew: draft.forNew, discordRole: draft.discordRole ?? '', wpRoles: draft.wpRoles };
        const out = isNew ? await act('POST', '/hosting/roles', b, 'Role added.') : await act('PUT', `/hosting/roles/${id}`, b, 'Role saved.');
        if (out) { swr.mutate(); navigate('/host/roles'); }
    };
    const remove = () => openConfirm({
        title: `Delete ${draft.name}?`, message: 'Everyone who has it loses it (and its Discord and WordPress roles).', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/roles/${id}`, undefined, 'Role deleted.')) { swr.mutate(); navigate('/host/roles'); } },
    } as any);
    const discordRoles = Array.isArray(d.discord.roles) ? d.discord.roles : [];
    const WP = ['subscriber', 'contributor', 'author', 'editor', 'administrator'];
    return <>
        <Link href="/host/roles" className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground"><ChevronLeftIcon className="size-4" />Roles</Link>
        <PageHeading title={isNew ? 'Add a role' : draft.name} sub={isNew ? 'A role you make.' : role?.system ? 'One of gmAdmin\'s own roles.' : 'A role you made.'} />
        <Section title="Role">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="re1" className="text-sm font-medium">Name</label><Input id="re1" value={draft.name ?? ''} onChange={(e) => set({ name: e.target.value })} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="re2" className="text-sm font-medium">Colour</label>
                    <select id="re2" className="h-10 rounded-md border bg-background px-3 text-sm" value={draft.color} onChange={(e) => set({ color: e.target.value })}>
                        {d.colors.map((c) => <option key={c} value={c}>{COLOR_NAME[c] ?? c}</option>)}
                    </select></div>
            </div>
            <CheckRow checked={!!draft.forNew} onChange={(v) => set({ forNew: v })} title="Given to new accounts" />
        </Section>
        <Section title="What it may do">
            {groups.map((g) => (
                <div key={g} className="flex flex-col gap-2">
                    <b className="text-sm">{g}</b>
                    <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]">
                        {d.perms.filter((p) => p.group === g).map((p) => <CheckRow key={p.id} checked={!!has(p.id)} onChange={(v) => toggle(p.id, v)} title={p.label} />)}
                    </div>
                </div>
            ))}
            <p className="text-xs text-muted-foreground m-0">Every part of the host area together is a full host: all of gmAdmin.</p>
        </Section>
        <Section title="Elsewhere">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="re3" className="text-sm font-medium">Discord role</label>
                    <select id="re3" className="h-10 rounded-md border bg-background px-3 text-sm" value={draft.discordRole ?? ''} onChange={(e) => set({ discordRole: e.target.value || null })} disabled={!discordRoles.length}>
                        <option value="">None</option>
                        {discordRoles.map((r) => <option key={r.id} value={r.id}>@{r.name}</option>)}
                        {draft.discordRole && !discordRoles.some((r) => r.id === draft.discordRole) && <option value={draft.discordRole}>{draft.discordRole}</option>}
                    </select>
                    <span className="text-xs text-muted-foreground">{discordRoles.length ? 'From your Discord server.' : 'Add the Discord bot on the Roles page first.'}</span></div>
                <div className="flex flex-col gap-1.5 min-w-0"><span className="text-sm font-medium">WordPress roles{d.wordpress.length === 1 ? ` on ${d.wordpress[0].name}` : ''}</span>
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                        {WP.map((w) => <CheckRow key={w} checked={!!draft.wpRoles?.includes(w)} onChange={(v) => set({ wpRoles: v ? [...(draft.wpRoles ?? []), w] : (draft.wpRoles ?? []).filter((x) => x !== w) })} title={w.charAt(0).toUpperCase() + w.slice(1)} />)}
                    </div>
                    <span className="text-xs text-muted-foreground">{d.wordpress.length ? 'Several can be picked.' : 'Used on WordPress host servers with Roles in step on.'}</span></div>
            </div>
        </Section>
        <div className="flex gap-2 flex-wrap">
            <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save}>Save</Button>
            {!isNew && !role?.system && <Button variant="destructive" onClick={remove}>Delete role</Button>}
        </div>
    </>;
}
