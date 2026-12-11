import { Button } from '@/components/ui/button';
import { Tag } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act } from '@/pages/hosting/api';

export type MoveInfo = {
    here: { id: number, name: string } | null,
    node: string | null,
    to: { id: number, name: string }[],
    state: { to: number | null, toName: string, className: string, started: number, done: number, total: number, error?: string } | null,
};

const bytes = (n: number) => n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${Math.round(n / (1 << 20))} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`;

/**
 * Where a server or app runs (its node class), and moving it to the nodes of another class its owner has:
 * it stops, its files move, and it starts there
 */
export function MoveCard({ move, kind, path, onChanged }: { move: MoveInfo, kind: 'server' | 'app', path: string, onChanged: () => void }) {
    const openConfirm = useOpenConfirmDialog();
    const s = move.state;
    const moving = !!s?.to;
    const go = (c: { id: number, name: string }) => openConfirm({
        title: `Move to ${c.name} nodes?`,
        message: kind === 'server'
            ? 'It stops, its files move to a node of that class, and it starts there. Its address port can change.'
            : 'It stops, its files move to a machine of that class, and it starts there. Its address can change.',
        actionLabel: `Move to ${c.name} nodes`,
        onConfirm: async () => { if (await act('POST', path, { classId: c.id }, 'Moving. It starts again there.')) onChanged(); },
    } as any);
    const dismiss = async () => { if (await act('POST', path, { dismiss: true })) onChanged(); };
    const pct = s && s.total ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
    return <>
        <div className="rounded-xl border bg-card p-4 flex flex-col gap-2.5" data-testid="move-card">
            <div className="flex gap-2 items-center flex-wrap"><b>Nodes</b>{move.here && <Tag>{move.here.name}</Tag>}</div>
            <p className="text-sm m-0">
                It is on <b>{move.node ?? 'its node'}</b>{move.here ? ` (${move.here.name})` : ''}.
                {move.to.length > 0 && !moving && <> You have <b>{move.to.map((c) => `${c.name} nodes`).join(', ')}</b>: move it to one when you are ready.</>}
            </p>
            {move.to.length > 0 && !moving && (
                <div className="flex gap-2 flex-wrap">
                    {move.to.map((c) => <Button key={c.id} className="bg-blue-600 hover:bg-blue-500 text-white" onClick={() => go(c)}>Move to {c.name} nodes</Button>)}
                </div>
            )}
            {move.to.length > 0 && <p className="text-xs text-muted-foreground m-0">{kind === 'server'
                ? 'It stops, its files move to a node of that class (Wings moves them from node to node), and it starts there. Players use the same name; its address port can change.'
                : 'It stops, its files move to a machine of that class, and it starts there.'}</p>}
        </div>
        {moving && s && (
            <div className="rounded-xl border bg-card p-4 flex flex-col gap-2" role="status" data-testid="move-progress">
                <b className="text-sm">Moving to {s.toName} …</b>
                <div className="h-2 rounded-full bg-secondary overflow-hidden">
                    <div className={`h-full rounded-full bg-info ${s.total ? '' : 'w-1/3 animate-pulse'}`} style={s.total ? { width: `${pct}%` } : undefined} />
                </div>
                <span className="text-xs text-muted-foreground">{s.total ? `Files: ${bytes(s.done)} of ${bytes(s.total)}` : s.done ? `Files: ${bytes(s.done)} so far` : 'Its files are being moved.'}</span>
            </div>
        )}
        {!moving && s?.error && (
            <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-4 flex gap-3 items-center flex-wrap text-sm" role="alert">
                <span className="flex-1 min-w-[220px]">Moving to {s.className} nodes didn't work: {s.error} It stays where it is.</span>
                <Button variant="outline" size="sm" onClick={dismiss}>OK</Button>
            </div>
        )}
    </>;
}
