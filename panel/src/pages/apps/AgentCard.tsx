import { useEffect } from 'react';
import { CpuIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { act, useApi } from '@/pages/hosting/api';

type AgentInfo = {
    installed: boolean, anyNode: boolean, canInstall: boolean, isHost: boolean,
    install: { state: 'running' | 'done' | 'failed', step?: string, error?: string, note?: string } | null,
};
export const useAgentInfo = (poll = false) => useApi<AgentInfo>('/gmadmin/agent', { refreshInterval: poll ? 1500 : 0 });

//how far the install is, by its step (the helper reports these)
const STEP_PCT: Record<string, number> = { 'Starting': 10, 'Copying the agent': 30, 'Installing what network folders need': 60, 'Starting the agent': 85 };

/**
 * gmAdmin's agent isn't on this machine (gmAdmin was installed with docker-compose.yml, not install.sh):
 * what it's for, and Install the agent (the host) or "Ask the host" (others)
 */
export function AgentCard({ onInstalled, compact }: { onInstalled?: () => void, compact?: boolean }) {
    const first = useAgentInfo();
    const running = first.data?.install?.state === 'running';
    const swr = useAgentInfo(running);
    const d = swr.data ?? first.data;
    useEffect(() => {
        if (d?.installed && d.install?.state === 'done') onInstalled?.();
    }, [d?.installed, d?.install?.state]);
    if (!d) return null;
    const install = async () => {
        if (await act('POST', '/gmadmin/agent/install', {})) { first.mutate(); swr.mutate(); }
    };
    const busy = d.install?.state === 'running';
    const pct = busy ? (STEP_PCT[d.install?.step ?? ''] ?? 50) : 0;
    const body = (
        <>
            {!compact && <p className="m-0 text-sm text-zinc-300">The agent runs on this machine next to Docker. It runs apps, connects network folders before apps start, makes backups, and shares things online with playit.gg.</p>}
            {busy ? (
                <div className="flex flex-col gap-2">
                    <div className="h-1.5 rounded-full bg-zinc-700 overflow-hidden"><div className="h-full bg-blue-600 transition-[width] duration-700" style={{ width: `${pct}%` }} /></div>
                    <div className="text-sm text-muted-foreground inline-flex items-center gap-2"><Loader2Icon className="size-4 animate-spin" />Installing the agent: {(d.install?.step ?? 'starting').toLowerCase()}…</div>
                </div>
            ) : !d.isHost ? (
                <p className="m-0 text-sm">Ask the host to install gmAdmin's agent.</p>
            ) : d.canInstall ? (
                <div className="flex gap-2 flex-wrap items-center">
                    <Button onClick={install}>Install the agent</Button>
                    <span className="text-xs text-muted-foreground">Takes about a minute. gmAdmin installs it through Docker, the same as the install command does.</span>
                </div>
            ) : (
                <p className="m-0 text-sm">Run the install command on the machine: it adds the agent. <code className="text-xs">curl -fsSL https://mightyx3n.github.io/gmAdmin/install.sh | sudo bash</code></p>
            )}
            {d.install?.state === 'failed' && <p className="m-0 text-sm text-red-300">It didn't install: {d.install.error}</p>}
            {d.install?.state === 'done' && d.install.note && <p className="m-0 text-xs text-amber-300">{d.install.note}</p>}
        </>
    );
    if (compact) return <div className="flex flex-col gap-3">{body}</div>;
    return (
        <section className="rounded-xl border border-blue-700 bg-card p-4 flex flex-col gap-3">
            <div className="flex gap-2.5 items-center"><CpuIcon className="size-5 text-blue-300" /><h2 className="m-0 text-base font-semibold flex-1">Apps need gmAdmin's agent</h2></div>
            {body}
        </section>
    );
}

/**
 * Where a page couldn't load because there's no agent: the card instead of the error (other errors stay as they are)
 */
export function AgentOrError({ error, onInstalled }: { error: unknown, onInstalled?: () => void }) {
    const swr = useAgentInfo();
    if (!swr.data) return <div className="flex justify-center py-6"><Loader2Icon className="size-5 animate-spin text-muted-foreground" /></div>;
    if (!swr.data.installed && !swr.data.anyNode) return <AgentCard onInstalled={onInstalled} />;
    return <div className="rounded-xl border bg-card p-6 text-sm">{(error as Error)?.message}</div>;
}
