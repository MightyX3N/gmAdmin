import { useState } from 'react';
import { DownloadIcon, Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { PageHeading, Section, StackTable } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { bytesText, can, dateText, planText, useApp, useAppId, type Backup, type BackupPlan } from './appsApi';
import JobDialog from './JobDialog';

/** Updating an app (asks first when there's no room for the copy that makes undo possible); returns its dialog too */
export const useAppUpdate = (id: string, onDone: () => void) => {
    const [job, setJob] = useState<{ id: string, title: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const openConfirmDialog = useOpenConfirmDialog();
    const start = async (noUndo = false) => {
        setBusy(true);
        const out = await act<{ job?: string, noSpace?: boolean, message?: string }>('POST', `/gmadmin/apps/${id}/update`, { noUndo });
        setBusy(false);
        if (out?.noSpace) {
            return openConfirmDialog({
                title: 'Update without undo?',
                message: `${out.message} It can update without the copy, but then the update can't be undone.`,
                actionLabel: 'Update without undo',
                onConfirm: () => start(true),
            });
        }
        if (out?.job) setJob({ id: out.job, title: 'Updating' });
    };
    const undo = async () => {
        const out = await act<{ job?: string }>('POST', `/gmadmin/apps/${id}/undo`, {});
        if (out?.job) setJob({ id: out.job, title: 'Undoing the last update' });
    };
    const putBack = async (file: string) => {
        const out = await act<{ job?: string }>('POST', `/gmadmin/apps/${id}/backups/${encodeURIComponent(file)}/restore`, {});
        if (out?.job) setJob({ id: out.job, title: 'Putting the backup back' });
    };
    const dialog = <JobDialog appId={id} jobId={job?.id ?? null} title={job?.title ?? ''} onClose={() => { setJob(null); onDone(); }} />;
    return { busy, run: () => start(false), undo, putBack, dialog };
};

const days = (n: number) => n === 7 ? 'a week' : `${n} days`;
const shortDate = (unix: number) => new Date(unix * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Updates you can undo, and copies of the app in a network folder */
export default function AppBackupsPage() {
    const id = useAppId();
    const swr = useApp(id);
    const d = swr.data;
    const bswr = useApi<{ plan: BackupPlan, list: Backup[], auto: boolean }>(d ? `/gmadmin/apps/${id}/backups` : null);
    const upd = useAppUpdate(id, () => { swr.mutate(); bswr.mutate(); });
    const openConfirmDialog = useOpenConfirmDialog();
    const [busy, setBusy] = useState(false);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (!can(d, 'app.backups')) return <p className="text-sm text-muted-foreground">You don't have permission for this app's backups and updates.</p>;
    const plan = bswr.data?.plan;
    const list = bswr.data?.list ?? [];
    const source = d.custom ? 'your own compose file' : d.app.catalog === 'casaos' ? 'the CasaOS store' : 'the Runtipi store';

    const backUp = async () => {
        setBusy(true);
        await act('POST', `/gmadmin/apps/${id}/backups`, {}, 'Backing up. It shows in the list when it is done.');
        setBusy(false);
        setTimeout(() => bswr.mutate(), 4000);
    };
    const putBack = (b: Backup) => openConfirmDialog({
        title: 'Put this backup back',
        message: `${d.gm.name} goes back to how it was on ${dateText(b.at)}. How it is now is kept for ${days(d.undoDays)}, so this can be undone.`,
        actionLabel: 'Put back',
        onConfirm: () => upd.putBack(b.file),
    });
    const undo = () => openConfirmDialog({
        title: 'Undo the last update',
        message: `${d.gm.name} goes back to ${d.undo?.version || 'the version before'}, with its data as it was before the update.`,
        actionLabel: 'Undo',
        onConfirm: upd.undo,
    });

    return <>
        <PageHeading title="Backups & updates" sub="Updates you can undo, and copies of the app in a network folder." />
        <Section title="Updates">
            <div className="text-sm"><b>{d.version || 'Your own'}</b> · from {source} · stays on this version until you update it</div>
            {d.update && (
                <div className="rounded-xl border border-blue-800 bg-blue-950 p-4 flex gap-3 items-center flex-wrap">
                    <span className="text-sm flex-1 min-w-[220px]">
                        <b>{d.update.build ? 'A newer build of this version is out.' : `${d.update.to} is out.`}</b> The app's own data is copied first; if the new version doesn't start, the old one comes back by itself.
                    </span>
                    <Button disabled={upd.busy} onClick={upd.run}>Update</Button>
                </div>
            )}
            {d.undo && (
                <div className="flex gap-2.5 items-center flex-wrap">
                    <span className="text-sm text-muted-foreground flex-1 min-w-[220px]">
                        Last {d.undo.restore ? 'change: a backup was put back' : d.undo.edit ? 'change: the compose file was edited' : `update: ${shortDate(d.undo.at)}${d.undo.version && !d.undo.build ? `, ${d.undo.version} → ${d.version}` : ''}`}. It can be undone until {shortDate(d.undo.at + d.undoDays * 86400)}.
                    </span>
                    <Button variant="outline" onClick={undo}>Undo the last {d.undo.restore || d.undo.edit ? 'change' : 'update'}</Button>
                </div>
            )}
            <CheckRow
                checked={!(d.app.settings as { noBuilds?: boolean }).noBuilds}
                onChange={async (on) => { await act('PUT', `/gmadmin/apps/${id}/builds`, { on }); swr.mutate(); }}
                title="Check for newer builds of the same version too"
                hint="For images published as :latest. Updated ones show here; nothing updates by itself."
            />
        </Section>
        <Section title="Backups">
            <div className="text-sm">
                {plan ? <>
                    {planText(plan)}{plan.set && <>, to <b>{plan.label}</b> · {plan.keep} kept</>}
                    {d.gm.isHost && <> · <a href="/host/storage" onClick={(e) => { e.preventDefault(); navigate('/host/storage'); }} className="text-blue-300">{plan.set ? 'Change' : 'Choose where'}</a></>}
                </> : '…'}
            </div>
            {plan?.problem && <div className="text-sm text-amber-300">{plan.problem}</div>}
            <div className="flex gap-2 flex-wrap">
                <Button variant="outline" disabled={busy || !plan?.set} onClick={backUp}>Back up now</Button>
            </div>
            <CheckRow
                checked={!!bswr.data?.auto}
                onChange={async (on) => { await act('PUT', `/gmadmin/apps/${id}/backups/auto`, { on }); bswr.mutate(); }}
                title="Back up this app with the others"
                hint="Off: only when you press Back up now."
            />
            <StackTable>
                <table>
                    <thead><tr><th>When</th><th>Why</th><th>Size</th><th></th></tr></thead>
                    <tbody>
                        {list.map((b) => (
                            <tr key={b.file}>
                                <td data-label="When">{dateText(b.at)}</td>
                                <td data-label="Why" className="text-sm">{b.auto ? (plan?.when === 'weekly' ? 'Weekly' : 'Nightly') : 'By hand'}{b.version ? ` · ${b.version}` : ''}</td>
                                <td data-label="Size" className="text-sm">{bytesText(b.size)}</td>
                                <td>
                                    <div className="flex gap-1.5 flex-wrap">
                                        <Button size="sm" variant="outline" onClick={() => putBack(b)}>Put back</Button>
                                        <Button size="sm" variant="outline" asChild>
                                            <a href={`/gmadmin/apps/${id}/backups/${encodeURIComponent(b.file)}/download`} download><DownloadIcon className="size-4 mr-1.5" />Download</a>
                                        </Button>
                                    </div>
                                </td>
                            </tr>
                        ))}
                        {!list.length && <tr><td colSpan={4} className="text-sm text-muted-foreground">No backups yet.</td></tr>}
                    </tbody>
                </table>
            </StackTable>
            <p className="text-xs text-muted-foreground m-0">
                A backup holds the app's own data, its compose file and its settings. Its network folders aren't in it: they stay where they are. Putting a backup back can be undone for {days(d.undoDays)}.
            </p>
        </Section>
        {upd.dialog}
    </>;
}
