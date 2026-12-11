import { AlertTriangleIcon, Loader2Icon, PlayIcon, PlusIcon, ServerIcon, SquareIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { switchServer } from '@/lib/currentServer';
import { useState } from 'react';
import { api } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { inLists, useServersList, type AppSummary, type ServerSummary } from '@/pages/gmadmin/ServersPage';
import { PageHeading, StatusPill } from '@/components/gm/bits';

/** Opens a server's panel (its dashboard, or the page given) */
export const openServer = (id: string, page = '/server') => switchServer(id, page);

function ServerCard({ server, onChange }: { server: ServerSummary | AppSummary, onChange: () => void }) {
    const [busy, setBusy] = useState(false);
    const app = 'appId' in server ? server : null;
    const open = () => app ? navigate(`/app/${app.appId}`) : openServer(server.id);
    const power = async (action: 'start' | 'stop') => {
        setBusy(true);
        try {
            //the request goes to this server, whichever server the tab looks at (an app: its own address)
            const resp = app
                ? await api<{ msg?: string }>('POST', `/gmadmin/apps/${app.appId}/${action}`, {})
                : await api<{ msg?: string }>('POST', '/fxserver/controls', { action }, { server: server.id });
            txToast.success(resp?.msg ?? (app ? (action === 'start' ? 'Started.' : 'Stopped.') : 'Done.'));
            onChange();
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const players = server.running ? `${server.players}${server.maxPlayers ? ` / ${server.maxPlayers}` : ''}` : '—';
    return (
        <article className="rounded-xl border bg-card p-4 flex flex-col gap-3 min-w-0" data-server={server.name}>
            <div className="flex gap-2.5 items-start">
                <div className="flex-1 min-w-0">
                    <h3 className="m-0 text-[17px] font-semibold truncate">{server.name}</h3>
                    <div className="text-sm text-muted-foreground truncate">{server.game ?? 'Not set up'}{server.node ? ` · ${server.node}` : ''}</div>
                    {server.hostServer && <span className="inline-flex mt-1 text-xs font-semibold px-2.5 py-[3px] rounded-full bg-amber-950 text-amber-300">Host server</span>}
                </div>
                <StatusPill server={server} />
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
                {app
                    ? <div className="min-w-0"><div className="text-xs text-muted-foreground">App</div><span className="[overflow-wrap:anywhere]">{app.kindName}</span></div>
                    : <div><div className="text-xs text-muted-foreground">Players</div>{players}</div>}
                <div className="min-w-0"><div className="text-xs text-muted-foreground">Address</div>
                    <span className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{server.address ?? '—'}</span>
                </div>
            </div>
            <div className="flex gap-2 flex-wrap">
                <Button onClick={open}>Open</Button>
                {server.canControl === false ? null : server.running
                    ? <Button variant="outline" disabled={busy} onClick={() => power('stop')}><SquareIcon className="size-4 mr-2" />Stop</Button>
                    : <Button variant="outline" disabled={busy || !!server.install || (!!app && ['installing', 'removing', 'updating'].includes(app.appState))} onClick={() => power('start')}><PlayIcon className="size-4 mr-2" />Start</Button>}
            </div>
        </article>
    );
}

/** Something on one of the servers that waits for a person */
function Attention({ server }: { server: ServerSummary }) {
    const [title, text, page] = server.hold?.reason === 'eula'
        ? [`${server.name} is waiting for you.`, 'The game needs its EULA accepted before it can start.', '/server/console']
        : server.hold?.reason === 'crashloop'
            ? [`${server.name} stopped starting.`, 'It stopped 3 times in a row before it finished starting.', '/server/console']
            : [`${server.name}: the install failed.`, 'Its console shows why.', '/server/console'];
    return (
        <div className="rounded-xl border border-amber-800 bg-amber-950/50 p-4 flex gap-3 items-center flex-wrap">
            <AlertTriangleIcon className="size-5 text-amber-300 shrink-0" />
            <div className="flex-1 min-w-[220px]"><b>{title}</b> <span className="text-sm">{text}</span></div>
            <Button variant="outline" onClick={() => openServer(server.id, page)}>{server.hold?.reason === 'eula' ? 'Review and accept' : 'Open'}</Button>
        </div>
    );
}

/**
 * Home: the servers of this account. Everyone lands here.
 */
export default function HomePage() {
    const swr = useServersList(5000);
    const servers = inLists(swr.data?.servers ?? []);
    const apps = inLists(swr.data?.apps ?? []);
    const waiting = servers.filter((s) => s.hold || s.install === 'install_failed');
    return <>
        <PageHeading
            title="Home"
            sub="Your servers. Click one to manage it."
            actions={swr.data?.canCreate ? <Button onClick={() => navigate('/servers/new')}><PlusIcon className="size-4 mr-2" />Add server</Button> : null}
        />
        {waiting.map((s) => <Attention key={s.id} server={s} />)}
        {!swr.data ? (
            <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>
        ) : servers.length || apps.length ? (
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))]">
                {servers.map((s) => <ServerCard key={s.id} server={s} onChange={() => swr.mutate()} />)}
                {apps.map((a) => <ServerCard key={a.id} server={a} onChange={() => swr.mutate()} />)}
            </div>
        ) : (
            <div className="rounded-xl border bg-card p-10 flex flex-col items-center gap-3 text-center">
                <ServerIcon className="size-10 text-muted-foreground" />
                <b>No servers yet</b>
                <span className="text-sm text-muted-foreground">{swr.data.canCreate ? 'Add one to get started.' : 'Servers shared with you show up here.'}</span>
                {swr.data.canCreate && <Button onClick={() => navigate('/servers/new')}><PlusIcon className="size-4 mr-2" />Add server</Button>}
            </div>
        )}
    </>;
}
