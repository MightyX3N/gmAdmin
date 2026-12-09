import { useGlobalStatus } from '@/hooks/status';
import { useBackendApi, ApiTimeout } from '@/hooks/fetch';
import { useAdminPerms } from '@/hooks/auth';
import { Button } from '@/components/ui/button';
import { AlertTriangleIcon } from 'lucide-react';

/**
 * Above the console when gmAdmin isn't starting the server by itself:
 * the game waits for its EULA (accept it here), or it kept stopping before it finished starting.
 */
export default function ServerHoldCard() {
    const status = useGlobalStatus();
    const { hasPerm } = useAdminPerms();
    const controlApi = useBackendApi({ method: 'POST', path: '/fxserver/controls' });
    const hold = status?.server.hold;
    if (!hold) return null;
    const canControl = hasPerm('control.server');

    const act = (action: 'acceptEula' | 'start') => controlApi({
        data: { action },
        toastLoadingMessage: action === 'acceptEula' ? 'Accepting the EULA...' : 'Starting server...',
        timeout: ApiTimeout.LONG,
    });

    if (hold.reason === 'eula') {
        return (
            <div className="mb-3 rounded-xl border border-warning/60 bg-warning/10 p-4 flex flex-col gap-2">
                <div className="flex items-center gap-2 font-semibold text-base">
                    <AlertTriangleIcon className="size-5 text-warning shrink-0" />
                    The game needs its EULA accepted
                </div>
                <p className="text-sm">
                    The server stopped because the game's end user licence agreement isn't accepted yet.
                    gmAdmin stopped trying to start it until you decide.
                </p>
                <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noopener noreferrer" className="text-sm text-accent underline w-fit">
                    Read the Minecraft EULA
                </a>
                {canControl ? (
                    <div className="flex gap-2 flex-wrap">
                        <Button size="sm" onClick={() => act('acceptEula')}>Accept and start</Button>
                    </div>
                ) : (
                    <p className="text-sm text-muted-foreground">Someone who can start the server has to accept it.</p>
                )}
            </div>
        );
    }

    return (
        <div className="mb-3 rounded-xl border border-destructive/60 bg-destructive/10 p-4 flex flex-col gap-2">
            <div className="flex items-center gap-2 font-semibold text-base">
                <AlertTriangleIcon className="size-5 text-destructive shrink-0" />
                gmAdmin stopped starting the server
            </div>
            <p className="text-sm">{hold.message}</p>
            {canControl ? (
                <div className="flex gap-2 flex-wrap">
                    <Button size="sm" variant="outline" onClick={() => act('start')}>Start it again</Button>
                </div>
            ) : null}
        </div>
    );
}
