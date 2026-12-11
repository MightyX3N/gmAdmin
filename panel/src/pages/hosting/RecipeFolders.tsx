import { useEffect, useState } from 'react';
import { Section, Tag } from '@/components/gm/bits';
import { useApi } from '@/pages/hosting/api';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from '@/pages/apps/FolderPicker';

export type Slot = { key: string, kind: 'ro' | 'rw' | 'temp', to: string, ask: string };
export type SlotPick = { shared: number } | { own: true } | { root: string, path: string };
type SharedLite = { id: number, name: string, mode: 'ro' | 'rw', nodeId: number };

const KIND = { ro: ['Read-only', 'blue'], rw: ['Read and write', 'amber'], temp: ['Temporary', 'plain'] } as const;

/** What each folder starts as: the host's pick, else (a read-only folder) a shared folder named like it, else its own */
export const defaultPicks = (slots: Slot[], fixed: Record<string, 'ask' | 'own' | number>, shared: SharedLite[]) => Object.fromEntries(slots
    .filter((s) => s.kind !== 'temp')
    .map((s) => {
        const f = fixed[s.key];
        if (typeof f === 'number') return [s.key, { shared: f }];
        //a folder it writes to starts as a folder of its own; a read-only one as a shared folder named like it ("Films")
        const same = (n: string) => n.trim().toLowerCase();
        const fit = s.kind === 'ro' ? shared.find((x) => [same(s.ask), same(s.key)].includes(same(x.name))) : undefined;
        return [s.key, f === 'own' || !fit ? { own: true } : { shared: fit.id }];
    })) as Record<string, SlotPick>;

/**
 * The folders a recipe gives an app or a game server: for each, one of the host's shared folders, a new folder of
 * its own, or (the host, for an app) a folder picked on the machine. Temporary folders are only shown.
 */
export function RecipeFolders({ slots, fixed, forApp, isHost, who, value, onChange }: {
    slots: Slot[], fixed: Record<string, 'ask' | 'own' | number>, forApp: boolean, isHost: boolean, who: string,
    value: Record<string, SlotPick>, onChange: (v: Record<string, SlotPick>) => void,
}) {
    const sharedSwr = useApi<SharedLite[]>('/gmadmin/shared-folders');
    const shared = sharedSwr.data ?? [];
    const [picking, setPicking] = useState<string | null>(null);
    const roots = useFolderRoots();
    //the starting picks, once the shared folders are known
    useEffect(() => {
        if (!sharedSwr.data) return;
        const start = defaultPicks(slots, fixed, sharedSwr.data);
        onChange({ ...start, ...Object.fromEntries(Object.entries(value).filter(([k]) => k in start)) });
    }, [sharedSwr.data, slots.map((s) => s.key).join()]);

    const valueOf = (p: SlotPick | undefined) => !p ? '' : 'shared' in p ? String(p.shared) : 'own' in p ? 'own' : 'pick';
    const hintOf = (s: Slot, p: SlotPick | undefined) => {
        if (s.kind === 'temp') return 'Not backed up, not kept.';
        if (!p) return '';
        if ('shared' in p) return s.kind === 'ro' || shared.find((x) => x.id === p.shared)?.mode === 'ro'
            ? `${who} can read it; it can't change or delete it.` : `${who} can change and delete what's in it.`;
        if ('own' in p) return !forApp ? 'A folder in the server\'s own folder: the server can change it.'
            : s.kind === 'ro' ? `You fill it on the app's Files page (folders/${s.key}); ${who} can only read it.` : `Its own: ${who} and you (on its Files page) can add and change files.`;
        return s.kind === 'ro' ? `${who} can read it; it can't change or delete it.` : `${who} can change and delete what's in it.`;
    };
    return (
        <Section title="Folders">
            <p className="text-sm text-muted-foreground m-0">This recipe gives {who} these folders. A shared folder of the host keeps its own access: a read-only one stays read-only.</p>
            {slots.map((s) => {
                const p = value[s.key];
                const lockedTo = typeof fixed[s.key] === 'number' && !isHost ? shared.find((x) => x.id === fixed[s.key]) : undefined;
                const fits = shared;
                const ownOk = forApp || s.to.startsWith('/home/container/');
                return (
                    <div key={s.key} className="rounded-xl border bg-card p-4 flex flex-col gap-2" data-slot={s.key}>
                        <div className="flex gap-2 items-center flex-wrap">
                            <b>{s.ask}</b><Tag tone={KIND[s.kind][1]}>{KIND[s.kind][0]}</Tag>
                            <span className="text-xs text-muted-foreground">in {who}: <code>{s.to}</code></span>
                        </div>
                        <label className="text-sm font-medium" htmlFor={`slot-${s.key}`}>Use</label>
                        {s.kind === 'temp' ? (
                            <select id={`slot-${s.key}`} className="h-10 rounded-md border bg-background px-3 text-sm" disabled value="t"><option value="t">Emptied every time it starts</option></select>
                        ) : (
                            <select id={`slot-${s.key}`} className="h-10 rounded-md border bg-background px-3 text-sm" disabled={!!lockedTo} value={valueOf(p)}
                                onChange={(e) => {
                                    const v = e.target.value;
                                    if (v === 'pick') { setPicking(s.key); return; }
                                    onChange({ ...value, [s.key]: v === 'own' ? { own: true } : { shared: Number(v) } });
                                }}>
                                {fits.map((x) => <option key={x.id} value={x.id}>{x.name} (shared by the host{x.mode === 'ro' && s.kind !== 'ro' ? ', read-only' : ''})</option>)}
                                {ownOk && <option value="own">{forApp ? 'A new folder in its own storage' : 'A folder of its own'}</option>}
                                {isHost && forApp && <option value="pick">{p && 'root' in p ? pickedText(p, roots.data) : 'Pick a folder…'}</option>}
                            </select>
                        )}
                        <span className="text-xs text-muted-foreground">{hintOf(s, p)}</span>
                        {picking === s.key && (
                            <FolderPicker start={p && 'root' in p ? p : null}
                                onPick={(x: Picked) => { onChange({ ...value, [s.key]: { root: x.root, path: x.path } }); setPicking(null); }} onCancel={() => setPicking(null)} />
                        )}
                    </div>
                );
            })}
        </Section>
    );
}
