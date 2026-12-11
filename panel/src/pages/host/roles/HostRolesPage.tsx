import { useState } from 'react';
import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StackTable } from '@/components/gm/bits';
import { useOpenPromptDialog } from '@/hooks/dialogs';
import { act } from '@/pages/hosting/api';
import { givesText, RoleTag, useRoles } from './rolesApi';

/**
 * Host area → Roles: Owner, Admin, User and the host's own roles, with their Discord and WordPress roles
 */
export default function HostRolesPage() {
    const swr = useRoles();
    const d = swr.data;
    const openPrompt = useOpenPromptDialog();
    const [guild, setGuild] = useState<string | null>(null);
    const [token, setToken] = useState('');
    if (!d) return <><PageHeading title="Roles" /><div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div></>;
    const discordName = (id: string | null) => !id ? '—' : Array.isArray(d.discord.roles) ? `@${d.discord.roles.find((r) => r.id === id)?.name ?? id}` : id;
    const giveOwner = () => openPrompt({
        title: 'Give the Owner role to someone else',
        message: 'They get everything, and you become an Admin. Only they can give it back.',
        placeholder: 'Their name',
        submitLabel: 'Give',
        onSubmit: async (to) => { if (await act('POST', '/hosting/roles/owner', { to }, `${to} is the owner now.`)) swr.mutate(); },
    });
    const saveDiscord = async () => {
        if (await act('PUT', '/hosting/roles/discord', { guildId: guild ?? d.discord.guildId, token: token || undefined }, 'Saved.')) { setToken(''); swr.mutate(); }
    };
    return <>
        <PageHeading title="Roles" sub="What people may do. An account can have several roles; together they give everything each role gives."
            actions={<Link href="/host/roles/new" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-amber-950"><PlusIcon className="size-4 mr-2" />Add a role</Link>} />
        <Section title={`Roles · ${d.roles.length}`}>
            <StackTable>
                <table className="w-full text-sm">
                    <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Role</th><th>What it gives</th><th>Accounts</th><th>Discord</th><th>WordPress</th><th></th></tr></thead>
                    <tbody>
                        {d.roles.map((r) => (
                            <tr key={r.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-role={r.name}>
                                <td data-label="Role"><RoleTag name={r.name} color={r.color} /></td>
                                <td data-label="What it gives">{givesText(r, d.perms)}</td>
                                <td data-label="Accounts">{r.accounts}</td>
                                <td data-label="Discord">{discordName(r.discordRole)}</td>
                                <td data-label="WordPress">{r.wpRoles.length ? r.wpRoles.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(', ') : '—'}</td>
                                <td><div className="flex gap-1.5 justify-end flex-wrap">
                                    {r.system === 'owner'
                                        ? <Button variant="outline" size="sm" className="h-9" onClick={giveOwner}>Give to someone else</Button>
                                        : <Button variant="outline" size="sm" className="h-9" onClick={() => navigate(`/host/roles/${r.id}`)}>Edit</Button>}
                                </div></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-xs text-muted-foreground m-0">Discord and WordPress: giving someone a role here gives them the matching ones there, and taking it away takes them away. Only for accounts linked to Discord, and on WordPress host servers with Roles in step on.</p>
        </Section>
        <Section title="Discord">
            <p className="text-sm text-muted-foreground m-0">A bot in your Discord server gives the roles. Make one in the Discord Developer Portal, invite it with Manage Roles, and put its role above the roles it gives.</p>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="rd1" className="text-sm font-medium">Discord server ID</label>
                    <Input id="rd1" value={guild ?? d.discord.guildId} onChange={(e) => setGuild(e.target.value)} /></div>
                <div className="flex flex-col gap-1.5 min-w-0"><label htmlFor="rd2" className="text-sm font-medium">Bot token</label>
                    <Input id="rd2" type="password" autoComplete="off" placeholder={d.discord.tokenSet ? '•••••••• (set)' : ''} value={token} onChange={(e) => setToken(e.target.value)} />
                    <span className="text-xs text-muted-foreground">Kept like a password: it is never shown again.</span></div>
            </div>
            {d.discord.roles && !Array.isArray(d.discord.roles) && <p className="text-sm text-amber-300 m-0">{d.discord.roles.error}</p>}
            <div><Button variant="outline" onClick={saveDiscord}>Save</Button></div>
        </Section>
    </>;
}
