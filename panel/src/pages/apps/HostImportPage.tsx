import { useState } from 'react';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { PageHeading, Section, StackTable } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { bytesText, dateText, reachText, type Backup } from './appsApi';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from './FolderPicker';
import JobDialog from './JobDialog';
import { AgentOrError } from './AgentCard';

type ZApp = { id: string, storeId: string, catalog: string, name: string, version: string, size: number, folders: string[] | null, net: string, lan: string, tunnels: number, takenOver?: string, problem?: string };
type ZInfo = { found: boolean, running: boolean, apps: ZApp[], playit: boolean, backups: string, shares: string[], problem?: string };

const source = (a: ZApp) => a.catalog === 'custom' ? 'your own compose file' : `${a.catalog === 'casaos' ? 'CasaOS' : 'Runtipi'} store`;
const reached = (a: ZApp) => [a.lan ? `Local address ${a.lan}` : '', a.net !== 'home' ? (a.net === 'playit' ? 'playit' : reachText(a.net)) : ''].filter(Boolean).join(' · ') || 'Local network';

/** Host area → Library → Import from ZeroOS: take ZeroOS's apps over where they are, or bring them back from its backups */
export default function HostImportPage() {
    const swr = useApi<ZInfo>('/gmadmin/import');
    const d = swr.data;
    const openConfirm = useOpenConfirmDialog();
    const roots = useFolderRoots();
    const [busy, setBusy] = useState<string | null>(null);
    const [where, setWhere] = useState<Picked | null>(null);
    const [picking, setPicking] = useState(false);
    const bswr = useApi<{ apps: Record<string, Backup[]> }>(where ? `/gmadmin/import/backups?${new URLSearchParams({ root: where.root, path: where.path })}` : null);
    const [job, setJob] = useState<{ job: string, id: string, name: string } | null>(null);
    if (!d) return swr.error
        ? <><PageHeading title="Import from ZeroOS" sub="Move your ZeroOS apps to gmAdmin and keep everything they have." /><AgentOrError error={swr.error} onInstalled={() => swr.mutate()} /></>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;

    const takeOver = (a: ZApp) => openConfirm({
        title: `Take over ${a.name}?`,
        message: `ZeroOS stops ${a.name} and lets go of it; gmAdmin starts it from the same folder, with the same data, network folders, address and port. Nothing is copied.${a.tunnels ? ' Its playit tunnels come along (gmAdmin uses ZeroOS\'s playit account from now on).' : ''}`,
        actionLabel: 'Take over',
        onConfirm: async () => {
            setBusy(a.id);
            const out = await act<{ id: string, problem?: string }>('POST', `/gmadmin/import/apps/${encodeURIComponent(a.id)}`, {}, `${a.name} was taken over.`);
            setBusy(null);
            if (out?.problem) openConfirm({ title: `${a.name} was taken over`, message: out.problem, actionLabel: 'Open it', onConfirm: () => navigate(`/app/${out.id}`) });
            swr.mutate();
        },
    });
    const putBack = (b: Backup) => openConfirm({
        title: `Put back ${b.name}?`,
        message: `${b.name} is installed from its ZeroOS backup of ${dateText(b.at)} (${bytesText(b.size)}). Its network folders are found again by their name.`,
        actionLabel: 'Put back',
        onConfirm: async () => {
            const out = await act<{ job: string, id: string }>('POST', `/gmadmin/import/backups/${encodeURIComponent(b.appId)}/${encodeURIComponent(b.file)}/install?${new URLSearchParams({ root: where!.root, path: where!.path })}`, {});
            if (out?.job) setJob({ job: out.job, id: out.id, name: b.name });
        },
    });
    const backups = Object.values(bswr.data?.apps ?? {});

    return <>
        <a href="/host/apps" onClick={(e) => { e.preventDefault(); navigate('/host/apps'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />Library
        </a>
        <PageHeading title="Import from ZeroOS" sub="Move your ZeroOS apps to gmAdmin and keep everything they have." />
        <Section title="On this machine">
            {d.problem && <div className="text-sm text-amber-300">{d.problem}</div>}
            {!d.found ? <div className="text-sm text-muted-foreground">ZeroOS isn't on this machine (there is no <code>/var/lib/zeroos</code>).</div> : <>
                <StackTable>
                    <table>
                        <thead><tr><th>App</th><th>Its data</th><th>Network folders</th><th>Reached</th><th></th></tr></thead>
                        <tbody>
                            {d.apps.map((a) => (
                                <tr key={a.id} data-zapp={a.id}>
                                    <td data-label="App" className="font-semibold">{a.name}<div className="text-xs text-muted-foreground font-normal">{[a.version, source(a)].filter(Boolean).join(' · ')}</div></td>
                                    <td data-label="Its data" className="text-sm">{a.takenOver ? '—' : bytesText(a.size)}</td>
                                    <td data-label="Network folders" className="text-sm">{a.folders?.length ? a.folders.join(', ') : '—'}</td>
                                    <td data-label="Reached" className="text-sm">{reached(a)}</td>
                                    <td>{a.takenOver
                                        ? <a href={`/app/${a.takenOver}`} className="text-sm text-green-300">Taken over</a>
                                        : <Button size="sm" disabled={!!busy} onClick={() => takeOver(a)}>{busy === a.id && <Loader2Icon className="size-4 mr-2 animate-spin" />}Take over</Button>}</td>
                                </tr>
                            ))}
                            {!d.apps.length && <tr><td colSpan={5} className="text-sm text-muted-foreground">ZeroOS has no apps.</td></tr>}
                        </tbody>
                    </table>
                </StackTable>
                <ol className="text-sm m-0 pl-5 flex flex-col gap-1.5">
                    <li>gmAdmin reads ZeroOS's apps on this machine (<code>/var/lib/zeroos</code>).</li>
                    <li>Take over stops the app in ZeroOS and starts it in gmAdmin from the same folder: the same data, network folders, address and port. Nothing is copied.</li>
                    <li>playit tunnels, the backup schedule and network folders are set up in gmAdmin from ZeroOS's settings.</li>
                    <li>When every app is taken over, remove ZeroOS: <code>sudo systemctl disable --now zeroos</code>. Its folder stays until you delete it.</li>
                </ol>
            </>}
        </Section>
        <Section title="From a ZeroOS backup in a network folder">
            <div className="flex flex-col gap-1.5 max-w-[520px]">
                <span className="text-sm font-medium">Where ZeroOS's backups are</span>
                <div className="flex gap-2 items-center flex-wrap">
                    <code className="flex-1 min-w-0 [overflow-wrap:anywhere]">{where ? pickedText(where, roots.data) : d.backups || 'Not picked'}</code>
                    <Button variant="outline" onClick={() => setPicking(!picking)}>Pick the folder</Button>
                </div>
            </div>
            {picking && <FolderPicker onPick={(p) => { setWhere(p); setPicking(false); }} onCancel={() => setPicking(false)} />}
            {where && (bswr.error ? <div className="text-sm text-red-300">{(bswr.error as Error).message}</div>
                : !bswr.data ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
                    : !backups.length ? <div className="text-sm text-muted-foreground">No backups of apps in that folder.</div>
                        : <>
                            <div className="text-sm">Found {backups.length} app{backups.length === 1 ? '' : 's'} with backups: {backups.slice(0, 4).map((l) => `${l[0].name} (${dateText(l[0].at)})`).join(', ')}{backups.length > 4 ? ', …' : ''}</div>
                            <StackTable>
                                <table>
                                    <thead><tr><th>App</th><th>Newest backup</th><th>Size</th><th></th></tr></thead>
                                    <tbody>
                                        {backups.map((l) => (
                                            <tr key={l[0].appId}>
                                                <td data-label="App" className="font-semibold">{l[0].name}<div className="text-xs text-muted-foreground font-normal">{l[0].version}</div></td>
                                                <td data-label="Newest backup" className="text-sm">{dateText(l[0].at)}</td>
                                                <td data-label="Size" className="text-sm">{bytesText(l[0].size)}</td>
                                                <td><Button size="sm" variant="outline" onClick={() => putBack(l[0])}>Put back</Button></td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </StackTable>
                        </>)}
            <p className="text-xs text-muted-foreground m-0">For a new machine: the app's data comes back from the backup, and its network folders are found again by their name.</p>
        </Section>
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Putting back ${job?.name ?? ''}`}
            onClose={() => { const id = job?.id; setJob(null); swr.mutate(); if (id) navigate(`/app/${id}`); }} />
    </>;
}
