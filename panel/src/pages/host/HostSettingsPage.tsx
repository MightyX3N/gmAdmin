import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { PageHeading, Section } from '@/components/gm/bits';
import UpdatesDialog from './UpdatesDialog';
import { useAdminPerms } from '@/hooks/auth';
import { act, useApi } from '@/pages/hosting/api';

type HostSettings = {
    publicUrl: string; panelPort: number; loginSteam: boolean; steamApiKeySet: boolean;
    loginDiscord: boolean; discordClientId: string; discordSecretSet: boolean;
    smtp: { host: string, port: number, secure: boolean, user: string, from: string, passSet: boolean };
};

function Field({ id, label, hint, children }: { id: string, label: string, hint?: string, children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <Label htmlFor={id}>{label}</Label>
            {children}
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </div>
    );
}

function Check({ id, checked, onChange, disabled, children }: { id: string, checked: boolean, onChange?: (v: boolean) => void, disabled?: boolean, children: React.ReactNode }) {
    return (
        <label htmlFor={id} className="flex gap-2.5 items-center text-sm cursor-pointer">
            <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(v) => onChange?.(v === true)} />
            <span>{children}</span>
        </label>
    );
}

/**
 * The host's settings: how gmAdmin is reached, how people log in, the keys it needs, and its own logs
 */
export default function HostSettingsPage() {
    const { hasPerm } = useAdminPerms();
    const swr = useApi<HostSettings>('/hosting/settings');
    const [publicUrl, setPublicUrl] = useState('');
    const [loginSteam, setLoginSteam] = useState(false);
    const [updatesOpen, setUpdatesOpen] = useState(false);
    const [steamKey, setSteamKey] = useState('');
    const [loginDiscord, setLoginDiscord] = useState(false);
    const [discordId, setDiscordId] = useState('');
    const [discordSecret, setDiscordSecret] = useState('');
    const [busy, setBusy] = useState(false);
    const [smtp, setSmtp] = useState({ host: '', port: '587', secure: false, user: '', pass: '', from: '' });
    const [testTo, setTestTo] = useState('');
    useEffect(() => {
        if (!swr.data) return;
        const m = swr.data.smtp;
        setSmtp({ host: m.host, port: String(m.port), secure: m.secure, user: m.user, pass: '', from: m.from });
        setPublicUrl(swr.data.publicUrl);
        setLoginSteam(swr.data.loginSteam);
        setLoginDiscord(swr.data.loginDiscord);
        setDiscordId(swr.data.discordClientId);
    }, [swr.data]);

    const save = async () => {
        setBusy(true);
        const body: Record<string, unknown> = { publicUrl, loginSteam };
        if (steamKey.trim()) body.steamApiKey = steamKey.trim();
        //the Discord application first, then whether it is used to log in
        body.discordClientId = discordId.trim();
        if (discordSecret.trim()) body.discordClientSecret = discordSecret.trim();
        body.loginDiscord = loginDiscord;
        Object.assign(body, { smtpHost: smtp.host, smtpPort: Number(smtp.port) || 587, smtpSecure: smtp.secure, smtpUser: smtp.user, smtpFrom: smtp.from });
        if (smtp.pass) body.smtpPass = smtp.pass;
        const ok = await act('PATCH', '/hosting/settings', body, 'Settings saved.');
        setBusy(false);
        if (ok) {
            setSteamKey('');
            setDiscordSecret('');
            swr.mutate();
        }
    };
    const removeKey = async () => {
        if (await act('PATCH', '/hosting/settings', { steamApiKey: '' }, 'The Steam Web API key was removed.')) swr.mutate();
    };
    const go = (href: string) => () => navigate(href);

    if (!swr.data) return <div className="flex justify-center py-20"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    return <>
        <PageHeading
            title="Settings"
            sub="How gmAdmin is reached, how people log in, and keys it needs."
            actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" disabled={busy} onClick={save}>Save</Button>}
        />
        <Section title="Address">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                <Field id="hs-url" label="Public address" hint="How people and other nodes reach gmAdmin.">
                    <Input id="hs-url" value={publicUrl} onChange={(e) => setPublicUrl(e.target.value)} placeholder="https://panel.example.com" />
                </Field>
                <Field id="hs-port" label="Panel port" hint="Set when gmAdmin starts (TXHOST_TXA_PORT).">
                    <Input id="hs-port" value={String(swr.data.panelPort)} readOnly disabled />
                </Field>
            </div>
        </Section>
        <Section title="Login">
            <div className="flex flex-col gap-2.5">
                <Check id="hs-pass" checked disabled>Name and password (always on)</Check>
                <Check id="hs-steam" checked={loginSteam} onChange={setLoginSteam}>Log in with Steam</Check>
                <Check id="hs-discord" checked={loginDiscord} onChange={setLoginDiscord}>Log in with Discord</Check>
            </div>
            {loginDiscord && <>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                    <Field id="hs-dc-id" label="Discord application ID">
                        <Input id="hs-dc-id" value={discordId} onChange={(e) => setDiscordId(e.target.value)} placeholder="123456789012345678" inputMode="numeric" autoComplete="off" />
                    </Field>
                    <Field id="hs-dc-secret" label="Discord application secret">
                        <Input id="hs-dc-secret" value={discordSecret} onChange={(e) => setDiscordSecret(e.target.value)} placeholder={swr.data.discordSecretSet ? '•••••••••••••••• (set)' : 'Not set'} autoComplete="off" />
                    </Field>
                </div>
                <p className="text-xs text-muted-foreground m-0">
                    Make an application at discord.com/developers/applications. Under OAuth2, copy its Client ID and Client Secret here,
                    and add this redirect: <code className="text-foreground">{(swr.data.publicUrl || window.location.origin).replace(/\/+$/, '')}/login/discord</code>.
                    Accounts link their Discord in Your account; then they can log in with it.
                </p>
            </>}
        </Section>
        <Section title="Keys">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                <Field id="hs-steamkey" label="Steam Web API key" hint="Lets Garry's Mod servers download Workshop collections. Free from your Steam account at steamcommunity.com/dev/apikey.">
                    <div className="flex gap-2">
                        <Input id="hs-steamkey" value={steamKey} onChange={(e) => setSteamKey(e.target.value)} placeholder={swr.data.steamApiKeySet ? '•••••••••••••••• (set)' : 'Not set'} autoComplete="off" />
                        {swr.data.steamApiKeySet && <Button variant="outline" onClick={removeKey}>Remove</Button>}
                    </div>
                </Field>
            </div>
        </Section>
        <Section title="Email">
            <p className="text-sm text-muted-foreground m-0">A mail server gmAdmin sends from: the link accounts get to check their email (free servers can need it).</p>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <Field id="hs-smtp-host" label="Mail server (SMTP)"><Input id="hs-smtp-host" value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} placeholder="smtp.example.com" /></Field>
                <Field id="hs-smtp-port" label="Port"><Input id="hs-smtp-port" inputMode="numeric" value={smtp.port} onChange={(e) => setSmtp({ ...smtp, port: e.target.value.replace(/\D/g, '') })} /></Field>
                <Field id="hs-smtp-user" label="User"><Input id="hs-smtp-user" value={smtp.user} onChange={(e) => setSmtp({ ...smtp, user: e.target.value })} autoComplete="off" /></Field>
                <Field id="hs-smtp-pass" label="Password"><Input id="hs-smtp-pass" type="password" value={smtp.pass} onChange={(e) => setSmtp({ ...smtp, pass: e.target.value })} placeholder={swr.data.smtp.passSet ? '•••••••• (set)' : 'Not set'} autoComplete="new-password" /></Field>
                <Field id="hs-smtp-from" label="Send from"><Input id="hs-smtp-from" value={smtp.from} onChange={(e) => setSmtp({ ...smtp, from: e.target.value })} placeholder="panel@example.com" /></Field>
            </div>
            <Check id="hs-smtp-secure" checked={smtp.secure} onChange={(v) => setSmtp({ ...smtp, secure: v })}>Secure connection from the start (usually port 465)</Check>
            <div className="flex gap-2 flex-wrap items-center">
                <Input aria-label="Send a test to" className="max-w-[280px]" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Send a test to…" />
                <Button variant="outline" disabled={!testTo.trim() || !swr.data.smtp.host} onClick={() => act('POST', '/hosting/settings/test-email', { to: testTo }, 'Sent. Check that inbox.')}>Send a test</Button>
                {!swr.data.smtp.host && <span className="text-xs text-muted-foreground">Save first.</span>}
            </div>
        </Section>
        <Section title="System">
            <div className="flex gap-2 flex-wrap">
                <Button variant="outline" disabled={!hasPerm('txadmin.log.view')} onClick={go('/system/console-log')}>gmAdmin log</Button>
                <Button variant="outline" disabled={!hasPerm('txadmin.log.view')} onClick={go('/system/action-log')}>Action log</Button>
                <Button variant="outline" onClick={go('/system/diagnostics')}>Diagnostics report</Button>
                <Button variant="outline" onClick={() => setUpdatesOpen(true)}>Check for updates</Button>
            </div>
        </Section>
        <UpdatesDialog open={updatesOpen} onOpenChange={setUpdatesOpen} />
    </>;
}
