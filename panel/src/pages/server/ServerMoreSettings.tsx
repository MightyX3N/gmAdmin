import { useEffect, useState } from 'react';
import { Loader2Icon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Section } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';

/**
 * A server's Settings sections that come from its own gmAdmin settings (txAdmin's config):
 * In-game (games with gmAdmin's addon), Bans and allowlist (games where gmAdmin checks who joins), Discord (when the host has Discord status on).
 * Saved through the same routes as before (/settings/configs/:card, /settings/banTemplates).
 */

type Cfg = Record<string, Record<string, any>>;
type ConfigsResp = { locales: { code: string, label: string }[], storedConfigs: Cfg, defaultConfigs: Cfg };
type Duration = 'permanent' | { value: number, unit: 'hours' | 'days' | 'weeks' | 'months' };
type Template = { id: string, reason: string, duration: Duration };

const selectCls = 'h-10 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60';
const areaCls = 'min-h-[64px] rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-60';
const DURATIONS: { label: string, value: Duration }[] = [
    { label: 'Forever', value: 'permanent' },
    { label: '1 hour', value: { value: 1, unit: 'hours' } },
    { label: '1 day', value: { value: 1, unit: 'days' } },
    { label: '3 days', value: { value: 3, unit: 'days' } },
    { label: '1 week', value: { value: 1, unit: 'weeks' } },
    { label: '2 weeks', value: { value: 2, unit: 'weeks' } },
    { label: '1 month', value: { value: 1, unit: 'months' } },
];
const UNIT_WORD = { hours: 'hour', days: 'day', weeks: 'week', months: 'month' } as const;
const durationText = (d: Duration) => d === 'permanent' ? 'Forever' : `${d.value} ${UNIT_WORD[d.unit]}${d.value === 1 ? '' : 's'}`;
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(21)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]).join('');

function Check({ id, checked, onChange, disabled, children, hint }: { id: string, checked: boolean, onChange: (v: boolean) => void, disabled?: boolean, children: React.ReactNode, hint?: string }) {
    return (
        <label htmlFor={id} className="flex gap-2.5 items-start text-sm">
            <input id={id} type="checkbox" className="size-[18px] mt-px" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
            <span>{children}{hint && <><br /><span className="text-xs text-muted-foreground">{hint}</span></>}</span>
        </label>
    );
}
function Field({ id, label, hint, children }: { id: string, label: string, hint?: React.ReactNode, children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{label}</label>
            {children}
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </div>
    );
}
const SaveBtn = ({ busy, onClick, disabled }: { busy: boolean, onClick: () => void, disabled?: boolean }) => (
    <div><Button onClick={onClick} disabled={busy || disabled}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button></div>
);

/** Saves one of the settings cards; the route checks the values (and starts the Discord bot) */
const saveCard = (card: string, changes: Cfg) => act('POST', `/settings/configs/${card}`, { resetKeys: [], changes });

export default function ServerMoreSettings({ inGame, joinCheck, discord, canWrite }: { inGame: boolean, joinCheck: boolean, discord: boolean, canWrite: boolean }) {
    const swr = useApi<ConfigsResp>('/settings/configs');
    const tplSwr = useApi<Template[]>(joinCheck ? '/settings/banTemplates' : null);
    const [v, setV] = useState<Cfg | null>(null);
    const [tpls, setTpls] = useState<Template[] | null>(null);
    const [busy, setBusy] = useState('');
    const [reason, setReason] = useState('');
    const [dur, setDur] = useState(0);

    useEffect(() => {
        if (!swr.data || v) return;
        const out: Cfg = {};
        for (const scope of Object.keys(swr.data.defaultConfigs)) {
            out[scope] = { ...swr.data.defaultConfigs[scope], ...(swr.data.storedConfigs[scope] ?? {}) };
        }
        setV(out);
    }, [swr.data]);
    useEffect(() => { if (tplSwr.data && !tpls) setTpls(tplSwr.data); }, [tplSwr.data]);

    if (!inGame && !joinCheck && !discord) return null;
    if (!v) return swr.error ? null : <div className="flex justify-center py-6"><Loader2Icon className="size-5 animate-spin text-muted-foreground" /></div>;
    const set = (scope: string, key: string, val: any) => setV((o) => ({ ...o!, [scope]: { ...o![scope], [key]: val } }));
    const gf = v.gameFeatures;
    const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
        setBusy(key);
        try {
            if (await fn()) { txToast.success(msg); swr.mutate(); }
        } finally {
            setBusy('');
        }
    };

    const saveInGame = () => run('ingame', async () => {
        return await saveCard('game-menu', { gameFeatures: { menuEnabled: gf.menuEnabled } })
            && await saveCard('game-notifications', {
                gameFeatures: {
                    hideAdminInPunishments: gf.hideAdminInPunishments, hideAdminInMessages: gf.hideAdminInMessages,
                    hideDefaultAnnouncement: gf.hideDefaultAnnouncement, hideDefaultDirectMessage: gf.hideDefaultDirectMessage,
                    hideDefaultWarning: gf.hideDefaultWarning, hideDefaultScheduledRestartWarning: gf.hideDefaultScheduledRestartWarning,
                },
            })
            && await saveCard('general', { general: { language: v.general.language } });
    }, 'Saved. The game gets it the next time the server starts.');
    const saveBans = () => run('bans', async () => {
        return await saveCard('bans', { banlist: { enabled: v.banlist.enabled, rejectionMessage: String(v.banlist.rejectionMessage ?? '').trim() } })
            && await saveCard('whitelist', { whitelist: { rejectionMessage: String(v.whitelist.rejectionMessage ?? '').trim() } })
            && (tpls ? await act('POST', '/settings/banTemplates', tpls) : true);
    }, 'Saved.');
    const saveDiscord = () => run('discord', async () => {
        const d = v.discordBot;
        return await saveCard('discord', {
            discordBot: {
                enabled: !!d.enabled, token: String(d.token ?? '').trim() || null, guild: String(d.guild ?? '').trim() || null,
                warningsChannel: String(d.warningsChannel ?? '').trim() || null, embedJson: d.embedJson, embedConfigJson: d.embedConfigJson,
            },
        });
    }, v.discordBot.enabled ? 'Saved. The bot is connected.' : 'Saved. The bot is off.');
    const addTemplate = () => {
        if (reason.trim().length < 3) return txToast.error('Write a reason of at least 3 letters.');
        setTpls((t) => [...(t ?? []), { id: newId(), reason: reason.trim(), duration: DURATIONS[dur].value }]);
        setReason('');
    };

    return <>
        {inGame && (
            <Section title="In-game">
                <div className="flex flex-col gap-2.5">
                    <Check id="ig-menu" checked={!!gf.menuEnabled} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'menuEnabled', x)}
                        hint="Admins open it with !gmadmin in chat or the gmadmin console command.">gmAdmin's in-game menu</Check>
                    <Check id="ig-punish" checked={!gf.hideAdminInPunishments} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'hideAdminInPunishments', !x)}>Show which admin banned or warned someone</Check>
                    <Check id="ig-msg" checked={!gf.hideAdminInMessages} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'hideAdminInMessages', !x)}>Show which admin sent a message</Check>
                </div>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field id="ig-lang" label="Language of in-game messages">
                        <select id="ig-lang" className={selectCls} value={v.general.language} disabled={!canWrite} onChange={(e) => set('general', 'language', e.target.value)}>
                            {swr.data!.locales.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                        </select>
                    </Field>
                </div>
                <div className="text-sm font-semibold">Another addon shows these instead of gmAdmin</div>
                <div className="flex flex-col gap-2">
                    <Check id="ig-h1" checked={!!gf.hideDefaultAnnouncement} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'hideDefaultAnnouncement', x)}>Announcements</Check>
                    <Check id="ig-h2" checked={!!gf.hideDefaultDirectMessage} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'hideDefaultDirectMessage', x)}>Messages to one player</Check>
                    <Check id="ig-h3" checked={!!gf.hideDefaultWarning} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'hideDefaultWarning', x)}>Warnings</Check>
                    <Check id="ig-h4" checked={!!gf.hideDefaultScheduledRestartWarning} disabled={!canWrite} onChange={(x) => set('gameFeatures', 'hideDefaultScheduledRestartWarning', x)}>Restart warnings</Check>
                </div>
                {canWrite && <SaveBtn busy={busy === 'ingame'} onClick={saveInGame} />}
            </Section>
        )}
        {joinCheck && (
            <Section title="Bans and allowlist">
                <Check id="ba-check" checked={!!v.banlist.enabled} disabled={!canWrite} onChange={(x) => set('banlist', 'enabled', x)}
                    hint="Turn it off only if another addon handles bans.">Check bans when players join</Check>
                <Field id="ba-banmsg" label="What a banned player sees" hint="The reason and how long are added below it.">
                    <textarea id="ba-banmsg" className={areaCls} rows={2} disabled={!canWrite} value={v.banlist.rejectionMessage ?? ''} onChange={(e) => set('banlist', 'rejectionMessage', e.target.value)} />
                </Field>
                <Field id="ba-allowmsg" label="What a player not on the allowlist sees">
                    <textarea id="ba-allowmsg" className={areaCls} rows={2} disabled={!canWrite} value={v.whitelist.rejectionMessage ?? ''} onChange={(e) => set('whitelist', 'rejectionMessage', e.target.value)} />
                </Field>
                <div className="text-sm font-semibold">Ban reasons to pick from</div>
                <div className="flex flex-col gap-1.5">
                    {(tpls ?? []).map((t) => (
                        <div key={t.id} className="flex gap-2 items-center flex-wrap rounded-lg border px-2.5 py-2" data-template={t.reason}>
                            <span className="text-sm flex-1 min-w-[160px] [overflow-wrap:anywhere]">{t.reason}</span>
                            <span className="text-xs text-muted-foreground">{durationText(t.duration)}</span>
                            {canWrite && <Button size="icon" variant="outline" aria-label={`Remove ${t.reason}`} onClick={() => setTpls((o) => o!.filter((x) => x.id !== t.id))}><XIcon className="size-4" /></Button>}
                        </div>
                    ))}
                    {tpls && !tpls.length && <span className="text-sm text-muted-foreground">None yet. Admins can always write their own reason.</span>}
                </div>
                {canWrite && (
                    <div className="flex gap-2 flex-wrap">
                        <Input aria-label="Reason" placeholder="Reason" className="flex-1 min-w-[180px]" value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addTemplate()} />
                        <select aria-label="How long" className={selectCls} value={dur} onChange={(e) => setDur(Number(e.target.value))}>
                            {DURATIONS.map((d, i) => <option key={d.label} value={i}>{d.label}</option>)}
                        </select>
                        <Button variant="outline" onClick={addTemplate}>Add</Button>
                    </div>
                )}
                {canWrite && <SaveBtn busy={busy === 'bans'} onClick={saveBans} />}
            </Section>
        )}
        {discord && (
            <Section title="Discord">
                <Check id="dc-on" checked={!!v.discordBot.enabled} disabled={!canWrite} onChange={(x) => set('discordBot', 'enabled', x)}>Server status in Discord</Check>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field id="dc-token" label="Bot token" hint="From the Discord Developer Portal, your app's Bot page.">
                        <Input id="dc-token" type="password" autoComplete="off" disabled={!canWrite} value={v.discordBot.token ?? ''} onChange={(e) => set('discordBot', 'token', e.target.value)} />
                    </Field>
                    <Field id="dc-guild" label="Discord server ID">
                        <Input id="dc-guild" disabled={!canWrite} value={v.discordBot.guild ?? ''} onChange={(e) => set('discordBot', 'guild', e.target.value)} />
                    </Field>
                    <Field id="dc-warn" label="Channel for warnings" hint="Optional: warnings to players are posted there.">
                        <Input id="dc-warn" disabled={!canWrite} value={v.discordBot.warningsChannel ?? ''} onChange={(e) => set('discordBot', 'warningsChannel', e.target.value)} />
                    </Field>
                </div>
                <details>
                    <summary className="text-sm cursor-pointer">The status message (JSON)</summary>
                    <div className="flex flex-col gap-2 mt-2">
                        <textarea aria-label="Status message" className={`${areaCls} font-mono text-xs`} rows={6} disabled={!canWrite} value={v.discordBot.embedJson ?? ''} onChange={(e) => set('discordBot', 'embedJson', e.target.value)} />
                        <textarea aria-label="Status message settings" className={`${areaCls} font-mono text-xs`} rows={5} disabled={!canWrite} value={v.discordBot.embedConfigJson ?? ''} onChange={(e) => set('discordBot', 'embedConfigJson', e.target.value)} />
                    </div>
                </details>
                <p className="text-xs text-muted-foreground m-0">Post it with <code>/status add</code> in a channel.</p>
                {canWrite && <SaveBtn busy={busy === 'discord'} onClick={saveDiscord} />}
            </Section>
        )}
    </>;
}

