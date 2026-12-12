import { useState } from 'react';
import { useParams } from 'wouter';
import { CopyIcon, CpuIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { Meter, Note, PageHeading, Section, StackTable } from '@/components/gm/bits';
import { gb, type Pool } from './poolsApi';

type Resp = {
    pool: Pool | null; why?: string;
    server: { id: string, name: string, address: string | null, kind: string } | null;
    databases: { id: number, name: string, user: string, bytes: number }[];
    installing: boolean; prefix: string; canInstall: boolean; sqlInPlan: boolean;
};
type Details = { name: string, user: string, password: string, address: string | null, host: string | null, port: number | null };

const size = (b: number) => (b >= 1048576 ? gb(Math.round(b / 1048576)) : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);

function CopyField({ label, value, secret }: { label: string, value: string, secret?: boolean }) {
    const [shown, setShown] = useState(!secret);
    const copy = () => { navigator.clipboard?.writeText(value).then(() => txToast.success(`${label} copied.`)).catch(() => { }); };
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs text-muted-foreground">{label}</span>
            <div className="flex gap-1.5">
                <code className="flex-1 p-2 rounded-md bg-background border [overflow-wrap:anywhere] text-[12.5px]">{shown ? value : '••••••••'}</code>
                {secret && !shown && <Button variant="outline" size="sm" className="h-auto" onClick={() => setShown(true)}>Show</Button>}
                <Button variant="outline" size="sm" className="h-auto w-10 p-0" aria-label={`Copy ${label}`} onClick={copy}><CopyIcon className="size-4" /></Button>
            </div>
        </div>
    );
}

/**
 * A server's (or app's) Databases tab: its databases on its pool's SQL server, with the details to put in a plugin's
 * config; or installing that SQL server when the pool has none
 */
export default function DatabasesPage({ app }: { app?: boolean }) {
    const params = useParams<{ id?: string }>();
    const base = app ? `/gmadmin/apps/${params.id}/databases` : '/gmadmin/databases';
    const swr = useApi<Resp>(base, { refreshInterval: (d) => (d?.installing ? 4000 : 0) });
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState<Details | null>(null);
    const confirm = useOpenConfirmDialog();
    const d = swr.data;
    const heading = <PageHeading title="Databases" sub={d?.server ? `On your pool's SQL server: ${d.server.kind} · ${d.pool?.label}.` : 'For addons and plugins that need a MySQL/MariaDB database.'} />;
    if (!d) return <>{heading}<div className="flex justify-center py-12"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div></>;
    if (!d.pool) return <>{heading}<div className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">{d.why}</div></>;
    const run = async (fn: () => Promise<unknown>, ok?: string) => {
        setBusy(true);
        try { await fn(); if (ok) txToast.success(ok); swr.mutate(); } catch (error) { txToast.error({ title: 'Error', msg: (error as Error).message }); } finally { setBusy(false); }
    };
    const pool = d.pool;
    if (!d.server || d.installing) {
        const memFree = pool.size.memory !== null ? pool.size.memory - pool.used.memory : null;
        return <>{heading}
            <div className="rounded-xl border border-blue-800 bg-card p-4 flex flex-col gap-3" data-testid="no-sql">
                <CpuIcon className="size-[22px] text-blue-300" />
                <b className="text-base">{d.installing ? 'Installing the SQL server…' : 'Your pool doesn\'t have a SQL server yet'}</b>
                <span className="text-sm text-zinc-300">One SQL server for the whole {pool.label} pool. Every server and app in it can then make databases on it. It's an app in your pool, so it uses the pool's memory and disk: about 150 MB of memory to start, and the size of the databases.</span>
                {d.installing ? <><Meter pct={60} /><span className="text-sm text-muted-foreground">Installing MariaDB in {pool.label}… then New database shows here.</span></>
                    : !d.sqlInPlan ? <span className="text-sm text-muted-foreground">{pool.label}'s plan doesn't include a SQL server.</span>
                        : d.canInstall ? (
                            <div className="flex gap-2 flex-wrap items-center">
                                <Button disabled={busy} onClick={() => run(() => api('POST', `${base}/install`, {}), 'Installing the SQL server.')}>Install SQL server</Button>
                                <span className="text-xs text-muted-foreground">MariaDB{memFree !== null ? ` · ${pool.label} has ${gb(memFree)} memory free` : ''}</span>
                            </div>
                        ) : <span className="text-sm text-muted-foreground">Only the pool's owner can install it.</span>}
            </div>
            <Note>It shows on Home like any app, called SQL server.</Note>
        </>;
    }
    const details = async (id: number) => {
        try { setOpen(await api<Details>('GET', `${base}/${id}`)); } catch (error) { txToast.error({ title: 'Error', msg: (error as Error).message }); }
    };
    const newPassword = (id: number) => run(async () => setOpen(await api<Details>('POST', `${base}/${id}/password`, {})), 'It has a new password. Put it in the config of what uses it.');
    const remove = (db: Resp['databases'][number]) => confirm({
        title: `Delete ${db.name}?`, message: 'Everything in it is gone. This can\'t be undone.', confirmBtnVariant: 'destructive',
        onConfirm: () => run(async () => { await api('DELETE', `${base}/${db.id}`); if (open?.name === db.name) setOpen(null); }, 'Deleted.'),
    });
    return <>{heading}
        <Section title={`This ${app ? 'app' : 'server'}'s databases · ${d.databases.length}`}>
            {!d.databases.length ? <p className="text-sm text-muted-foreground m-0">None yet.</p> : (
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>Database</th><th>User</th><th>Size</th><th /></tr></thead>
                        <tbody>{d.databases.map((db) => (
                            <tr key={db.id} data-db={db.name}>
                                <td><code>{db.name}</code></td><td><code>{db.user}</code></td><td>{size(db.bytes)}</td>
                                <td><div className="flex gap-1.5 flex-wrap">
                                    <Button variant="outline" size="sm" onClick={() => details(db.id)}>Details</Button>
                                    <Button variant="outline" size="sm" onClick={() => window.open(`/gmadmin/apps/${d.server!.id}/database/?db=${encodeURIComponent(db.name)}`, '_blank', 'noopener')}>Database</Button>
                                    <Button variant="outline" size="sm" className="text-destructive-inline" disabled={busy} onClick={() => remove(db)}>Delete</Button>
                                </div></td>
                            </tr>
                        ))}</tbody>
                    </table>
                </StackTable>
            )}
            {open && (
                <div className="rounded-lg border bg-zinc-900 p-3 flex flex-col gap-2" data-testid="db-details">
                    <b className="text-sm">{open.name} · put these in the plugin's config</b>
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                        <CopyField label="Address" value={open.address ?? ''} />
                        <CopyField label="Database" value={open.name} />
                        <CopyField label="User" value={open.user} />
                        <CopyField label="Password" value={open.password} secret />
                    </div>
                    <div className="flex gap-2 flex-wrap"><Button variant="outline" disabled={busy} onClick={() => newPassword(d.databases.find((x) => x.name === open.name)!.id)}>New password</Button></div>
                </div>
            )}
        </Section>
        <Section title="New database">
            <div className="flex gap-2 flex-wrap items-center">
                <span className="text-sm text-muted-foreground">{d.prefix}</span>
                <input aria-label="Name" placeholder="name" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))} maxLength={24}
                    className="h-10 flex-1 min-w-[180px] max-w-[300px] rounded-md border bg-background px-3 text-sm" />
                <Button disabled={busy || !name} onClick={() => run(async () => { await api('POST', base, { name }); setName(''); }, 'Database made.')}>New database</Button>
            </div>
        </Section>
        <Note>Each database has its own user that only reaches that database. Only servers and apps on this pool's node can reach {d.server.address ? <code>{d.server.address}</code> : 'it'}; it isn't open to the internet. Its size counts in the pool's disk. Deleting the {app ? 'app' : 'server'} deletes its databases.</Note>
    </>;
}
