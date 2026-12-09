import { Loader2Icon } from 'lucide-react';
import PlayersPage from '@/pages/Players/PlayersPage';
import HistoryPage from '@/pages/History/HistoryPage';
import Iframe from '@/pages/Iframe';
import { SourceListPage, SourcePlayersPage, useSources } from './SourcePages';

const Wait = () => <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;

/** Players: gmAdmin's own player pages for the games it runs with its addon, else the game's source */
export function PlayersRoute() {
    const swr = useSources();
    if (!swr.data) return <Wait />;
    return swr.data.builtin ? <PlayersPage /> : <SourcePlayersPage sources={swr.data} />;
}

export function AllowlistRoute() {
    const swr = useSources();
    if (!swr.data) return <Wait />;
    return swr.data.builtin ? <Iframe legacyUrl="allowlist" /> : <SourceListPage kind="allowlist" sources={swr.data} />;
}

export function BansRoute() {
    const swr = useSources();
    if (!swr.data) return <Wait />;
    if (!swr.data.builtin) return <SourceListPage kind="bans" sources={swr.data} />;
    //gmAdmin's own bans are in the history
    const url = new URL(window.location.href);
    if (url.searchParams.get('filterbyType') !== 'ban') {
        url.searchParams.set('filterbyType', 'ban');
        window.history.replaceState({}, '', url);
    }
    return <HistoryPage />;
}
