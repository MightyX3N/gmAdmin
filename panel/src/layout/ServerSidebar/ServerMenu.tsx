import { MenuNavLink } from '@/components/MainPageLink';
import TxAnchor from '@/components/TxAnchor';
import { useAdminPerms } from '@/hooks/auth';
import { serverNameAtom, txConfigStateAtom } from '@/hooks/status';
import { cn } from '@/lib/utils';
import { TxConfigState } from '@shared/enums';
import { GlobalStatusType } from '@shared/socketioTypes';
import { useAtomValue } from 'jotai';
import { BoxIcon, HardDriveIcon, ChevronRightSquareIcon, DnaIcon, DownloadCloudIcon, EyeIcon, FileEditIcon, HourglassIcon, LayoutDashboardIcon, PuzzleIcon } from 'lucide-react';
import { useGmGet } from '@/pages/gmadmin/api';
import type { PluginsResp } from '@/pages/gmadmin/PluginsPage';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';


//Separate component to prevent re-render of the entire menu
function ServerName() {
    return useAtomValue(serverNameAtom);
}

type PendingServerConfigureProps = {
    txConfigState?: Exclude<TxConfigState, TxConfigState.Ready>;
}

function PendingServerConfigure({ txConfigState }: PendingServerConfigureProps) {
    const [currLocation] = useLocation();
    const [linkHref, setLinkHref] = useState('');
    const linkText = useRef('');

    //This effect is done to prevent the link from popping up in the delay between ui change 
    // and the pendingStep state atom being updated from the socket.io event
    useEffect(() => {
        let newHref = '';
        if (txConfigState === TxConfigState.Setup && !currLocation.startsWith('/server/setup')) {
            newHref = '/server/setup';
            linkText.current = 'Go to the setup page!';
        } else if (txConfigState === TxConfigState.Deployer && !currLocation.startsWith('/server/deployer')) {
            newHref = '/server/deployer';
            linkText.current = 'Go to the deployer page!';
        } else {
            newHref = '';
        }

        if (!newHref) {
            setLinkHref('');
            return;
        } else {
            const timeout = setTimeout(() => {
                setLinkHref(newHref);
            }, 500);
            return () => clearTimeout(timeout);
        }
    }, [currLocation, txConfigState]);

    return (
        <div className='absolute inset-0 flex flex-col items-center justify-center gap-4'>
            <HourglassIcon className='h-12 w-12 opacity-75 animate-pulse' />
            <p className='text-center text-lg tracking-wider font-light opacity-75'>
                You need to configure your server to be able to start it.
            </p>
            {linkHref ? (
                <TxAnchor href={linkHref} className='animate-toastbar-enter'>
                    {linkText.current}
                </TxAnchor>
            ) : (
                <TxAnchor href='#' className='animate-toastbar-leave pointer-events-none'>
                    {linkText.current || <>&nbsp;</>}
                </TxAnchor>
            )}
        </div>
    )
}

//Pages added by plugins
function PluginPageLinks() {
    const { hasPerm } = useAdminPerms();
    const pluginsSwr = useGmGet<PluginsResp>('/gmadmin/plugins');
    useEffect(() => {
        const refresh = () => pluginsSwr.mutate();
        window.addEventListener('gmadmin:pluginsChanged', refresh);
        return () => window.removeEventListener('gmadmin:pluginsChanged', refresh);
    }, []);
    const pages = (pluginsSwr.data?.installed ?? [])
        .filter((p) => p.loaded)
        .flatMap((p) => p.pages.map((page) => ({ plugin: p, page })));
    if (!pages.length) return null;
    return <>
        {pages.map(({ plugin, page }) => (
            <MenuNavLink
                key={`${plugin.id}/${page.id}`}
                href={`/plugin/${plugin.id}/${page.id}`}
                disabled={!!page.permission && !hasPerm(page.permission)}
            >
                <PuzzleIcon className="mr-2 h-4 w-4" />{page.title}
            </MenuNavLink>
        ))}
    </>;
}

type GameCapsResp = {
    current: string;
    adapters: { id: string, capabilities: Record<string, boolean> }[];
};

export default function ServerMenu() {
    const txConfigState = useAtomValue(txConfigStateAtom);
    const { hasPerm } = useAdminPerms();
    //Pages the current game doesn't support are hidden (games added by plugins may lack some)
    const gameSwr = useGmGet<GameCapsResp>('/gmadmin/game', 60_000);
    const caps = gameSwr.data?.adapters.find((a) => a.id === gameSwr.data?.current)?.capabilities;
    const supports = (cap: string) => caps?.[cap] !== false;

    const isConfigPending = txConfigState !== TxConfigState.Ready;
    return <div className='relative'>
        {isConfigPending && <PendingServerConfigure txConfigState={txConfigState} />}
        <div className={cn(isConfigPending && 'opacity-0 pointer-events-none')}>
            <h2 className="mb-1.5 text-lg font-semibold tracking-tight line-clamp-2 break-words">
                <ServerName />
            </h2>
            <div className="space-y-1 select-none">
                <MenuNavLink href="/">
                    <LayoutDashboardIcon className="mr-2 h-4 w-4" />Dashboard
                </MenuNavLink>
                <MenuNavLink href="/server/console" disabled={!hasPerm('console.view')}>
                    <ChevronRightSquareIcon className="mr-2 h-4 w-4" />Live Console
                </MenuNavLink>
                <MenuNavLink href="/server/files" disabled={!hasPerm('server.files.view') && !hasPerm('server.files.write')}>
                    <HardDriveIcon className="mr-2 h-4 w-4" />Files
                </MenuNavLink>
                {supports('addons') && (
                    <MenuNavLink href="/server/addons">
                        <BoxIcon className="mr-2 h-4 w-4" />Addons
                    </MenuNavLink>
                )}
                {supports('workshop') && (
                    <MenuNavLink href="/server/workshop">
                        <DownloadCloudIcon className="mr-2 h-4 w-4" />Workshop
                    </MenuNavLink>
                )}
                <MenuNavLink href="/server/server-log" disabled={!hasPerm('server.log.view')}>
                    <EyeIcon className="mr-2 h-4 w-4" />Server Log
                </MenuNavLink>
                {supports('cfgEditor') && (
                    <MenuNavLink href="/server/cfg-editor" disabled={!hasPerm('server.cfg.editor')}>
                        <FileEditIcon className="mr-2 h-4 w-4" />CFG Editor
                    </MenuNavLink>
                )}
                <PluginPageLinks />
                {window.txConsts.showAdvanced && (
                    <MenuNavLink href="/advanced" className='text-accent' disabled={!hasPerm('all_permisisons')}>
                        <DnaIcon className="mr-2 h-4 w-4" />Advanced
                    </MenuNavLink>
                )}
                {import.meta.env.DEV && (
                    <MenuNavLink href="/test" className='text-accent'>
                        <DnaIcon className="mr-2 h-4 w-4" />Test
                    </MenuNavLink>
                )}
            </div>
        </div>
    </div>
}
