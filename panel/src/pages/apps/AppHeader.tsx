import { useState } from 'react';
import { ChevronLeftIcon, DatabaseIcon, ExternalLinkIcon, PlayIcon, RotateCwIcon, SquareIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { useLocation } from 'wouter';
import { Button } from '@/components/ui/button';
import { StatusPill, Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';
import { appKind, can, useApp, type AppDetail } from './appsApi';

/** Opens an app's page in a new tab (its home address, or where it is reached from outside) */
export const openApp = async (id: string) => {
    //the tab opens now (browsers block it after a wait), and is sent where the app is
    const tab = window.open('about:blank', '_blank');
    const out = await act<{ url: string }>('GET', `/gmadmin/apps/${id}/open`);
    if (!out?.url) {
        tab?.close();
        return;
    }
    if (tab) tab.location.href = out.url;
    else window.location.href = out.url;
};

/** Starts, stops or restarts an app */
export const useAppPower = (d: AppDetail | undefined, onDone: () => void) => {
    const [busy, setBusy] = useState(false);
    const openConfirmDialog = useOpenConfirmDialog();
    const run = async (action: 'start' | 'stop' | 'restart') => {
        setBusy(true);
        await act('POST', `/gmadmin/apps/${d!.gm.id}/${action}`, {}, { start: 'Started.', stop: 'Stopped.', restart: 'Restarted.' }[action]);
        setBusy(false);
        onDone();
    };
    const power = (action: 'start' | 'stop' | 'restart') => {
        if (action === 'start') return run(action);
        openConfirmDialog({
            title: action === 'stop' ? 'Stop the app' : 'Restart the app',
            message: `${action === 'stop' ? 'Stop' : 'Restart'} ${d!.gm.name}? People using it are cut off${action === 'restart' ? ' for a moment' : ''}.`,
            onConfirm: () => run(action),
        });
    };
    return { busy, power };
};

/**
 * Top of every page of an app: back to all servers, its name and state, what it is and where, and Open/Stop/Restart
 */
export default function AppHeader() {
    const [path] = useLocation();
    const id = /^\/app\/([^/]+)/.exec(path)?.[1] ?? '';
    const swr = useApp(id);
    const d = swr.data;
    const { busy, power } = useAppPower(d, () => swr.mutate());
    //its database (WordPress's MariaDB…), for the Database button: only for those who may change the app
    const db = useApi<{ database: { kind: string, db: string } | null }>(d && can(d, 'app.settings') && d.app.state === 'running' ? `/gmadmin/apps/${id}/database` : null, { refreshInterval: 60_000 });
    if (!d) return null;
    const running = ['running', 'starting'].includes(d.app.state);
    const url = d.net.way !== 'home' ? d.net.address.url : d.net.address.home || d.net.address.url;
    const shown = url?.replace(/^https?:\/\//, '');
    const summary = { ...d, appState: d.app.state } as any;
    return (
        <div className="flex flex-col gap-3">
            <a href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
                <ChevronLeftIcon className="size-[15px]" />All servers
            </a>
            <div className="flex items-center gap-3 flex-wrap">
                <div className="flex-1 min-w-[240px]">
                    <div className="flex gap-2.5 items-center flex-wrap">
                        <h1 className="m-0 text-[26px] font-bold leading-tight [overflow-wrap:anywhere]">{d.gm.name}</h1>
                        <StatusPill server={summary} />
                        <Tag>App</Tag>
                        {d.gm.plan && (d.gm.plan.locked || d.gm.plan.free) && <Tag>{d.gm.plan.name}</Tag>}
                    </div>
                    <div className="text-sm text-muted-foreground mt-1 [overflow-wrap:anywhere]">
                        {appKind(d)}
                        {shown ? <> · {url.includes('://') ? <a href={url} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline">{shown}</a> : shown}</> : null}
                        {' · '}{d.gm.node.name}
                    </div>
                </div>
                <div className="flex gap-2 flex-wrap">
                    {can(d, 'app.open') && !d.app.noGui && (
                        <Button disabled={!running} onClick={() => openApp(d.gm.id)}><ExternalLinkIcon className="size-[15px] mr-2" />Open</Button>
                    )}
                    {running && db.data?.database && (
                        <Button variant="outline" title={`${db.data.database.kind}${db.data.database.db ? ` · ${db.data.database.db}` : ''}, in Adminer`} onClick={() => window.open(`/gmadmin/apps/${d.gm.id}/database/`, '_blank', 'noopener')}>
                            <DatabaseIcon className="size-[15px] mr-2" />Database
                        </Button>
                    )}
                    {can(d, 'app.power') && (running ? <>
                        <Button variant="outline" disabled={busy} onClick={() => power('stop')}><SquareIcon className="size-[15px] mr-2" />Stop</Button>
                        <Button variant="outline" disabled={busy} onClick={() => power('restart')}><RotateCwIcon className="size-[15px] mr-2" />Restart</Button>
                    </> : (
                        <Button variant={d.app.noGui ? 'default' : 'outline'} disabled={busy || ['installing', 'removing', 'updating'].includes(d.app.state)} onClick={() => power('start')}>
                            <PlayIcon className="size-[15px] mr-2" />Start
                        </Button>
                    ))}
                </div>
            </div>
            {d.app.problem && <div className="rounded-lg border border-amber-800 bg-amber-950/50 p-3 text-sm">{d.app.problem}</div>}
        </div>
    );
}
