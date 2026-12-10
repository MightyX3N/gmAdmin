import { Loader2Icon } from 'lucide-react';
import PlayersPage from '@/pages/Players/PlayersPage';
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
    return <SourceListPage kind="allowlist" sources={swr.data} />;
}

export function BansRoute() {
    const swr = useSources();
    if (!swr.data) return <Wait />;
    return <SourceListPage kind="bans" sources={swr.data} />;
}

export function AdminsRoute() {
    const swr = useSources();
    if (!swr.data) return <Wait />;
    return <SourceListPage kind="admins" sources={swr.data} />;
}
