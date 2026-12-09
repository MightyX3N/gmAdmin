import { useEventListener } from 'usehooks-ts';
import MainRouter from "./MainRouter";
import { useExpireAuthData } from '../hooks/auth';
import { TopBar } from './TopBar';
import ServerHeader from './ServerHeader';
import { AppNav, HostNav, ServerNav } from './SideNav';
import AppHeader from '@/pages/apps/AppHeader';
import { areaOf } from './navItems';
import { useLocation } from 'wouter';
import MainSheets from './MainSheets';
import WarningBar from './WarningBar';
import ConfirmDialog from '@/components/ConfirmDialog';
import PromptDialog from '@/components/PromptDialog';
import TxToaster from '@/components/TxToaster';
import AccountDialog from './AccountDialog';
import AssistantPanel from '@/pages/assistant/AssistantPanel';
import { useOpenAccountModal } from '@/hooks/dialogs';
import PlayerModal from './PlayerModal/PlayerModal';
import { playerModalUrlParam, useOpenPlayerModal } from '@/hooks/playerModal';
import { navigate as setLocation } from 'wouter/use-browser-location';
import MainSocket from './MainSocket';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useToggleTheme } from '@/hooks/theme';
import { hotkeyEventListener } from '@/lib/hotkeyEventListener';
import BreakpointDebugger from './BreakpointDebugger';
import ActionModal from './ActionModal/ActionModal';
import { useEffect } from 'react';
import { useServersList } from '@/pages/gmadmin/ServersPage';
import { getCurrentServerId, switchServer } from '@/lib/currentServer';
import { actionModalUrlParam, useOpenActionModal } from '@/hooks/actionModal';


export default function MainShell() {
    //admins with access to some servers only can have none (a new hosting account): no server parts then
    const serversSwr = useServersList(10_000);
    const currentId = getCurrentServerId();
    const hasServer = !serversSwr.data || serversSwr.data.servers.some((s) => s.id === currentId);
    const expireSession = useExpireAuthData();
    const openAccountModal = useOpenAccountModal();
    const openPlayerModal = useOpenPlayerModal();
    const openActionModal = useOpenActionModal();
    const toggleTheme = useToggleTheme();
    const [path] = useLocation();
    const area = areaOf(path);

    //the server this tab remembers is gone (removed, or no longer this account's): open the first one there is
    useEffect(() => {
        const list = serversSwr.data?.servers;
        if (!list?.length || hasServer) return;
        const first = list[0].id;
        if (first === currentId) return;
        //without ?server= (it would pick the missing one again)
        const params = new URLSearchParams(window.location.search);
        params.delete('server');
        const rest = params.toString();
        switchServer(first, window.location.pathname + (rest ? `?${rest}` : ''));
    }, [serversSwr.data, hasServer]);

    //Listener for messages from child iframes (legacy routes) or other sources
    useEventListener('message', (e: TxMessageEvent) => {
        if (e.data.type === 'logoutNotice') {
            expireSession('child iframe', 'got logoutNotice');
        } else if (e.data.type === 'openAccountModal') {
            openAccountModal();
        } else if (e.data.type === 'openPlayerModal') {
            openPlayerModal(e.data.ref);
        } else if (e.data.type === 'navigateToPage') {
            setLocation(e.data.href);
        } else if (e.data.type === 'globalHotkey' && e.data.action === 'toggleLightMode') {
            toggleTheme();
        }
    });

    //auto open the player or action modals
    useEffect(() => {
        const pageUrl = new URL(window.location.toString());
        const playerModalRef = pageUrl.searchParams.get(playerModalUrlParam);
        const actionModalRef = pageUrl.searchParams.get(actionModalUrlParam);
        if (!playerModalRef && !actionModalRef) return;

        if (playerModalRef) {
            if (playerModalRef.includes('#')) {
                const [mutex, rawNetid] = playerModalRef.split('#');
                const netid = parseInt(rawNetid);
                if (mutex.length && rawNetid.length && !isNaN(netid)) {
                    return openPlayerModal({ mutex, netid });
                }
            } else if (playerModalRef.length) {
                return openPlayerModal({ license: playerModalRef });
            }
        } else if (actionModalRef && actionModalRef.length) {
            return openActionModal(actionModalRef);
        }

        //Remove the query params
        pageUrl.searchParams.delete(playerModalUrlParam);
        pageUrl.searchParams.delete(actionModalUrlParam);
        window.history.replaceState({}, '', pageUrl);
    }, []);

    //Listens to hotkeys (doesn't work if the focus is on an iframe)
    useEventListener('keydown', hotkeyEventListener);

    return <>
        <TooltipProvider delayDuration={300} disableHoverableContent={true}>
            <TopBar />
            <div className="w-full max-w-[1920px] mx-auto flex flex-row items-start">
                {area === 'server' && hasServer && <ServerNav />}
                {area === 'host' && <HostNav />}
                {area === 'app' && <AppNav />}
                <main className="flex flex-col flex-1 min-w-0 min-h-contentvh px-4 min-[861px]:px-6 pt-[var(--page-pt)] pb-6 gap-5">
                    {area === 'server' && hasServer && <ServerHeader />}
                    {area === 'app' && <AppHeader />}
                    <MainRouter />
                </main>
            </div>

            <MainSheets />
            <WarningBar />
            <ConfirmDialog />
            <PromptDialog />
            <AssistantPanel />
            <TxToaster />
            <AccountDialog />
            <PlayerModal />
            <ActionModal />
            {serversSwr.data && hasServer && <MainSocket />}
            {/* <BreakpointDebugger /> */}

            {/* 1080p monitor screen height indicator */}
            {/* <div className="fixed inset-0 select-none pointer-events-none z-50">
                <div className="mx-auto h-[932px] w-[1920px] border-b-[1px] border-red-500/50" />
            </div> */}
        </TooltipProvider>
    </>;
}
