import { useState } from "react";
import { KeyRoundIcon, Loader2Icon, Trash2Icon, UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { act, useApi } from "../api";
import { PageTitle } from "../components/Layout";
import { Field, PoolBars } from "../components/bits";
import { useAuth } from "../main";
import { NewKeyDialog } from "./admin/IntegrationsPage";

export default function AccountPage() {
    const { user, refresh } = useAuth();
    const keysSwr = useApi<any[]>('/api/client/account/api-keys');
    const [email, setEmail] = useState(user!.email);
    const [current, setCurrent] = useState('');
    const [password, setPassword] = useState('');
    const [password2, setPassword2] = useState('');
    const [busy, setBusy] = useState(false);
    const [newKey, setNewKey] = useState<string | null>(null);
    const [keyDesc, setKeyDesc] = useState('');

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (password && password !== password2) return;
        setBusy(true);
        const body: any = { currentPassword: current };
        if (email !== user!.email) body.email = email;
        if (password) body.password = password;
        const ok = await act('POST', '/api/client/account', body, 'Account saved');
        setBusy(false);
        if (ok) {
            setCurrent(''); setPassword(''); setPassword2('');
            await refresh();
        }
    };

    return (
        <div className="max-w-4xl grid gap-5">
            <PageTitle title="Account" icon={<UserIcon />} />
            <Card className="p-5 grid gap-3">
                <h2 className="font-semibold">Your resources</h2>
                <p className="text-sm text-muted-foreground -mt-1">What your host gave this account, shared by all your servers.</p>
                <PoolBars pool={user!.pool} />
            </Card>
            <form onSubmit={save}>
                <Card className="p-5 grid gap-4">
                    <h2 className="font-semibold">Login</h2>
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Username"><Input value={user!.username} disabled /></Field>
                        <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                        <Field label="New password" hint="Leave empty to keep the current one."><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
                        <Field label="Repeat the new password"><Input type="password" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} /></Field>
                        <Field label="Current password" hint="Needed to change the email or password."><Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
                    </div>
                    {password && password2 && password !== password2 && <div className="text-sm text-destructive-inline">The new passwords don't match.</div>}
                    <div className="flex justify-end">
                        <Button type="submit" disabled={busy || (!!password && password !== password2)}>
                            {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />} Save
                        </Button>
                    </div>
                </Card>
            </form>
            <Card className="p-5 grid gap-4">
                <div>
                    <h2 className="font-semibold">API keys</h2>
                    <p className="text-sm text-muted-foreground">For your own scripts and bots: they can do what you can do here, for your servers (the <span className="font-mono">/api/client</span> API).</p>
                </div>
                <form className="flex flex-wrap gap-2" onSubmit={async (e) => {
                    e.preventDefault();
                    const resp = await act<{ key: string }>('POST', '/api/client/account/api-keys', { description: keyDesc });
                    if (resp) { setNewKey(resp.key); setKeyDesc(''); keysSwr.mutate(); }
                }}>
                    <Input className="grow basis-60" placeholder="What is it for?" value={keyDesc} onChange={(e) => setKeyDesc(e.target.value)} />
                    <Button type="submit"><KeyRoundIcon className="size-4 mr-1" /> Create key</Button>
                </form>
                <div className="grid">
                    {(keysSwr.data ?? []).map((k) => (
                        <div key={k.id} className="flex items-center gap-3 border-t py-2 text-sm">
                            <span className="font-mono">gmh_{k.identifier}_…</span>
                            <span className="grow text-muted-foreground truncate">{k.description}</span>
                            <span className="text-xs text-muted-foreground hidden sm:block">{k.lastUsedAt ? `Used ${new Date(k.lastUsedAt).toLocaleDateString()}` : 'Never used'}</span>
                            <Button size="icon" variant="ghost-destructive" aria-label="Delete key" onClick={async () => {
                                if (await act('DELETE', `/api/client/account/api-keys/${k.id}`, undefined, 'Key deleted')) keysSwr.mutate();
                            }}><Trash2Icon className="size-4" /></Button>
                        </div>
                    ))}
                </div>
            </Card>
            <NewKeyDialog keyValue={newKey} onClose={() => setNewKey(null)} />
        </div>
    );
}
