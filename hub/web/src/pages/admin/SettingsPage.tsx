import { useEffect, useState } from "react";
import { Loader2Icon, SaveIcon, SettingsIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { act, useApi } from "../../api";
import { PageTitle } from "../../components/Layout";
import { Field, SizeInput, buildText } from "../../components/bits";
import { useAuth } from "../../main";

type Settings = {
    hubName: string;
    publicUrl: string;
    allowSignup: boolean;
    defaultLimits: { memory?: number | null, disk?: number | null, cpu?: number | null, ports?: number | null };
};

export default function SettingsPage() {
    const { refresh, build } = useAuth();
    const swr = useApi<Settings>('/api/admin/settings');
    const [s, setS] = useState<Settings | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (swr.data && !s) setS(swr.data); }, [swr.data]);
    if (!s) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin" /></div>;
    const lim = s.defaultLimits;
    const setLim = (k: string, v: number | null) => setS({ ...s, defaultLimits: { ...lim, [k]: v } });

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const ok = await act('PATCH', '/api/admin/settings', s, 'Settings saved');
        setBusy(false);
        if (ok) { swr.mutate(); refresh(); }
    };
    return (
        <form onSubmit={save} className="grid gap-5 max-w-3xl">
            <PageTitle title="Settings" icon={<SettingsIcon />} />
            {build && (
                <Card className="p-5 text-sm flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">This hub</span>
                    <span className="text-muted-foreground" data-testid="settings-build">gmAdmin Hub {buildText(build)}</span>
                </Card>
            )}
            <Card className="p-5 grid gap-4">
                <Field label="Hub name" hint="Shown on the login page and in the browser tab.">
                    <Input value={s.hubName} onChange={(e) => setS({ ...s, hubName: e.target.value })} />
                </Field>
                <Field label="Public address" hint="The address people and nodes use to reach this hub, like https://hub.example.com. It goes into every node's Wings config.">
                    <Input value={s.publicUrl} onChange={(e) => setS({ ...s, publicUrl: e.target.value })} />
                </Field>
            </Card>
            <Card className="p-5 grid gap-4">
                <label className="flex items-center justify-between gap-3 text-sm">
                    <span><span className="font-medium">Anyone can sign up</span><br /><span className="text-muted-foreground">New accounts get the resource pool below. Off: only you (or your shop, with the API) create accounts.</span></span>
                    <Switch checked={s.allowSignup} onCheckedChange={(v) => setS({ ...s, allowSignup: v })} />
                </label>
                {s.allowSignup && (
                    <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="RAM for new accounts"><SizeInput value={lim.memory ?? null} onChange={(v) => setLim('memory', v)} allowEmpty placeholder="Unlimited" /></Field>
                        <Field label="Storage for new accounts"><SizeInput value={lim.disk ?? null} onChange={(v) => setLim('disk', v)} allowEmpty placeholder="Unlimited" /></Field>
                        <Field label="CPU (%)"><Input inputMode="numeric" placeholder="Unlimited" value={lim.cpu ?? ''} onChange={(e) => setLim('cpu', e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')))} /></Field>
                        <Field label="Ports"><Input inputMode="numeric" placeholder="Unlimited" value={lim.ports ?? ''} onChange={(e) => setLim('ports', e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')))} /></Field>
                    </div>
                )}
            </Card>
            <div className="flex justify-end">
                <Button type="submit" disabled={busy}>{busy ? <Loader2Icon className="size-4 mr-2 animate-spin" /> : <SaveIcon className="size-4 mr-2" />}Save</Button>
            </div>
        </form>
    );
}
