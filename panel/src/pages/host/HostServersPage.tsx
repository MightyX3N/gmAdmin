import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon, LockIcon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { act, formatMb, useApi } from '@/pages/hosting/api';
import { switchServer } from '@/lib/currentServer';

type Row = { kind: 'server' | 'app', id: string, name: string, game: string, node: string, state: string, memory: number, usedBy: string | null, address?: string | null, stats?: { mem: number } | null };
type Resp = { servers: Row[], apps: Row[], found: { kind: 'app', id: string, name: string, account: string, usedBy: string }[] };

const STATE: Record<string, [string, string]> = {
    running: ['Online', 'bg-green-950 text-green-300'], offline: ['Stopped', 'bg-secondary text-muted-foreground'], stopped: ['Stopped', 'bg-secondary text-muted-foreground'],
    starting: ['Starting', 'bg-amber-950 text-amber-300'], stopping: ['Stopping', 'bg-amber-950 text-amber-300'], installing: ['Installing', 'bg-blue-950 text-blue-300'],
    install_failed: ['Install failed', 'bg-red-950 text-red-300'], failed: ['Install failed', 'bg-red-950 text-red-300'], suspended: ['Suspended', 'bg-amber-950 text-amber-300'],
};
const statePill = (s: string) => {
    const [t, c] = STATE[s] ?? [s, 'bg-secondary text-muted-foreground'];
    return <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-[3px] rounded-full whitespace-nowrap ${c}`}><span className="size-[7px] rounded-full bg-current" />{t}</span>;
};

/**
 * Host area → Host servers: the host's own game servers and apps (Paymenter, Ollama, the main website…),
 * in no account's pool
 */
export default function HostServersPage() {
    const swr = useApi<Resp>('/gmadmin/host-servers', { refreshInterval: 10_000 });
    const d = swr.data;
    const open = (r: Row) => r.kind === 'app' ? navigate(`/app/${r.id}`) : switchServer(r.id, '/server/console');
    const adopt = async (f: Resp['found'][number]) => { if (await act('POST', '/gmadmin/host-servers/adopt', { kind: f.kind, id: f.id }, `${f.name} is a host server now.`)) swr.mutate(); };
    const rows = d ? [...d.servers, ...d.apps].sort((a, b) => a.name.localeCompare(b.name)) : [];
    return <>
        <PageHeading title="Host servers" sub="Your own game servers and apps: not in anyone's pool, and only seen by admins with the Host Servers permission."
            actions={<Link href="/servers/new?host=1" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-semibold bg-amber-500 hover:bg-amber-400 text-amber-950"><PlusIcon className="size-4 mr-2" />Add a host server</Link>} />
        {!d ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div> : <>
            {d.found.map((f) => (
                <div key={f.id} className="rounded-xl border border-blue-700 bg-[#1f1f23] p-4 flex gap-3 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[240px]"><b>{f.name}</b> is under the account <b>{f.account}</b>, but {f.usedBy} uses it. Move it here so it isn't tied to an account. Nothing is reinstalled.</span>
                    <Button className="bg-blue-600 hover:bg-blue-500 text-white" onClick={() => adopt(f)}>Move to host servers</Button>
                </div>
            ))}
            <Section title={`Servers and apps · ${rows.length}`}>
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Name</th><th>Game or app</th><th>Node</th><th>Status</th><th>RAM</th><th></th></tr></thead>
                        <tbody>
                            {rows.map((r) => (
                                <tr key={`${r.kind}-${r.id}`} className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-host-server={r.name}>
                                    <td data-label="Name"><span className="inline-flex gap-2 items-center flex-wrap"><b>{r.name}</b>
                                        {r.usedBy ? <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-[3px] rounded-full bg-amber-950 text-amber-300"><LockIcon className="size-3" />Used by {r.usedBy}</span>
                                            : r.address && /^https?:/.test(r.address) ? <Tag tone="blue">{r.address.replace(/^https?:\/\//, '')}</Tag> : null}</span></td>
                                    <td data-label="Game or app">{r.game}</td>
                                    <td data-label="Node">{r.node}</td>
                                    <td data-label="Status">{statePill(r.state)}</td>
                                    <td data-label="RAM">{r.kind === 'app' && r.stats ? `${formatMb(Math.round(r.stats.mem / 1048576))} of ${formatMb(r.memory)}` : formatMb(r.memory)}</td>
                                    <td><div className="flex justify-end"><Button variant="outline" size="sm" className="h-9" onClick={() => open(r)}>Open</Button></div></td>
                                </tr>
                            ))}
                            {!rows.length && <tr><td colSpan={6} className="py-3 text-muted-foreground">None yet. Add one with Add a host server.</td></tr>}
                        </tbody>
                    </table>
                </StackTable>
                <p className="text-xs text-muted-foreground m-0">You pick each one's size; it doesn't count against any account. Ones gmAdmin uses (Billing, the Assistant) can't be deleted while they are in use.</p>
            </Section>
        </>}
    </>;
}
