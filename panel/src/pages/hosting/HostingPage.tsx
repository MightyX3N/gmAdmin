import { useEffect, useState } from "react";
import { CopyIcon, KeyRoundIcon, Loader2Icon, PlusIcon, SaveIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { act, useApi } from "./api";
import { ConfirmButton, Field, PageTitle, SizeInput, copyText } from "./bits";

type Settings = {
    hostingEnabled: boolean;
    publicUrl: string;
    publicAddress?: string;
    allowSignup: boolean;
    defaultLimits: { memory?: number | null, disk?: number | null, cpu?: number | null, ports?: number | null };
};
type ApiKey = { id: number, identifier: string, description: string, username: string, lastUsedAt: number | null, createdAt: number };

export function NewKeyDialog({ keyText, onClose }: { keyText: string | null, onClose: () => void }) {
    return (
        <Dialog open={!!keyText} onOpenChange={(o) => !o && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>API key made</DialogTitle>
                    <DialogDescription>Copy it now: it is only shown once. Send it as <span className="font-mono">Authorization: Bearer …</span></DialogDescription>
                </DialogHeader>
                <div className="flex gap-2">
                    <Input readOnly value={keyText ?? ''} className="font-mono text-xs" data-testid="new-api-key" />
                    <Button variant="outline" onClick={() => copyText(keyText ?? '')} aria-label="Copy"><CopyIcon className="h-4 w-4" /></Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Hosting: letting other people have accounts here with their own servers, and the API
 */
export default function HostingPage({ embedded }: { embedded?: boolean }) {
    const swr = useApi<Settings>('/hosting/settings');
    const keysSwr = useApi<ApiKey[]>('/hosting/api-keys');
    const [s, setS] = useState<Settings | null>(null);
    const [saving, setSaving] = useState(false);
    const [keyDesc, setKeyDesc] = useState('');
    const [newKey, setNewKey] = useState<string | null>(null);
    useEffect(() => { if (swr.data && !s) setS({ ...swr.data, publicUrl: swr.data.publicAddress ?? '' }); }, [swr.data]);

    if (!s) return <div className="p-8 flex justify-center"><Loader2Icon className="animate-spin" /></div>;
    const lim = s.defaultLimits ?? {};
    const setLim = (k: keyof Settings['defaultLimits'], v: number | null) => setS({ ...s, defaultLimits: { ...lim, [k]: v } });

    const save = async (next = s) => {
        setSaving(true);
        const out = await act('PATCH', '/hosting/settings', next, 'Saved.');
        setSaving(false);
        if (out) swr.mutate();
    };

    return (
        <div className="w-full min-w-0 flex flex-col gap-4 mb-10" data-testid="hosting-page">
            {!embedded && <PageTitle title="Hosting" />}

            <Card className="p-5 flex items-start gap-4">
                <Switch
                    checked={s.hostingEnabled}
                    onCheckedChange={(v) => { const n = { ...s, hostingEnabled: v }; setS(n); save(n); }}
                    data-testid="hosting-switch"
                    aria-label="Hosting"
                />
                <div className="grid gap-1">
                    <div className="font-medium">Let other people make their own servers here</div>
                    <p className="text-sm text-muted-foreground">
                        Accounts get a pool of RAM, storage, CPU and ports and make servers on your nodes within it. They only see their own
                        servers (and the ones shared with them). This also turns on the API.
                    </p>
                </div>
            </Card>

            {s.hostingEnabled && (<>
                <Card className="p-5 grid gap-5">
                    <label className="flex items-start gap-3">
                        <Switch checked={s.allowSignup} onCheckedChange={(v) => setS({ ...s, allowSignup: v })} data-testid="signup-switch" aria-label="Sign up" />
                        <span className="grid gap-0.5">
                            <span className="font-medium">Anyone can sign up</span>
                            <span className="text-sm text-muted-foreground">The login page gets "Create an account". Off: you add accounts under Accounts above (or a shop does, through the API).</span>
                        </span>
                    </label>
                    <div className="grid gap-2">
                        <div className="font-medium">Pool for new accounts</div>
                        <p className="text-sm text-muted-foreground -mt-1">Empty means no limit. Change it per account under Accounts above.</p>
                        <div className="grid gap-4 sm:grid-cols-4">
                            <Field label="RAM"><SizeInput value={lim.memory ?? null} onChange={(v) => setLim('memory', v)} allowEmpty placeholder="No limit" /></Field>
                            <Field label="Storage"><SizeInput value={lim.disk ?? null} onChange={(v) => setLim('disk', v)} allowEmpty placeholder="No limit" /></Field>
                            <Field label="CPU (%)">
                                <Input inputMode="numeric" placeholder="No limit" value={lim.cpu ?? ''}
                                    onChange={(e) => setLim('cpu', e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')))} />
                            </Field>
                            <Field label="Ports">
                                <Input inputMode="numeric" placeholder="No limit" value={lim.ports ?? ''}
                                    onChange={(e) => setLim('ports', e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')))} />
                            </Field>
                        </div>
                    </div>
                    <Field label="gmAdmin's address" hint="Only the address: an IP or a name. Empty: this machine's address on your network. Write https:// in front when gmAdmin is behind HTTPS.">
                        <Input value={s.publicUrl} onChange={(e) => setS({ ...s, publicUrl: e.target.value })} />
                    </Field>
                    <div className="flex justify-end">
                        <Button onClick={() => save()} disabled={saving} data-testid="hosting-save">
                            {saving ? <Loader2Icon className="mr-2 h-4 w-4 animate-spin" /> : <SaveIcon className="mr-2 h-4 w-4" />}Save
                        </Button>
                    </div>
                </Card>

                <Card className="p-5 grid gap-4">
                    <div>
                        <div className="font-medium flex items-center gap-2"><KeyRoundIcon className="h-4 w-4" />Application API keys</div>
                        <p className="text-sm text-muted-foreground">
                            For a shop or script that makes accounts and servers: <span className="font-mono">/api/application</span>.
                            Accounts make their own keys for their servers on their Account page (<span className="font-mono">/api/client</span>).
                        </p>
                    </div>
                    <div className="flex gap-2">
                        <Input placeholder="What it's for" value={keyDesc} onChange={(e) => setKeyDesc(e.target.value)} />
                        <Button variant="outline" onClick={async () => {
                            const out = await act<{ key: string }>('POST', '/hosting/api-keys', { description: keyDesc });
                            if (out?.key) { setNewKey(out.key); setKeyDesc(''); keysSwr.mutate(); }
                        }}><PlusIcon className="mr-2 h-4 w-4" />Make key</Button>
                    </div>
                    {(keysSwr.data ?? []).map((k) => (
                        <div key={k.id} className="flex items-center gap-3 text-sm border-t pt-3">
                            <div className="grow">
                                <span className="font-mono">gmh_{k.identifier}_…</span> {k.description && <>· {k.description}</>}
                                <div className="text-xs text-muted-foreground">
                                    by {k.username} · {k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleString()}` : 'never used'}
                                </div>
                            </div>
                            <ConfirmButton label="Delete" size="sm" icon={<Trash2Icon className="mr-2 h-4 w-4" />} title="Delete this key?"
                                message="Anything using it stops working." onConfirm={async () => {
                                    if (await act('DELETE', `/hosting/api-keys/${k.id}`)) keysSwr.mutate();
                                }} />
                        </div>
                    ))}
                </Card>
            </>)}
            <NewKeyDialog keyText={newKey} onClose={() => setNewKey(null)} />
        </div>
    );
}
