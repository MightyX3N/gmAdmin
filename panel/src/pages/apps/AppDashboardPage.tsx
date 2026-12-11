import { useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Section, StackTable, StatusPill } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { bytesText, can, dateText, planText, useApp, useAppId, type Backup, type BackupPlan } from './appsApi';
import { useAppUpdate } from './AppBackupsPage';

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes >= 10 * 1024 ** 3 ? 0 : 1)}`;
const partPill = (state: string) => state === 'running' ? 'online' : state === 'restarting' ? 'starting' : 'stopped';

/** An app's dashboard: what it uses, an update when there is one, its containers and its backups */
export default function AppDashboardPage() {
    const id = useAppId();
    const swr = useApp(id);
    const d = swr.data;
    const backups = useApi<{ plan: BackupPlan, list: Backup[], auto: boolean }>(d && can(d, 'app.backups') ? `/gmadmin/apps/${id}/backups` : null);
    const update = useAppUpdate(id, () => swr.mutate());
    const [backingUp, setBackingUp] = useState(false);
    const [retrying, setRetrying] = useState(false);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    const lim = d.gm.limits;
    const ram = lim.memory ? `${gb(d.usage?.mem ?? 0)} / ${gb(lim.memory * 1024 ** 2)} GB` : bytesText(d.usage?.mem ?? 0);
    const disk = lim.disk ? `${gb(d.dataSize)} / ${gb(lim.disk * 1024 ** 2)} GB` : bytesText(d.dataSize);
    const gpu = d.app.settings.gpu ? 'In use' : d.gpuAvailable ? 'Not used' : 'None';
    const stats: [string, string][] = [['CPU', `${Math.round(d.usage?.cpu ?? 0)}%`], ['RAM', ram], ['Storage', disk], ['GPU', gpu]];
    const plan = backups.data?.plan;
    const last = backups.data?.list?.[0];

    const backUp = async () => {
        setBackingUp(true);
        await act('POST', `/gmadmin/apps/${id}/backups`, {}, 'Backing up. It shows in the list when it is done.');
        setBackingUp(false);
        setTimeout(() => backups.mutate(), 3000);
    };

    const setup = d.gm.setup;
    const retry = async () => {
        setRetrying(true);
        await act('POST', `/gmadmin/apps/${id}/setup/retry`, {}, 'Setting it up again.');
        setRetrying(false);
        swr.mutate();
    };

    return <>
        {setup && setup.state !== 'done' && (
            <Section title={setup.state === 'running' ? `Setting up ${setup.recipe}` : `${setup.recipe} isn't set up`}>
                {setup.state === 'running' ? (
                    <div className="flex gap-2.5 items-center text-sm">
                        <Loader2Icon className="size-4 animate-spin shrink-0" />
                        <span className="[overflow-wrap:anywhere]">{setup.step || 'Starting'}… Opening it before this is done shows its own setup screen.</span>
                    </div>
                ) : <>
                    <p className="text-sm m-0 [overflow-wrap:anywhere]">The setup stopped: {setup.error}</p>
                    {can(d, 'app.settings') && <div><Button disabled={retrying} onClick={retry}>Try again</Button></div>}
                </>}
            </Section>
        )}
        <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,170px),1fr))]">
            {stats.map(([k, v]) => (
                <div key={k} className="rounded-xl border bg-card p-4">
                    <div className="text-sm text-muted-foreground">{k}</div>
                    <div className="text-2xl font-bold mt-1 [overflow-wrap:anywhere]">{v}</div>
                </div>
            ))}
        </div>
        {d.update && can(d, 'app.backups') && (
            <Section title="Update">
                <div className="flex gap-2.5 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[200px]">
                        {d.update.build ? 'A newer build of this version is out.' : `${d.update.to} is out.`} The app's data is copied first; if the new version doesn't start, the old one comes back by itself. Undo for {d.undoDays === 7 ? 'a week' : `${d.undoDays} days`}.
                    </span>
                    <Button disabled={update.busy} onClick={update.run}>Update</Button>
                </div>
            </Section>
        )}
        <Section title="Containers">
            <StackTable>
                <table>
                    <thead><tr><th>Part</th><th>Image</th><th>Status</th></tr></thead>
                    <tbody>
                        {d.parts.map((p) => (
                            <tr key={p.service + p.image}>
                                <td data-label="Part" className="font-semibold">{p.service}</td>
                                <td data-label="Image" className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{p.image}</td>
                                <td data-label="Status"><StatusPill kind={partPill(p.state)} /></td>
                            </tr>
                        ))}
                        {!d.parts.length && <tr><td colSpan={3} className="text-sm text-muted-foreground">No containers yet.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-xs text-muted-foreground m-0">
                Runs from its docker-compose file as written.{lim.memory || lim.cpu ? ' Its limits come from the plan.' : ''}
            </p>
        </Section>
        {can(d, 'app.backups') && (
            <Section title="Backups">
                <div className="text-sm">
                    {plan ? <>{planText(plan)}{plan.set && <> · last: {last ? dateText(last.at) : 'none yet'} · {plan.keep} kept</>}</> : '…'}
                    {plan && !plan.set && d.gm.isHost && <> · <a href="/host/storage" onClick={(e) => { e.preventDefault(); navigate('/host/storage'); }} className="text-blue-300">Choose where</a></>}
                </div>
                <div className="flex gap-2 flex-wrap">
                    <Button variant="outline" disabled={backingUp || !plan?.set} onClick={backUp}>Back up now</Button>
                    <Button variant="outline" disabled={!backups.data?.list?.length} onClick={() => navigate(`/app/${id}/backups`)}>Put a backup back</Button>
                </div>
            </Section>
        )}
        {update.dialog}
    </>;
}
