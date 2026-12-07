import { useState } from "react";
import { KeyRoundIcon, Loader2Icon, PlugIcon, PlusIcon, SendIcon, Trash2Icon } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, useApi } from "../../api";
import { PageTitle } from "../../components/Layout";
import { ConfirmButton, Field } from "../../components/bits";
import { copyText } from "../ServersPage";

export function NewKeyDialog({ keyValue, onClose, title = 'Your new API key' }: { keyValue: string | null, onClose: () => void, title?: string }) {
    return (
        <Dialog open={!!keyValue} onOpenChange={(o) => !o && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>Copy it now: it is only shown this once. Send it as <span className="font-mono">Authorization: Bearer &lt;key&gt;</span>.</DialogDescription>
                </DialogHeader>
                <button className="rounded-md border bg-secondary/40 p-3 font-mono text-xs break-all text-left hover:border-accent" onClick={() => copyText(keyValue!)}>{keyValue}</button>
                <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

type Webhook = { id: number, url: string, description: string, events: string[], enabled: boolean, lastStatus: string | null };

function WebhookDialog({ open, events, onClose, onSaved }: { open: boolean, events: string[], onClose: () => void, onSaved: (secret: string) => void }) {
    const [url, setUrl] = useState('');
    const [description, setDescription] = useState('');
    const [all, setAll] = useState(true);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const r = await act<{ secret: string }>('POST', '/api/admin/webhooks', { url, description, events: all ? ['*'] : [...picked] }, 'Webhook added');
        setBusy(false);
        if (r) { setUrl(''); setDescription(''); onSaved(r.secret); }
    };
    return (
        <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
                <form onSubmit={save} className="grid gap-4">
                    <DialogHeader><DialogTitle>Add a webhook</DialogTitle></DialogHeader>
                    <Field label="URL"><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://shop.example.com/hooks/gmadmin" required /></Field>
                    <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
                    <label className="flex items-center justify-between text-sm"><span className="font-medium">All events</span><Switch checked={all} onCheckedChange={setAll} /></label>
                    {!all && (
                        <div className="grid sm:grid-cols-2 gap-2">
                            {events.map((ev) => (
                                <label key={ev} className="flex items-center gap-2 text-sm font-mono">
                                    <Checkbox checked={picked.has(ev)} onCheckedChange={() => setPicked((p) => { const n = new Set(p); n.has(ev) ? n.delete(ev) : n.add(ev); return n; })} />
                                    {ev}
                                </label>
                            ))}
                        </div>
                    )}
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                        <Button type="submit" disabled={busy || (!all && !picked.size)}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Add webhook</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export default function IntegrationsPage() {
    const keysSwr = useApi<any[]>('/api/admin/api-keys');
    const hooksSwr = useApi<{ events: string[], webhooks: Webhook[] }>('/api/admin/webhooks');
    const [newKey, setNewKey] = useState<string | null>(null);
    const [newSecret, setNewSecret] = useState<string | null>(null);
    const [desc, setDesc] = useState('');
    const [hookOpen, setHookOpen] = useState(false);

    return (
        <div className="grid gap-5 max-w-5xl">
            <PageTitle title="API & Webhooks" icon={<PlugIcon />} />
            <Card className="p-5 grid gap-4">
                <div>
                    <h2 className="font-semibold">Application API keys</h2>
                    <p className="text-sm text-muted-foreground">
                        For your shop or billing system: create accounts, set their resource pools, and create, suspend or delete servers with the
                        <span className="font-mono"> /api/application</span> API. These keys can do everything a host admin can, so keep them secret.
                    </p>
                </div>
                <form className="flex flex-wrap gap-2" onSubmit={async (e) => {
                    e.preventDefault();
                    const r = await act<{ key: string }>('POST', '/api/admin/api-keys', { description: desc });
                    if (r) { setNewKey(r.key); setDesc(''); keysSwr.mutate(); }
                }}>
                    <Input className="grow basis-60" placeholder="What is it for? (like: WHMCS)" value={desc} onChange={(e) => setDesc(e.target.value)} />
                    <Button type="submit"><KeyRoundIcon className="size-4 mr-1" /> Create key</Button>
                </form>
                <div>
                    {(keysSwr.data ?? []).map((k) => (
                        <div key={k.id} className="flex items-center gap-3 border-t py-2 text-sm">
                            <span className="font-mono">gmh_{k.identifier}_…</span>
                            <span className="grow text-muted-foreground truncate">{k.description} · by {k.username}</span>
                            <span className="text-xs text-muted-foreground hidden sm:block">{k.lastUsedAt ? `Used ${new Date(k.lastUsedAt).toLocaleString()}` : 'Never used'}</span>
                            <ConfirmButton
                                label="Delete key" size="icon" variant="ghost-destructive" ariaLabel="Delete key"
                                icon={<Trash2Icon className="size-4" />}
                                title="Delete this API key?"
                                message="Anything using it (like your shop) stops working until it gets a new key."
                                onConfirm={async () => { if (await act('DELETE', `/api/admin/api-keys/${k.id}`, undefined, 'Key deleted')) keysSwr.mutate(); }}
                            />
                        </div>
                    ))}
                </div>
            </Card>
            <Card className="p-5 grid gap-4">
                <div className="flex flex-wrap items-start gap-3">
                    <div className="grow basis-72">
                        <h2 className="font-semibold">Webhooks</h2>
                        <p className="text-sm text-muted-foreground">
                            The hub POSTs JSON to these URLs when something happens (a server is created, installed, started, stopped, deleted...).
                            Each request is signed: <span className="font-mono">X-GmAdmin-Signature: sha256=HMAC(secret, body)</span>.
                        </p>
                    </div>
                    <Button onClick={() => setHookOpen(true)}><PlusIcon className="size-4 mr-1" /> Add webhook</Button>
                </div>
                {(hooksSwr.data?.webhooks ?? []).map((w) => (
                    <div key={w.id} className="flex flex-wrap items-center gap-3 border-t pt-3 text-sm">
                        <div className="grow basis-72 min-w-0">
                            <div className="font-mono truncate">{w.url}</div>
                            <div className="text-xs text-muted-foreground truncate">
                                {w.description ? `${w.description} · ` : ''}{w.events.includes('*') ? 'All events' : w.events.join(', ')}
                                {w.lastStatus ? ` · Last: ${w.lastStatus}` : ''}
                            </div>
                        </div>
                        <Switch checked={w.enabled} aria-label="Enabled" onCheckedChange={async (v) => {
                            if (await act('PATCH', `/api/admin/webhooks/${w.id}`, { enabled: v })) hooksSwr.mutate();
                        }} />
                        <Button size="sm" variant="outline" onClick={async () => {
                            const r = await act<{ status: string }>('POST', `/api/admin/webhooks/${w.id}/test`);
                            if (r) { toast(`Test sent: ${r.status}`); hooksSwr.mutate(); }
                        }}><SendIcon className="size-4 mr-1" /> Test</Button>
                        <ConfirmButton
                            label="Delete webhook" size="icon" variant="ghost-destructive" ariaLabel="Delete webhook"
                            icon={<Trash2Icon className="size-4" />}
                            title="Delete this webhook?"
                            message={<>The hub stops sending events to <span className="font-mono break-all">{w.url}</span>.</>}
                            onConfirm={async () => { if (await act('DELETE', `/api/admin/webhooks/${w.id}`, undefined, 'Webhook deleted')) hooksSwr.mutate(); }}
                        />
                    </div>
                ))}
            </Card>
            <NewKeyDialog keyValue={newKey} onClose={() => setNewKey(null)} />
            <NewKeyDialog keyValue={newSecret} onClose={() => setNewSecret(null)} title="The webhook's signing secret" />
            <WebhookDialog
                open={hookOpen}
                events={hooksSwr.data?.events ?? []}
                onClose={() => setHookOpen(false)}
                onSaved={(secret) => { setHookOpen(false); setNewSecret(secret); hooksSwr.mutate(); }}
            />
        </div>
    );
}
