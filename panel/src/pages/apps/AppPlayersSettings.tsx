import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import type { PlayersResp } from './AppPlayersPage';

/** An app's Settings → Players (allow list and bans, and how they're enforced) and Logs (how long they're kept) */
export default function AppPlayersSettings({ id, appName, onSaved }: { id: string, appName: string, onSaved: () => void }) {
    const swr = useApi<PlayersResp>(`/gmadmin/apps/${id}/players`);
    const [s, setS] = useState<PlayersResp['settings'] | null>(null);
    const [days, setDays] = useState('');
    const [key, setKey] = useState<string | null>(null);
    //filled once: a refresh doesn't undo what is being changed
    useEffect(() => { if (swr.data && s === null) { setS(swr.data.settings); setDays(String(swr.data.logDays)); } }, [swr.data]);
    if (!swr.data || !s) return null;
    const d = swr.data;
    const save = async () => {
        try {
            await api('PUT', `/gmadmin/apps/${id}/players/settings`, { ...s, logDays: Number(days) || 14 });
            txToast.success('Saved.');
            swr.mutate();
            onSaved();
        } catch (e) { txToast.error({ title: 'Couldn\'t save', msg: (e as Error).message }); }
    };
    const newKey = async () => {
        try { setKey((await api<{ key: string }>('POST', `/gmadmin/apps/${id}/players/key`, {})).key); swr.mutate(); } catch (e) { txToast.error({ title: 'Error', msg: (e as Error).message }); }
    };
    return <>
        <div id="players" className="flex flex-col gap-4">
            <Section title="Players">
                <CheckRow checked={s.on} onChange={(v) => setS({ ...s, on: v })} title="Players, allow list and bans" hint="Adds Players to this app's menu." />
                {s.on && (
                    <div className="flex flex-col gap-2 pl-[30px]">
                        <CheckRow checked={s.allowlist} onChange={(v) => setS({ ...s, allowlist: v })} title="Only people on the allow list" hint="Off: everyone who isn't banned may use it." />
                        <RadioCard name="enf" checked={s.enforce === 'signin'} onChange={() => setS({ ...s, enforce: 'signin' })} title="At Sign in with gmAdmin"
                            hint={`${appName} signs people in with gmAdmin, so bans and the allow list really stop them.`} />
                        <RadioCard name="enf" checked={s.enforce === 'api'} onChange={() => setS({ ...s, enforce: 'api' })} title="Through gmAdmin's API"
                            hint={<>The app, its plugin or an extension asks gmAdmin who may join: <code className="[overflow-wrap:anywhere]">GET {window.location.origin}{d.apiUrl}?id=…</code>, with this app's key.</>} />
                        {s.enforce === 'api' && (
                            <div className="flex gap-2 items-center flex-wrap">
                                <Button variant="outline" onClick={newKey}>{d.keySet ? 'Make a new key' : 'Make its key'}</Button>
                                {key ? <code className="text-xs [overflow-wrap:anywhere]" data-testid="app-key">{key}</code> : <span className="text-xs text-muted-foreground">{d.keySet ? 'A key is set. Making a new one stops the old one.' : 'No key yet.'}</span>}
                            </div>
                        )}
                        {key && <p className="text-xs text-amber-300 m-0">Copy it now: it isn't shown again.</p>}
                        {!d.enforced && (
                            <div className="rounded-xl border border-amber-800 bg-amber-950/50 p-3 text-sm">If nothing checks the lists, they're only lists: gmAdmin says so here instead of pretending they work.</div>
                        )}
                    </div>
                )}
            </Section>
        </div>
        <Section title="Logs">
            <label className="flex flex-col gap-1 text-sm max-w-[220px]">Keep logs for
                <select value={days} onChange={(e) => setDays(e.target.value)} className="h-10 rounded-md border bg-background px-3 text-sm">
                    {[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n} day{n === 1 ? '' : 's'}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">Files → logs, one file a day. At most 30 days; it counts in the pool's disk.</span>
            </label>
        </Section>
        <div><Button onClick={save}>Save players and logs</Button></div>
    </>;
}
