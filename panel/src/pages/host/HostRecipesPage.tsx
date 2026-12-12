import { useRef, useState } from 'react';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading, StackTable } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { act, useApi } from '@/pages/hosting/api';
import { useOpenConfirmDialog, useOpenPromptDialog } from '@/hooks/dialogs';

type Slot = { key: string, kind: 'ro' | 'rw' | 'temp', to: string, ask: string };
type RecipeRow = {
    id: string, name: string, description: string, game: string | null, on: boolean, origin: 'gmadmin' | 'changed' | 'yours' | 'link', url: string | null, yaml: string | null, error: string | null,
    slots: Slot[], planOnly: string[] | null, plans: number[] | null, settings: { plans?: number[] | null, folders?: Record<string, 'ask' | 'own' | number> },
};
type SharedLite = { id: number, name: string, mode: 'ro' | 'rw' };
const KIND_TEXT = { ro: 'Read-only', rw: 'Read and write', temp: 'Temporary' };

const TEMPLATE = `$engine: 4
name: My server
description: What this recipe sets up.
# the game, as its file in the game library
game: games-steamcmd/gmod/egg-garrys-mod.yaml
variables:
  GAMEMODE: sandbox
tasks:
  # - action: download_github
  #   src: owner/name
  #   dest: garrysmod/addons/name
`;

/**
 * Host area > Recipes: games set up a certain way, offered when someone adds a server of that game
 */
export default function HostRecipesPage() {
    const swr = useApi<RecipeRow[]>('/hosting/recipes');
    const openPrompt = useOpenPromptDialog();
    const openConfirm = useOpenConfirmDialog();
    const fileRef = useRef<HTMLInputElement>(null);
    const [editor, setEditor] = useState<{ id: string | null, yaml: string, row?: RecipeRow, plans: number[] | null, folders: Record<string, 'ask' | 'own' | number> } | null>(null);
    const plansSwr = useApi<{ products: { id: number, name: string }[] }>('/hosting/shop');
    const sharedSwr = useApi<SharedLite[]>('/hosting/shared-folders');
    const openEditor = (r: RecipeRow) => setEditor({
        id: r.id, yaml: r.yaml!, row: r, plans: r.plans,
        folders: Object.fromEntries(r.slots.filter((x) => x.kind !== 'temp').map((x) => [x.key, r.settings.folders?.[x.key] ?? 'ask'])),
    });

    const saveEditor = async () => {
        if (!editor) return;
        let ok = true;
        if (!editor.id) ok = !!await act('POST', '/hosting/recipes', { yaml: editor.yaml }, 'Recipe added.');
        else {
            if (editor.yaml !== editor.row?.yaml) ok = !!await act('PUT', `/hosting/recipes/${editor.id}`, { yaml: editor.yaml });
            if (ok) ok = !!await act('PUT', `/hosting/recipes/${editor.id}/settings`, { plans: editor.plans, folders: editor.folders }, 'Recipe saved.');
        }
        if (ok) { setEditor(null); swr.mutate(); }
    };
    const togglePlan = (id: number | 'all', on: boolean) => setEditor((d) => d && {
        ...d, plans: id === 'all' ? (on ? null : []) : on ? [...(d.plans ?? []), id] : (d.plans ?? []).filter((x) => x !== id),
    });
    const fromLink = () => openPrompt({
        title: 'Add a recipe from a link', message: 'A link to the recipe\'s YAML file (https://).', placeholder: 'https://...', submitLabel: 'Add',
        onSubmit: async (url) => { if (await act('POST', '/hosting/recipes', { url }, 'Recipe added.')) swr.mutate(); },
    });
    const upload = async (f: File | undefined) => {
        if (!f) return;
        if (await act('POST', '/hosting/recipes', { yaml: await f.text() }, 'Recipe added.')) swr.mutate();
        if (fileRef.current) fileRef.current.value = '';
    };
    const toggle = async (r: RecipeRow) => { if (await act('POST', `/hosting/recipes/${r.id}/toggle`, { on: !r.on }, r.on ? `${r.name} is off.` : `${r.name} is on.`)) swr.mutate(); };
    const remove = (r: RecipeRow) => openConfirm(r.origin === 'changed' ? {
        title: `Undo your changes to ${r.name}?`, message: 'It goes back to gmAdmin\'s version.', actionLabel: 'Undo changes',
        onConfirm: async () => { if (await act('DELETE', `/hosting/recipes/${r.id}`, undefined, 'Back to gmAdmin\'s version.')) swr.mutate(); },
    } : {
        title: `Delete ${r.name}?`, message: 'Servers made with it keep running.', actionLabel: 'Delete',
        onConfirm: async () => { if (await act('DELETE', `/hosting/recipes/${r.id}`, undefined, 'Deleted.')) swr.mutate(); },
    });

    return <>
        <PageHeading
            title="Recipes"
            sub="A game set up a certain way. Shown when someone adds a server of that game."
            actions={<>
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => setEditor({ id: null, yaml: TEMPLATE, plans: null, folders: {} })}><PlusIcon className="size-4 mr-2" />Write a recipe</Button>
                <Button variant="outline" onClick={fromLink}>Add from a link</Button>
                <Button variant="outline" onClick={() => fileRef.current?.click()}>Upload a file</Button>
                <input ref={fileRef} type="file" accept=".yaml,.yml,.txt" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
            </>}
        />
        {!swr.data ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div> : (
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))]">
                {swr.data.map((r) => (
                    <article key={r.id} className="rounded-xl border bg-card p-4 flex flex-col gap-2 min-w-0" data-recipe={r.id}>
                        <div className="flex gap-2 items-start">
                            <div className="flex-1 min-w-0"><b>{r.name}</b><div className="text-xs text-muted-foreground">{r.game ?? 'Unknown game'}{r.origin === 'changed' ? ' · changed by you' : ''}</div></div>
                            <span className={`text-xs font-semibold px-2.5 py-[3px] rounded-full ${r.on ? 'bg-green-950 text-green-300' : 'bg-secondary text-muted-foreground'}`}>{r.on ? 'On' : 'Off'}</span>
                        </div>
                        <div className="text-sm text-muted-foreground">{r.error ? <span className="text-destructive-inline">{r.error}</span> : r.description}</div>
                        <div className="flex gap-2 flex-wrap mt-auto pt-1">
                            {r.yaml !== null && <Button size="sm" variant="outline" onClick={() => openEditor(r)}>Edit</Button>}
                            <Button size="sm" variant="outline" onClick={() => toggle(r)}>{r.on ? 'Turn off' : 'Turn on'}</Button>
                            {r.origin === 'changed' && <Button size="sm" variant="outline" onClick={() => remove(r)}>Undo my changes</Button>}
                            {(r.origin === 'yours' || r.origin === 'link') && <Button size="sm" variant="outline" className="text-destructive-inline" onClick={() => remove(r)}>Delete</Button>}
                        </div>
                    </article>
                ))}
            </div>
        )}
        <Dialog open={!!editor} onOpenChange={(o) => !o && setEditor(null)}>
            <DialogContent className="max-w-3xl max-h-[90dvh] overflow-y-auto" data-testid="recipe-editor">
                <DialogHeader>
                    <DialogTitle>{editor?.id ? 'Edit recipe' : 'Write a recipe'}</DialogTitle>
                    <DialogDescription>{editor?.row ? `${editor.row.name} · ${editor.row.game ?? ''}` : 'YAML: the game, its settings, and the steps after its install. The recipe docs list every step.'}</DialogDescription>
                </DialogHeader>
                {editor?.row && <>
                    <div className="rounded-xl border p-4 grid gap-2" data-testid="recipe-plans">
                        <b className="text-sm">Which plans can use it</b>
                        <div className="flex gap-4 flex-wrap">
                            <CheckRow checked={editor.plans === null} onChange={(v) => togglePlan('all', v)} title="Everyone" />
                            {(plansSwr.data?.products ?? []).map((p) => (
                                <CheckRow key={p.id} checked={!!editor.plans?.includes(p.id)} onChange={(v) => togglePlan(p.id, v)} title={p.name} />
                            ))}
                        </div>
                        <p className="text-xs text-muted-foreground m-0">{editor.row.planOnly ? `From the recipe (plan-only: ${editor.row.planOnly.join(', ')}, the names of plans), changed here.` : 'Changed here.'} You, the host, can always use it.</p>
                    </div>
                    {editor.row.slots.length > 0 && (
                        <div className="rounded-xl border p-4 grid gap-2" data-testid="recipe-folders">
                            <b className="text-sm">Folders</b>
                            <StackTable>
                                <thead><tr className="text-left text-muted-foreground">{['Folder', 'Access', editor.row.game?.startsWith('App') ? 'In the app' : 'In the server', 'Filled with'].map((h, i) => <th key={i} className="font-medium p-2 border-b">{h}</th>)}</tr></thead>
                                <tbody>
                                    {editor.row.slots.map((x) => (
                                        <tr key={x.key} data-slot={x.key} className="border-b last:border-b-0">
                                            <td className="p-2"><b>{x.ask}</b></td>
                                            <td className="p-2">{KIND_TEXT[x.kind]}</td>
                                            <td className="p-2"><code className="text-xs">{x.to}</code></td>
                                            <td className="p-2">{x.kind === 'temp' ? 'Emptied every time it starts' : (
                                                <select aria-label={x.ask} className="h-9 rounded-md border bg-background px-2 text-sm max-w-full" value={String(editor.folders[x.key] ?? 'ask')}
                                                    onChange={(e) => setEditor((d) => d && { ...d, folders: { ...d.folders, [x.key]: e.target.value === 'ask' || e.target.value === 'own' ? e.target.value as 'ask' | 'own' : Number(e.target.value) } })}>
                                                    {(sharedSwr.data ?? []).map((f) => <option key={f.id} value={f.id}>{f.name} (shared{f.mode === 'ro' && x.kind !== 'ro' ? ', read-only' : ''})</option>)}
                                                    <option value="ask">Ask when it's added</option>
                                                    <option value="own">A new folder in its own storage</option>
                                                </select>
                                            )}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </StackTable>
                            <p className="text-xs text-muted-foreground m-0">"Ask when it's added": the person adding it picks one of the shared folders that fit, or a new folder.</p>
                        </div>
                    )}
                    <b className="text-sm">The recipe</b>
                </>}
                <Textarea aria-label="Recipe" className="font-mono text-[13px] min-h-[360px]" value={editor?.yaml ?? ''} onChange={(e) => setEditor((d) => d && { ...d, yaml: e.target.value })} spellCheck={false} />
                {/host-only:\s*true/.test(editor?.yaml ?? '') && (
                    <div className="rounded-xl border bg-card p-3 flex flex-col gap-1.5">
                        <b className="text-sm"><code>host-only</code></b>
                        <p className="text-sm m-0">A setting or setup step marked <code>host-only: true</code> is shown and run only when the recipe is added as a host server. When an account adds it, it isn't shown, and gmAdmin refuses it if it is sent anyway (the API too).</p>
                    </div>
                )}
                <div className="flex gap-2 justify-end">
                    <Button variant="outline" onClick={() => setEditor(null)}>Cancel</Button>
                    <Button onClick={saveEditor}>Save</Button>
                </div>
            </DialogContent>
        </Dialog>
    </>;
}
