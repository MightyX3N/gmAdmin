import { Link } from 'wouter';
import { useEffect, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ItemPoolSection } from '@/pages/pools/ItemPool';
import { TransferForm } from '@/pages/pools/TransfersWaiting';
import { PageHeading, Section } from '@/components/gm/bits';
import { useOpenConfirmDialog, useOpenPromptDialog } from '@/hooks/dialogs';
import { useAdminPerms } from '@/hooks/auth';
import { act, useApi, type Server } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { getCurrentServerId } from '@/lib/currentServer';
import { txToast } from '@/components/TxToaster';
import ServerMoreSettings from './ServerMoreSettings';
import HostDeleteDialog from '@/pages/host/HostDeleteDialog';

type SettingDef = {
    key: string, label: string, type: 'string' | 'number' | 'boolean' | 'secret', default: string | number | boolean,
    description?: string, placeholder?: string, min?: number, max?: number, requiresRestart?: boolean, fromNode?: boolean,
};
type GameResp = { settings: SettingDef[], values: Record<string, string | number | boolean>, onNode?: boolean, capabilities?: { inGameMenu?: boolean, joinCheck?: boolean }, discordStatus?: boolean };
type NodeResp = { server: Server | null, canManage?: boolean, hostOwned?: boolean, pool?: import('@/pages/pools/poolsApi').Pool | null };
type RestartsResp = { schedule: string[], canEdit: boolean };

const fieldGrid = 'grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]';
const selectCls = 'h-10 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60';

function Labeled({ id, label, hint, children }: { id: string, label: string, hint?: React.ReactNode, children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{label}</label>
            {children}
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </div>
    );
}

/** "every day at 06:00", "every day at 06:00 and 18:00" */
const scheduleText = (times: string[]) => times.length
    ? `Restart every day at ${times.length === 1 ? times[0] : `${times.slice(0, -1).join(', ')} and ${times.at(-1)}`}`
    : 'No scheduled restarts';

/**
 * A server's Settings: its game's settings (the egg's variables and gmAdmin's), resources, restart schedule, and the danger zone
 */
export default function ServerSettingsPage() {
    const { hasPerm } = useAdminPerms();
    const nodeSwr = useApi<NodeResp>('/gmadmin/node-server');
    const [hostDelete, setHostDelete] = useState(false);
    const [transfer, setTransfer] = useState(false);
    const gameSwr = useApi<GameResp>('/gmadmin/game');
    const restartsSwr = useApi<RestartsResp>('/gmadmin/restarts');
    //the plan this server is paid with (the owner's billing; others don't see it)
    const openConfirm = useOpenConfirmDialog();
    const openPrompt = useOpenPromptDialog();

    const server = nodeSwr.data?.server ?? null;
    const canManage = !!nodeSwr.data?.canManage;
    const canWriteSettings = hasPerm('settings.write');
    const [env, setEnv] = useState<Record<string, string>>({});
    const [values, setValues] = useState<Record<string, string | number | boolean>>({});
    const [memory, setMemory] = useState<number | null>(0);
    const [disk, setDisk] = useState<number | null>(0);
    const [ports, setPorts] = useState('');
    const [saving, setSaving] = useState<'' | 'game' | 'res'>('');
    const [filled, setFilled] = useState(false);

    //fill the forms once (refreshes don't overwrite what's being typed)
    useEffect(() => {
        if (filled || nodeSwr.isLoading || !gameSwr.data) return;
        setFilled(true);
        setValues(gameSwr.data.values);
        if (server) {
            setEnv(Object.fromEntries(server.variables.map((v) => [v.env, v.value])));
            setMemory(server.memory);
            setDisk(server.disk);
            setPorts(server.ports.join(', '));
        }
    }, [nodeSwr.isLoading, gameSwr.data, server]);

    if (nodeSwr.isLoading || gameSwr.isLoading || !filled) {
        return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    }
    const onNode = !!gameSwr.data?.onNode;
    const defs = (gameSwr.data?.settings ?? []).filter((d) => !(onNode && d.fromNode));
    const variables = server?.variables ?? [];

    const saveGame = async () => {
        setSaving('game');
        let ok = true;
        if (server && canManage && variables.length) {
            ok = !!await act('POST', '/gmadmin/node-server', { environment: env });
        }
        if (ok && defs.length && canWriteSettings) {
            ok = !!await act('POST', '/gmadmin/game', { values: Object.fromEntries(defs.map((d) => [d.key, values[d.key]])) });
        }
        setSaving('');
        if (ok) {
            txToast.success(server?.state === 'running' ? 'Saved. It applies the next time the server starts.' : 'Saved.');
            nodeSwr.mutate(); gameSwr.mutate();
        }
    };
    const saveResources = async () => {
        setSaving('res');
        const out = await act('POST', '/gmadmin/node-server', { memory, disk }, 'Saved.');
        setSaving('');
        if (out) nodeSwr.mutate();
    };
    const changeSchedule = () => openPrompt({
        title: 'Restarts',
        message: 'Times of day to restart the server, 24-hour, separated by commas. Empty: no scheduled restarts.',
        placeholder: '06:00, 18:00',
        defaultValue: (restartsSwr.data?.schedule ?? []).join(', '),
        submitLabel: 'Save',
        onSubmit: async (text) => {
            const schedule = text.split(/[,\s]+/).filter(Boolean);
            if (await act('POST', '/gmadmin/restarts', { schedule }, schedule.length ? 'Restart schedule saved.' : 'Scheduled restarts are off.')) restartsSwr.mutate();
        },
    });
    const reinstall = () => openConfirm({
        title: 'Reinstall this server?',
        message: 'The server stops, and the game\'s install script runs again. Your own files are usually kept, but the install script can overwrite game files.',
        actionLabel: 'Reinstall',
        onConfirm: async () => { if (await act('POST', '/gmadmin/node-server/reinstall', {}, 'Reinstalling. The output shows in the Console.')) nodeSwr.mutate(); },
    });
    const remove = () => openConfirm({
        title: 'Delete this server?',
        message: server ? 'The server and all its files are deleted from its node. This can\'t be undone.' : 'The server is removed from gmAdmin. Its folder is kept.',
        actionLabel: 'Delete server',
        confirmBtnVariant: 'destructive',
        onConfirm: async () => {
            if (await act('POST', `/gmadmin/servers/${getCurrentServerId()}/remove`, {}, 'Server deleted.')) navigate('/');
        },
    });

    const gameFields = <>
        {variables.map((v) => {
            const editable = canManage;
            const inRule = v.rules.find((r) => r.startsWith('in:'));
            const isBool = v.rules.includes('boolean');
            const value = env[v.env] ?? v.default;
            const id = `var-${v.env}`;
            return (
                <Labeled key={v.env} id={id} label={v.name} hint={v.description}>
                    {inRule || isBool ? (
                        <select id={id} className={selectCls} value={value} disabled={!editable} onChange={(e) => setEnv((o) => ({ ...o, [v.env]: e.target.value }))}>
                            {(isBool ? ['1', '0'] : inRule!.slice(3).split(',')).map((o) => <option key={o} value={o}>{isBool ? (o === '1' ? 'Yes' : 'No') : o}</option>)}
                        </select>
                    ) : (
                        <Input id={id} value={value} disabled={!editable} onChange={(e) => setEnv((o) => ({ ...o, [v.env]: e.target.value }))} />
                    )}
                </Labeled>
            );
        })}
        {defs.map((d) => {
            const id = `set-${d.key}`;
            const value = values[d.key] ?? d.default;
            return (
                <Labeled key={d.key} id={id} label={d.label} hint={d.description}>
                    {d.type === 'boolean' ? (
                        <select id={id} className={selectCls} value={value ? '1' : '0'} disabled={!canWriteSettings} onChange={(e) => setValues((o) => ({ ...o, [d.key]: e.target.value === '1' }))}>
                            <option value="1">Yes</option><option value="0">No</option>
                        </select>
                    ) : (
                        <Input id={id} type={d.type === 'number' ? 'number' : d.type === 'secret' ? 'password' : 'text'} placeholder={d.placeholder}
                            min={d.min} max={d.max} value={String(value)} disabled={!canWriteSettings} autoComplete="off"
                            onChange={(e) => setValues((o) => ({ ...o, [d.key]: d.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value }))} />
                    )}
                </Labeled>
            );
        })}
    </>;
    const canSaveGame = (server && canManage && variables.length) || (defs.length && canWriteSettings);

    return <>
        <PageHeading title="Settings" sub="This server's game settings, resources and schedule." />
        <Section title="Game">
            <div className={fieldGrid}>{gameFields}</div>
            <p className="text-xs text-muted-foreground m-0">These come from the game's own settings (its egg), so every game shows its own.</p>
            {canSaveGame ? <div><Button onClick={saveGame} disabled={!!saving}>{saving === 'game' && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button></div> : null}
        </Section>
        <ItemPoolSection pool={nodeSwr.data?.pool ?? null} mine={canManage} />
        {server && (
            <Section title="Resources">
                <div className={fieldGrid}>
                    <Labeled id="res-ram" label="RAM" hint={canManage ? undefined : 'Set by the host.'}>
                        {canManage ? <SizeInput id="res-ram" value={memory} onChange={setMemory} /> : <Input id="res-ram" disabled value={`${Math.round(server.memory / 1024 * 10) / 10} GB`} />}
                    </Labeled>
                    <Labeled id="res-disk" label="Storage" hint={canManage ? undefined : 'Set by the host.'}>
                        {canManage ? <SizeInput id="res-disk" value={disk} onChange={setDisk} /> : <Input id="res-disk" disabled value={`${Math.round(server.disk / 1024 * 10) / 10} GB`} />}
                    </Labeled>
                    <Labeled id="res-ports" label="Ports" hint={<>Changed on <Link href="/server/address" className="text-blue-300">Address</Link>, from its pool.</>}>
                        <Input id="res-ports" value={ports} disabled readOnly />
                    </Labeled>
                </div>
                {canManage && <div><Button onClick={saveResources} disabled={!!saving}>{saving === 'res' && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button></div>}
            </Section>
        )}
        <Section title="Restarts">
            <div className="text-sm">
                {scheduleText(restartsSwr.data?.schedule ?? [])}
                {restartsSwr.data?.canEdit && <> · <button type="button" className="text-blue-300 hover:underline" onClick={changeSchedule}>Change</button></>}
            </div>
        </Section>
        {hasPerm('settings.view') && <ServerMoreSettings inGame={!!gameSwr.data?.capabilities?.inGameMenu} joinCheck={!!gameSwr.data?.capabilities?.joinCheck}
            discord={!!gameSwr.data?.discordStatus} canWrite={canWriteSettings} />}
        {(canManage || (!server && hasPerm('all_permissions'))) && (
            <Section title="Danger zone">
                <div className="flex gap-2 flex-wrap">
                    {server && <Button variant="outline" onClick={reinstall} disabled={server.status === 'installing'}>{server.status === 'installing' ? 'Installing…' : 'Reinstall'}</Button>}
                    {nodeSwr.data?.pool && server && !transfer && <Button variant="outline" onClick={() => setTransfer(true)}>Transfer</Button>}
                    <Button variant="destructive" onClick={() => nodeSwr.data?.hostOwned ? setHostDelete(true) : remove()}>Delete server</Button>
                    {hostDelete && server && <HostDeleteDialog name={server.name} usedBy={null} what={`${server.name} and all its files are deleted.`}
                        onClose={() => setHostDelete(false)}
                        onDelete={async (typed) => { if (await act('POST', `/gmadmin/servers/${getCurrentServerId()}/remove`, { confirmName: typed }, 'Server deleted.')) navigate('/host/servers'); }} />}
                </div>
                {transfer && server && <TransferForm kind="server" id={server.uuid} title={`Transfer ${server.name}`}
                    text={`It becomes theirs, in one of their pools on ${nodeSwr.data?.pool?.node?.name ?? 'the same node'}. You lose access to it, unless they keep you as an admin when they accept.`}
                    onDone={() => setTransfer(false)} onCancel={() => setTransfer(false)} />}
            </Section>
        )}
    </>;
}
