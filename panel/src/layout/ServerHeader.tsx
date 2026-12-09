import { ChevronLeftIcon, PlayIcon, RotateCwIcon, SquareIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { useAtomValue } from 'jotai';
import { Button } from '@/components/ui/button';
import { StatusPill, Tag } from '@/components/gm/bits';
import { fxRunnerStateAtom } from '@/hooks/status';
import { useAdminPerms } from '@/hooks/auth';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { ApiTimeout, useBackendApi } from '@/hooks/fetch';
import { getCurrentServerId } from '@/lib/currentServer';
import { useServersList } from '@/pages/gmadmin/ServersPage';

/**
 * Top of every page of a server: back to all servers, its name and state, where it is, and start/stop/restart
 */
export default function ServerHeader() {
    const swr = useServersList(5000);
    const server = swr.data?.servers.find((s) => s.id === getCurrentServerId());
    const runner = useAtomValue(fxRunnerStateAtom);
    const { hasPerm } = useAdminPerms();
    const openConfirmDialog = useOpenConfirmDialog();
    const controlApi = useBackendApi({ method: 'POST', path: '/fxserver/controls' });
    if (!server) return null;

    const control = (action: 'start' | 'stop' | 'restart') => {
        const call = () => controlApi({
            data: { action },
            toastLoadingMessage: { start: 'Starting server...', stop: 'Stopping server...', restart: 'Restarting server...' }[action],
            timeout: ApiTimeout.LONG,
        }).then(() => swr.mutate());
        if (action === 'start') return call();
        openConfirmDialog({
            title: action === 'stop' ? 'Stop the server' : 'Restart the server',
            message: `Are you sure you want to ${action} ${server.name}?`,
            onConfirm: call,
        });
    };
    const canControl = hasPerm('control.server');
    const running = !runner.isIdle;
    const where = [server.game, server.address, server.node].filter(Boolean).join(' · ');

    return (
        <div className="flex flex-col gap-3">
            <a href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
                <ChevronLeftIcon className="size-[15px]" />All servers
            </a>
            <div className="flex items-center gap-3 flex-wrap">
                <div className="flex-1 min-w-[240px]">
                    <div className="flex gap-2.5 items-center flex-wrap">
                        <h1 className="m-0 text-[26px] font-bold leading-tight">{server.name}</h1>
                        <StatusPill server={server} />
                        {server.plan && (server.plan.locked || server.plan.free) && <Tag>{server.plan.name}</Tag>}
                        {server.plan?.unpaid && <Tag tone="amber">Not paid</Tag>}
                    </div>
                    {where ? <div className="text-sm text-muted-foreground mt-1 [overflow-wrap:anywhere]">{where}</div> : null}
                </div>
                {canControl && server.configured && (
                    <div className="flex gap-2 flex-wrap">
                        {running ? <>
                            <Button variant="outline" onClick={() => control('stop')}><SquareIcon className="size-[15px] mr-2" />Stop</Button>
                            <Button variant="outline" disabled={!runner.isChildAlive} onClick={() => control('restart')}><RotateCwIcon className="size-[15px] mr-2" />Restart</Button>
                        </> : (
                            <Button disabled={!!server.install} onClick={() => control('start')}><PlayIcon className="size-[15px] mr-2" />Start</Button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
