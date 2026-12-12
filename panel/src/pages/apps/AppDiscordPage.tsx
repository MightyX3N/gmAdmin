import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Note, PageHeading, Section } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useAppId } from './appsApi';

type Part = { on: boolean, channel: string };
type Resp = {
    bot: 'host' | 'own', ownTokenSet: boolean, hostBot: boolean, status: Part, alerts: Part, logs: Part, more: Record<string, boolean>,
    extras: { id: string, label: string, hint: string, from: string, on: boolean }[],
};
const inputCls = 'h-10 rounded-md border bg-background px-3 text-sm';

/** An app's Discord: a status message, alerts when it stops, its logs (off by default), and what extensions add */
export default function AppDiscordPage() {
    const id = useAppId();
    const swr = useApi<Resp>(`/gmadmin/apps/${id}/discord`);
    const [d, setD] = useState<Resp | null>(null);
    const [token, setToken] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (swr.data && !d) setD(swr.data); }, [swr.data]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    const set = (p: Partial<Resp>) => setD({ ...d, ...p });
    const save = async () => {
        setBusy(true);
        try {
            await api('PUT', `/gmadmin/apps/${id}/discord`, {
                bot: d.bot, token: token || undefined, status: d.status, alerts: d.alerts, logs: d.logs,
                more: Object.fromEntries(d.extras.map((x) => [x.id, x.on])),
            });
            setToken('');
            txToast.success('Saved.');
            swr.mutate();
        } catch (e) {
            txToast.error({ title: 'Couldn\'t save', msg: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };
    const channel = (part: 'status' | 'alerts' | 'logs', label = 'Channel', hint?: string) => (
        <label className="flex flex-col gap-1 text-sm max-w-[320px]">{label}
            <input inputMode="numeric" placeholder="Channel ID, like 1180000000000000000" value={d[part].channel} onChange={(e) => set({ [part]: { ...d[part], channel: e.target.value.replace(/\D/g, '') } } as any)} className={inputCls} />
            <span className="text-xs text-muted-foreground">{hint ?? 'In Discord: right-click the channel → Copy Channel ID (needs Developer Mode).'}</span>
        </label>
    );
    return <>
        <PageHeading title="Discord" sub="The same Discord bot games use." />
        <Section title="Bot">
            <label className="flex flex-col gap-1 text-sm max-w-[320px]">Bot
                <select value={d.bot} onChange={(e) => set({ bot: e.target.value as Resp['bot'] })} className={inputCls}>
                    <option value="host" disabled={!d.hostBot}>gmAdmin's bot (set up by the host){d.hostBot ? '' : ' · not set up'}</option>
                    <option value="own">My own bot</option>
                </select>
            </label>
            {d.bot === 'own' && (
                <label className="flex flex-col gap-1 text-sm max-w-[420px]">Your bot's token
                    <input type="password" autoComplete="off" placeholder={d.ownTokenSet ? '•••••• (set)' : 'From the Discord Developer Portal → Bot'} value={token} onChange={(e) => setToken(e.target.value)} className={inputCls} />
                    <span className="text-xs text-muted-foreground">Kept like a password: never shown again. The bot must be in your server and allowed to post in the channels.</span>
                </label>
            )}
        </Section>
        <Section title="Status">
            <CheckRow checked={d.status.on} onChange={(v) => set({ status: { ...d.status, on: v } })} title="Status message" hint="Online or offline and its address. Kept up to date in one message." />
            {d.status.on && channel('status')}
        </Section>
        <Section title="Alerts">
            <CheckRow checked={d.alerts.on} onChange={(v) => set({ alerts: { ...d.alerts, on: v } })} title="Tell a channel when it stops unexpectedly or runs again" />
            {d.alerts.on && channel('alerts')}
        </Section>
        <Section title="Logs">
            <CheckRow checked={d.logs.on} onChange={(v) => set({ logs: { ...d.logs, on: v } })} title="Logs in Discord" hint="Off by default: logs can hold IPs, emails or keys." />
            {d.logs.on && channel('logs', 'Channel', 'Only logs are posted there, once a minute. Keep it private.')}
        </Section>
        {d.extras.length > 0 && (
            <Section title="More">
                {d.extras.map((x) => (
                    <CheckRow key={x.id} checked={x.on} onChange={(v) => set({ extras: d.extras.map((y) => (y.id === x.id ? { ...y, on: v } : y)) })} title={x.label} hint={x.hint || `From the ${x.from} extension.`} />
                ))}
                <Note>Sent to the alerts channel (or the status channel).</Note>
            </Section>
        )}
        <div><Button disabled={busy} onClick={save}>Save</Button></div>
    </>;
}
