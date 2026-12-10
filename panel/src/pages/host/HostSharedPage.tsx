import { useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { Field, ConfirmButton } from '@/pages/hosting/bits';
import { RadioCard } from '@/pages/billing/bits';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from '@/pages/apps/FolderPicker';

type Shared = { id: number, name: string, nodeId: number, node: string, root: string, path: string, mode: 'ro' | 'rw', where: string, usedBy: { servers: number, apps: number } };
type NodeLite = { id: number, name: string, local: boolean };

const usedText = (u: Shared['usedBy']) => [u.apps && `${u.apps} app${u.apps === 1 ? '' : 's'}`, u.servers && `${u.servers} server${u.servers === 1 ? '' : 's'}`].filter(Boolean).join(', ') || 'Nothing yet';
const AccessTag = ({ mode }: { mode: 'ro' | 'rw' }) => mode === 'ro' ? <Tag tone="blue">Read-only</Tag> : <Tag tone="amber">Read and write</Tag>;

/**
 * Host area → Shared folders: folders on a machine (its own or one of its network folders) that recipes give to
 * apps and game servers, read-only or read and write
 */
export default function HostSharedPage() {
    const swr = useApi<Shared[]>('/hosting/shared-folders');
    const nodesSwr = useApi<NodeLite[]>('/hosting/nodes');
    const nodes = nodesSwr.data ?? [];
    const [name, setName] = useState('');
    const [nodeId, setNodeId] = useState<number | ''>('');
    const [folder, setFolder] = useState<Picked | null>(null);
    const [picking, setPicking] = useState(false);
    const [mode, setMode] = useState<'ro' | 'rw'>('ro');
    const [editing, setEditing] = useState<Shared | null>(null);
    const [busy, setBusy] = useState(false);
    const node = nodeId || nodes.find((n) => n.local)?.id || nodes[0]?.id || null;
    const roots = useFolderRoots(node);

    const reset = () => { setName(''); setFolder(null); setMode('ro'); setEditing(null); setPicking(false); };
    const save = async () => {
        setBusy(true);
        const ok = editing
            ? await act('PATCH', `/hosting/shared-folders/${editing.id}`, { name, mode }, `Saved ${name}.`)
            : await act('POST', '/hosting/shared-folders', { name, nodeId: node, root: folder?.root, path: folder?.path ?? '', mode }, `Added ${name}.`);
        setBusy(false);
        if (ok) { reset(); swr.mutate(); }
    };
    const edit = (f: Shared) => { setEditing(f); setName(f.name); setMode(f.mode); setNodeId(f.nodeId); setFolder({ root: f.root, path: f.path }); window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); };
    const remove = async (f: Shared) => { if (await act('DELETE', `/hosting/shared-folders/${f.id}`, undefined, `Removed ${f.name}.`)) swr.mutate(); };

    return <>
        <PageHeading title="Shared folders" sub="Your folders, given to apps and game servers through recipes: media for Jellyfin, a modpack for Minecraft servers." />
        <Section title="Folders">
            {!swr.data ? <div className="flex justify-center py-6"><Loader2Icon className="size-5 animate-spin text-muted-foreground" /></div>
                : swr.data.length ? (
                    <StackTable>
                        <thead><tr className="text-left text-muted-foreground">{['Name', 'Where', 'Access', 'Used by', ''].map((h, i) => <th key={i} className="font-medium p-2 border-b">{h}</th>)}</tr></thead>
                        <tbody>
                            {swr.data.map((f) => (
                                <tr key={f.id} data-shared={f.name} className="border-b last:border-b-0">
                                    <td className="p-2.5"><b>{f.name}</b></td>
                                    <td className="p-2.5 text-sm">{f.where}</td>
                                    <td className="p-2.5"><AccessTag mode={f.mode} /></td>
                                    <td className="p-2.5 text-sm">{usedText(f.usedBy)}</td>
                                    <td className="p-2.5">
                                        <div className="flex gap-1.5 justify-end flex-wrap">
                                            <Button size="sm" variant="outline" onClick={() => edit(f)}>Edit</Button>
                                            <ConfirmButton size="sm" label="Remove" title={`Remove ${f.name}?`}
                                                message="Only the sharing is removed: the folder and what is in it stay where they are." onConfirm={() => remove(f)} />
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </StackTable>
                ) : <p className="text-sm text-muted-foreground m-0">None yet.</p>}
            <p className="text-xs text-muted-foreground m-0">A recipe says which folders an app or server gets (readonly-folders, readwrite-folders, temp-folders). Each one is filled with a shared folder here, or a new folder in its own storage.</p>
        </Section>
        <Section title={editing ? `Edit ${editing.name}` : 'Add a shared folder'}>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <Field label="Name" hint="What accounts and recipes see.">
                    <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Films" data-testid="sf-name" />
                </Field>
                <Field label="Machine">
                    <select className="h-10 rounded-md border bg-background px-3 text-sm" value={node ?? ''} disabled={!!editing} data-testid="sf-node"
                        onChange={(e) => { setNodeId(Number(e.target.value)); setFolder(null); }}>
                        {nodes.map((n) => <option key={n.id} value={n.id}>{n.local ? 'This machine (the panel\'s)' : n.name}</option>)}
                    </select>
                </Field>
                <Field label="Folder" hint="One of the machine's own folders, or one of its network folders.">
                    <Button type="button" variant="outline" className="justify-start font-normal truncate" disabled={!!editing} onClick={() => setPicking(!picking)} data-testid="sf-folder">
                        {folder ? pickedText(folder, roots.data) : 'Pick a folder…'}
                    </Button>
                </Field>
            </div>
            {picking && !editing && <FolderPicker node={node} start={folder} onPick={(p) => { setFolder(p); setPicking(false); }} onCancel={() => setPicking(false)} />}
            <p className="text-xs text-muted-foreground m-0">Apps and servers that are given it are put on that machine. For another machine, add the network folder there too and share it from there.</p>
            <b className="text-sm">Access</b>
            <div className="grid gap-2">
                <RadioCard name="sf-mode" checked={mode === 'ro'} onChange={() => setMode('ro')} title="Read-only" hint="Apps and servers can read it; nobody but you can change, add or delete anything in it." />
                <RadioCard name="sf-mode" checked={mode === 'rw'} onChange={() => setMode('rw')} title="Read and write" hint="Apps and servers that are given it can change and delete what's in it." />
            </div>
            <div className="flex gap-2 flex-wrap">
                <Button onClick={save} disabled={busy || !name.trim() || (!editing && !folder)} data-testid="sf-save">{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}{editing ? 'Save' : 'Add'}</Button>
                {editing && <Button variant="outline" onClick={reset}>Cancel</Button>}
            </div>
        </Section>
    </>;
}
