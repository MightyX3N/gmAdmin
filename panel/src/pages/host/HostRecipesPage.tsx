import { useRef, useState } from 'react';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { useOpenConfirmDialog, useOpenPromptDialog } from '@/hooks/dialogs';

type RecipeRow = { id: string, name: string, description: string, game: string | null, on: boolean, origin: 'gmadmin' | 'changed' | 'yours' | 'link', url: string | null, yaml: string | null, error: string | null };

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
    const [editor, setEditor] = useState<{ id: string | null, yaml: string } | null>(null);

    const saveEditor = async () => {
        if (!editor) return;
        const ok = editor.id
            ? await act('PUT', `/hosting/recipes/${editor.id}`, { yaml: editor.yaml }, 'Recipe saved.')
            : await act('POST', '/hosting/recipes', { yaml: editor.yaml }, 'Recipe added.');
        if (ok) { setEditor(null); swr.mutate(); }
    };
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
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={() => setEditor({ id: null, yaml: TEMPLATE })}><PlusIcon className="size-4 mr-2" />Write a recipe</Button>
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
                            {r.yaml !== null && <Button size="sm" variant="outline" onClick={() => setEditor({ id: r.id, yaml: r.yaml! })}>Edit</Button>}
                            <Button size="sm" variant="outline" onClick={() => toggle(r)}>{r.on ? 'Turn off' : 'Turn on'}</Button>
                            {r.origin === 'changed' && <Button size="sm" variant="outline" onClick={() => remove(r)}>Undo my changes</Button>}
                            {(r.origin === 'yours' || r.origin === 'link') && <Button size="sm" variant="outline" className="text-destructive-inline" onClick={() => remove(r)}>Delete</Button>}
                        </div>
                    </article>
                ))}
            </div>
        )}
        <Dialog open={!!editor} onOpenChange={(o) => !o && setEditor(null)}>
            <DialogContent className="max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{editor?.id ? 'Edit recipe' : 'Write a recipe'}</DialogTitle>
                    <DialogDescription>YAML: the game, its settings, and the steps after its install. The recipe docs list every step.</DialogDescription>
                </DialogHeader>
                <Textarea aria-label="Recipe" className="font-mono text-[13px] min-h-[360px]" value={editor?.yaml ?? ''} onChange={(e) => setEditor((d) => d && { ...d, yaml: e.target.value })} spellCheck={false} />
                <div className="flex gap-2 justify-end">
                    <Button variant="outline" onClick={() => setEditor(null)}>Cancel</Button>
                    <Button onClick={saveEditor}>Save</Button>
                </div>
            </DialogContent>
        </Dialog>
    </>;
}
