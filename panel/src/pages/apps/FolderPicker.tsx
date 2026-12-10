import { useEffect, useState } from 'react';
import { ChevronLeftIcon, FolderIcon, HardDriveIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useOpenPromptDialog } from '@/hooks/dialogs';
import { act, useApi } from '@/pages/hosting/api';

export type Picked = { root: string, path: string };
type Root = { id: string, label: string, connected: boolean };

/** "Media / Films" for a picked folder */
export const pickedText = (p: Picked | null | undefined, roots: Root[] | undefined) => {
    if (!p || !p.root) return 'Not picked';
    const root = roots?.find((r) => r.id === p.root)?.label.replace(/ \((NAS|network folder)\)$/, '') ?? p.root;
    const parts = p.path.split('/').filter(Boolean);
    return [root, ...parts].join(' / ');
};

export const useFolderRoots = (node?: number | null) => useApi<Root[]>(`/gmadmin/folders/roots${node ? `?node=${node}` : ''}`, { revalidateOnFocus: false });

/**
 * Picking a folder on this machine or a network folder: one folder level at a time, with "New folder" and "Use <folder>"
 */
export default function FolderPicker({ node, start, onPick, onCancel }: {
    node?: number | null, start?: Picked | null, onPick: (p: Picked) => void, onCancel?: () => void,
}) {
    const roots = useFolderRoots(node);
    const [at, setAt] = useState<Picked | null>(start?.root ? start : null);
    useEffect(() => { if (start?.root) setAt(start); }, [start?.root, start?.path]);
    const q = (p: Picked) => new URLSearchParams({ root: p.root, path: p.path, ...(node ? { node: String(node) } : {}) }).toString();
    const list = useApi<{ name: string, items: number }[]>(at ? `/gmadmin/folders?${q(at)}` : null);
    const openPrompt = useOpenPromptDialog();
    const parts = at?.path.split('/').filter(Boolean) ?? [];
    const here = parts.length ? parts[parts.length - 1] : roots.data?.find((r) => r.id === at?.root)?.label.replace(/ \((NAS|network folder)\)$/, '');
    const up = () => {
        if (!at) return;
        if (!parts.length) return setAt(null);
        setAt({ root: at.root, path: parts.slice(0, -1).join('/') });
    };
    const newFolder = () => openPrompt({
        title: 'New folder',
        placeholder: 'Folder name',
        required: true,
        submitLabel: 'Create',
        onSubmit: async (name) => {
            if (!at) return;
            const ok = await act('POST', `/gmadmin/folders${node ? `?node=${node}` : ''}`, { root: at.root, path: at.path, name: name.trim() });
            if (ok) {
                await list.mutate();
                setAt({ root: at.root, path: [...parts, name.trim()].join('/') });
            }
        },
    });

    return (
        <div className="rounded-xl border bg-zinc-900 p-3 flex flex-col gap-1.5 min-w-0">
            <div className="text-xs text-muted-foreground flex items-center gap-1.5 min-w-0">
                {at && <button type="button" aria-label="Up one folder" onClick={up} className="rounded p-0.5 hover:bg-secondary"><ChevronLeftIcon className="size-4" /></button>}
                <span className="truncate">Pick a folder{at ? ` · ${pickedText(at, roots.data)}` : ''}</span>
            </div>
            <div className="flex flex-col max-h-72 overflow-y-auto">
                {!at && (roots.data ?? []).map((r) => (
                    <button key={r.id} type="button" disabled={!r.connected} onClick={() => setAt({ root: r.id, path: '' })}
                        className="text-sm flex gap-2 items-center px-1 py-1.5 rounded hover:bg-secondary/60 text-left disabled:opacity-50">
                        <HardDriveIcon className="size-[15px] shrink-0" />{r.label}{!r.connected && ' · not connected'}
                    </button>
                ))}
                {!at && !roots.data && <Loader2Icon className="size-4 animate-spin m-2" />}
                {at && !list.data && !list.error && <Loader2Icon className="size-4 animate-spin m-2" />}
                {at && list.error && <span className="text-sm text-red-300 p-1">{(list.error as Error).message}</span>}
                {at && list.data?.map((f) => (
                    <button key={f.name} type="button" onClick={() => setAt({ root: at.root, path: [...parts, f.name].join('/') })}
                        className="text-sm flex gap-2 items-center px-1 py-1.5 rounded hover:bg-secondary/60 text-left min-w-0">
                        <FolderIcon className="size-[15px] shrink-0" /><span className="truncate">{f.name}</span>
                    </button>
                ))}
                {at && list.data && !list.data.length && <span className="text-xs text-muted-foreground p-1">No folders in here.</span>}
            </div>
            <div className="flex gap-2 flex-wrap">
                <Button size="sm" variant="outline" disabled={!at} onClick={newFolder}>New folder</Button>
                <Button size="sm" disabled={!at} onClick={() => at && onPick(at)}>Use {here ?? 'this folder'}</Button>
                {onCancel && <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}
            </div>
        </div>
    );
}
