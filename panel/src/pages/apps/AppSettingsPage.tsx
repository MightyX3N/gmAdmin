import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { PageHeading, Section } from '@/components/gm/bits';
import { MoveCard } from '@/pages/billing/MoveCard';
import { ItemPoolCard, TransferItemDialog, usePools } from '@/pages/billing/Pools';
import HostDeleteDialog from '@/pages/host/HostDeleteDialog';
import { CheckRow } from '@/pages/billing/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { can, useApp, useAppId } from './appsApi';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from './FolderPicker';
import JobDialog from './JobDialog';

/** An app's name, its GPU, its network folders, its compose file (your own apps) and removing it */
export default function AppSettingsPage() {
    const id = useAppId();
    const swr = useApp(id, 15_000);
    const pools = usePools();
    const d = swr.data;
    const roots = useFolderRoots(d?.gm.node.id);
    const compose = useApi<{ compose: string }>(d?.custom && d.gm.isHost ? `/gmadmin/apps/${id}/compose` : null, { revalidateOnFocus: false });
    const openConfirm = useOpenConfirmDialog();
    const [name, setName] = useState('');
    const [picking, setPicking] = useState<string | null>(null);
    const [yml, setYml] = useState('');
    const [job, setJob] = useState<string | null>(null);
    const [removeData, setRemoveData] = useState(false);
    const [transfer, setTransfer] = useState(false);
    const [hostDelete, setHostDelete] = useState(false);
    useEffect(() => { if (d) setName(d.gm.name); }, [d?.gm.name]);
    useEffect(() => { if (compose.data) setYml(compose.data.compose); }, [compose.data?.compose]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    const canSet = can(d, 'app.settings');

    const rename = async () => { if (await act('PUT', `/gmadmin/apps/${id}/name`, { name }, 'Saved.')) swr.mutate(); };
    const setGpu = async (on: boolean) => { await act('PUT', `/gmadmin/apps/${id}/gpu`, { on }, on ? 'It uses the GPU now.' : 'It doesn\'t use the GPU now.'); swr.mutate(); };
    const setFolder = async (key: string, p: Picked) => {
        setPicking(null);
        await act('PUT', `/gmadmin/apps/${id}/folders`, { key, root: p.root, path: p.path }, 'Saved. The app was restarted with the folder.');
        swr.mutate();
    };
    const saveCompose = async () => {
        const out = await act<{ job?: string }>('PUT', `/gmadmin/apps/${id}/compose`, { ...(await api<any>('GET', `/gmadmin/apps/${id}/compose`)), compose: yml });
        if (out?.job) setJob(out.job);
    };
    const remove = () => openConfirm({
        title: `Remove ${d.gm.name}?`,
        message: removeData
            ? 'The app and its own data (settings, database) are deleted. Its network folders stay as they are. This can\'t be undone.'
            : 'The app is removed. Its own data stays on this machine, and its network folders stay as they are.',
        actionLabel: 'Remove',
        confirmBtnVariant: 'destructive',
        onConfirm: async () => {
            const ok = await act('DELETE', `/gmadmin/apps/${id}?data=${removeData ? 1 : 0}`, undefined, `${d.gm.name} was removed.`);
            if (ok) navigate('/');
        },
    });

    return <>
        <PageHeading title="Settings" sub="Its name, what it uses, and removing it." />
        {canSet && (
            <Section title="App">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="app-name" className="text-sm font-medium">Name</label>
                        <div className="flex gap-2"><Input id="app-name" value={name} onChange={(e) => setName(e.target.value)} />
                            <Button variant="outline" disabled={!name.trim() || name === d.gm.name} onClick={rename}>Save</Button></div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium">Machine</span>
                        <span className="text-sm h-10 flex items-center">{d.gm.node.name}</span>
                    </div>
                </div>
                {d.gm.isHost && d.gpuAvailable && (
                    <CheckRow checked={d.app.settings.gpu} onChange={setGpu} title="Use the GPU" hint="For transcoding and other work the graphics chip does faster. The app is restarted." />
                )}
                {(d.gm.limits.memory > 0 || d.gm.limits.cpu > 0) && (
                    <p className="text-xs text-muted-foreground m-0">
                        Its share of {d.gm.plan ? `the ${d.gm.plan.name} pool` : 'its pool'}: {d.gm.limits.memory ? `${d.gm.limits.memory} MB RAM` : 'any RAM'}, {d.gm.limits.cpu ? `${d.gm.limits.cpu}% CPU` : 'any CPU'}.
                    </p>
                )}
            </Section>
        )}
        {canSet && d.gm.poolInfo && d.gm.mine && pools.data && (pools.data.pools.length > 0 || d.gm.poolInfo.poolId !== null) && (
            <ItemPoolCard kind="app" id={id} info={d.gm.poolInfo} pools={pools.data} onDone={() => { swr.mutate(); pools.mutate(); }} />
        )}
        {canSet && d.gm.move && (d.gm.move.to.length > 0 || d.gm.move.state) && (
            <MoveCard move={d.gm.move} kind="app" path={`/gmadmin/apps/${id}/move`} onChanged={() => swr.mutate()} />
        )}
        {d.gm.isHost && d.folders.length > 0 && (
            <Section title="Network folders">
                <div className="flex flex-col gap-2.5">
                    {d.folders.map((f) => (
                        <div key={f.key} className="flex flex-col gap-2">
                            <div className="flex gap-2.5 items-center flex-wrap p-3 border rounded-[10px]">
                                <span className="text-sm flex-1 min-w-[200px]"><b>{f.label}</b>{!f.connected && <><br /><span className="text-xs text-amber-300">Not connected right now</span></>}</span>
                                <code className="[overflow-wrap:anywhere]">{pickedText({ root: f.root, path: f.path }, roots.data)}</code>
                                <Button variant="outline" onClick={() => setPicking(picking === f.key ? null : f.key)}>Pick a folder</Button>
                            </div>
                            {picking === f.key && <FolderPicker node={d.gm.node.id} start={{ root: f.root, path: f.path }} onPick={(p) => setFolder(f.key, p)} onCancel={() => setPicking(null)} />}
                        </div>
                    ))}
                </div>
                <p className="text-xs text-muted-foreground m-0">Changing a folder doesn't move files: the app uses the new folder from now on.</p>
            </Section>
        )}
        {d.custom && d.gm.isHost && (
            <Section title="Compose file">
                <Textarea aria-label="Compose file" value={yml} onChange={(e) => setYml(e.target.value)} spellCheck={false}
                    className="font-mono text-[12.5px] min-h-[320px]" />
                <div className="flex gap-2 flex-wrap items-center">
                    <Button disabled={!compose.data || yml === compose.data.compose} onClick={saveCompose}>Save and restart</Button>
                    <span className="text-xs text-muted-foreground">Saving can be undone on Backups & updates for {d.undoDays} days.</span>
                </div>
            </Section>
        )}
        {d.gm.mine && d.gm.poolInfo && !d.gm.hostOwned && (
            <Section title="Transfer">
                <p className="text-sm text-muted-foreground m-0">Give this app to another account. It becomes theirs when they accept.</p>
                <div><Button variant="outline" onClick={() => setTransfer(true)}>Transfer</Button></div>
                {transfer && <TransferItemDialog kind="app" id={id} name={d.gm.name} onClose={(done) => { setTransfer(false); if (done) swr.mutate(); }} />}
            </Section>
        )}
        {(d.gm.isOwner || d.gm.isHost) && (
            <Section title="Remove the app">
                <CheckRow checked={removeData} onChange={setRemoveData} title="Delete its own data too" hint="Its settings and database on this machine. Network folders are never deleted." />
                <div><Button variant="destructive" onClick={() => d.gm.hostOwned || d.gm.usedBy ? setHostDelete(true) : remove()}>Remove {d.gm.name}</Button></div>
                {hostDelete && <HostDeleteDialog name={d.gm.name} usedBy={d.gm.usedBy} what={`${d.gm.name}${removeData ? ' and its own data (settings, database)' : ''} is removed.`}
                    onClose={() => setHostDelete(false)}
                    onDelete={async (typed) => { if (await act('DELETE', `/gmadmin/apps/${id}?data=${removeData ? 1 : 0}&confirm=${encodeURIComponent(typed)}`, undefined, `${d.gm.name} was removed.`)) navigate('/host/servers'); }} />}
            </Section>
        )}
        <JobDialog appId={id} jobId={job} title="Saving the compose file" onClose={(ok) => { setJob(null); swr.mutate(); compose.mutate(); if (ok) txToast.success('Saved.'); }} />
    </>;
}
