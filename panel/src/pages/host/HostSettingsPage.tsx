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
import type { Ways } from '@/pages/address/bits';
import { RadioCard } from '@/pages/billing/bits';

type HostSettings = {
    publicUrl: string; publicAddress: string; machineAddress: string; panelPort: number; loginSteam: boolean; steamApiKeySet: boolean;
    loginDiscord: boolean; discordClientId: string; discordSecretSet: boolean;
    smtp: { host: string, port: number, secure: boolean, user: string, from: string, passSet: boolean };
    supportContact: string;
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

type DomainRow = { id: number, domain: string, prefix: string, base: string, who: 'everyone' | 'host' | 'plans', planIds: number[], provider: string, inUse: number };
const WHO: Record<DomainRow['who'], string> = { everyone: 'Everyone', host: 'Only the host', plans: 'Accounts with certain plans' };
const WAY_LABELS: [string, string][] = [['local', 'Local network'], ['playit', 'playit.gg'], ['forward', 'Port forwarding'], ['cloudflare', 'Cloudflare Tunnel (web pages)'], ['https', 'A web address with HTTPS (apps)'], ['hostDomains', 'Names on the host\'s domains'], ['ownDomains', 'Own domains']];

/** Settings → Domains: the host's domains (Cloudflare) that servers and apps get names on, and what new machines offer */
function DomainsSection() {
    const swr = useApi<{ domains: DomainRow[], defaultWays: Ways }>('/hosting/domains');
    const plans = useApi<any>('/hosting/shop');
    const [f, setF] = useState({ domain: '', prefix: '', who: 'everyone', token: '', planIds: [] as number[] });
    const [busy, setBusy] = useState(false);
    const [editing, setEditing] = useState<number | null>(null);
    const add = async () => {
        setBusy(true);
        const ok = await act('POST', '/hosting/domains', f, `${f.domain} was added.`);
        setBusy(false);
        if (ok) { setF({ domain: '', prefix: '', who: 'everyone', token: '', planIds: [] }); swr.mutate(); }
    };
    const planList = ((plans.data as any)?.products ?? []) as { id: number, name: string }[];
    const whoSelect = (value: string, onChange: (v: string) => void, id: string) => (
        <select id={id} className="h-10 rounded-md border bg-background px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
            {Object.entries(WHO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
    );
    const ways = swr.data?.defaultWays;
    return <>
        <Section title="Domains">
            {swr.data?.domains.length ? (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground">{['Domain', 'DNS', 'Who may use it', 'In use', ''].map((h, i) => <th key={i} className="font-medium p-2 border-b">{h}</th>)}</tr></thead>
                        <tbody>
                            {swr.data.domains.map((d) => (
                                <tr key={d.id} className="border-b last:border-b-0" data-domain={d.base}>
                                    <td className="p-2.5 font-semibold">{d.base}</td>
                                    <td className="p-2.5">Cloudflare · connected</td>
                                    <td className="p-2.5">{editing === d.id ? whoSelect(d.who, async (v) => { await act('PATCH', `/hosting/domains/${d.id}`, { who: v }); swr.mutate(); }, `dm-who-${d.id}`) : WHO[d.who]}</td>
                                    <td className="p-2.5">{d.inUse} name{d.inUse === 1 ? '' : 's'}</td>
                                    <td className="p-2.5 text-right whitespace-nowrap">
                                        <Button size="sm" variant="outline" className="mr-1.5" onClick={() => setEditing(editing === d.id ? null : d.id)}>{editing === d.id ? 'Done' : 'Edit'}</Button>
                                        <Button size="sm" variant="outline" onClick={async () => { if (await act('DELETE', `/hosting/domains/${d.id}`, undefined, `${d.domain} was removed, with its names' records.`)) swr.mutate(); }}>Remove</Button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : <p className="m-0 text-sm text-muted-foreground">No domains yet.</p>}
            <div className="rounded-xl border bg-background/40 p-3 flex flex-col gap-3">
                <b className="text-sm">Add a domain</b>
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field id="dm1" label="Domain"><Input id="dm1" placeholder="example.com" value={f.domain} onChange={(e) => setF({ ...f, domain: e.target.value })} /></Field>
                    <Field id="dm2" label="Names start with (optional)" hint={`Names become mc.${f.prefix ? `${f.prefix}.` : ''}${f.domain || 'example.com'}.`}><Input id="dm2" placeholder="play" value={f.prefix} onChange={(e) => setF({ ...f, prefix: e.target.value })} /></Field>
                    <Field id="dm3" label="Who may use it">{whoSelect(f.who, (v) => setF({ ...f, who: v }), 'dm3')}</Field>
                </div>
                {f.who === 'plans' && (
                    <div className="flex gap-3 flex-wrap">
                        {planList.map((p) => <Check key={p.id} id={`dm-plan-${p.id}`} checked={f.planIds.includes(p.id)} onChange={(v) => setF({ ...f, planIds: v ? [...f.planIds, p.id] : f.planIds.filter((x) => x !== p.id) })}>{p.name}</Check>)}
                        {!planList.length && <span className="text-xs text-muted-foreground">No plans in the shop yet.</span>}
                    </div>
                )}
                <Field id="dm4" label="Cloudflare API token" hint="Made at Cloudflare → My Profile → API Tokens, with Edit zone DNS for this domain (and Cloudflare Tunnel: Edit for its account, for Cloudflare Tunnel). Kept like a password.">
                    <Input id="dm4" type="password" autoComplete="off" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} />
                </Field>
                <div><Button disabled={busy || !f.domain.trim() || !f.token.trim()} onClick={add}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Check and add</Button></div>
            </div>
            <p className="m-0 text-xs text-muted-foreground">Servers and apps can get a name on these (Address → Name). gmAdmin makes and removes the DNS records itself.</p>
        </Section>
        {ways && (
            <Section title="New machines can be reached by">
                <div className="flex gap-x-5 gap-y-2.5 flex-wrap">
                    {WAY_LABELS.map(([k, t]) => <Check key={k} id={`dw-${k}`} checked={!!ways[k]} onChange={async (v) => { await act('PUT', '/hosting/default-ways', { ways: { [k]: v } }); swr.mutate(); }}>{t}</Check>)}
                </div>
                <p className="m-0 text-xs text-muted-foreground">Each machine can change it (Host area → Nodes).</p>
            </Section>
        )}
    </>;
}

type Reach = {
    way: string, hostname: string, address: string | null, panelPort: number, agent: boolean,
    playit: { linked: boolean, premium: boolean, secure: { address: string, problem?: string } | null },
    cloudflare: { domains: { id: number, base: string }[], onNode: boolean },
    ext: { way: string, name: string, from: string }[],
};
/** Settings → Reach gmAdmin from anywhere: playit.gg's secure address, Cloudflare Tunnel, or an extension's way */
function ReachSection() {
    const swr = useApi<Reach>('/hosting/settings/reach');
    const [way, setWay] = useState('none');
    const [label, setLabel] = useState('panel');
    const [domain, setDomain] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const r = swr.data;
        if (!r) return;
        setWay(r.way);
        const dom = r.cloudflare.domains.find((d) => r.hostname.endsWith(`.${d.base}`));
        if (dom) { setDomain(dom.base); setLabel(r.hostname.slice(0, r.hostname.length - dom.base.length - 1)); } else setDomain(r.cloudflare.domains[0]?.base ?? '');
    }, [swr.data]);
    const r = swr.data;
    if (!r) return null;
    const hostname = `${label}.${domain}`;
    const changed = way !== r.way || (way === 'cloudflare' && hostname !== r.hostname);
    const save = async () => {
        setBusy(true);
        const ok = await act('PUT', '/hosting/settings/reach', { way, hostname: way === 'cloudflare' ? hostname : undefined }, 'Saved.');
        setBusy(false);
        if (ok) swr.mutate();
    };
    return (
        <Section title="Reach gmAdmin from anywhere">
            <div className="flex flex-col gap-2">
                <RadioCard name="gout" checked={way === 'none'} onChange={() => setWay('none')} title="Only at the address above" />
                <RadioCard name="gout" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg"
                    hint={r.playit.linked ? 'A secure address made on playit.gg: gmAdmin finds it by itself.' : 'Connect playit.gg first (Host area → Sharing online).'} />
                {way === 'playit' && (
                    <div className="ml-[30px] rounded-xl border bg-zinc-900 p-3 flex flex-col gap-1.5">
                        <div className="text-sm"><b>A secure address</b> (no warning): make it on playit.gg, gmAdmin finds it by itself.</div>
                        <ol className="text-xs text-muted-foreground m-0 pl-[18px]">
                            <li>New tunnel of type <b>Website (HTTPS)</b>, with a name (it becomes <code>name.playit.plus</code>)</li>
                            <li>Agent: <b>gmAdmin on this machine</b></li>
                            <li>Http Port: <b>{r.panelPort}</b></li>
                            <li>TLS Termination: <b>letsencrypt</b></li>
                        </ol>
                        <div className="text-xs text-muted-foreground">playit needs Premium for these.{r.playit.secure ? <> Found: <b>{r.playit.secure.address}</b>{r.playit.secure.problem ? ` · ${r.playit.secure.problem}` : ' · ready'}</> : ' Not found yet.'}</div>
                    </div>
                )}
                <RadioCard name="gout" checked={way === 'cloudflare'} onChange={() => setWay('cloudflare')} title="Cloudflare Tunnel"
                    hint={r.cloudflare.domains.length ? (r.cloudflare.onNode ? 'Free, with a domain on Cloudflare (Domains, below). Nothing to open in the router.' : 'Turn on Cloudflare Tunnel for this machine first (Host area → Nodes).') : 'Add a domain on Cloudflare first (Domains, below).'} />
                {way === 'cloudflare' && r.cloudflare.domains.length > 0 && (
                    <div className="flex gap-2 flex-wrap items-center pl-[30px]">
                        <Input aria-label="Name" className="w-[140px]" value={label} onChange={(e) => setLabel(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} />
                        <span className="text-sm">.</span>
                        <select aria-label="Domain" className="h-10 rounded-md border bg-background px-3 text-sm" value={domain} onChange={(e) => setDomain(e.target.value)}>
                            {r.cloudflare.domains.map((d) => <option key={d.id} value={d.base}>{d.base}</option>)}
                        </select>
                    </div>
                )}
                {r.ext.map((x) => <RadioCard key={x.way} name="gout" checked={way === x.way} onChange={() => setWay(x.way)} title={x.name} hint={`From the ${x.from} extension.`} />)}
            </div>
            {r.address && (
                <div className="rounded-lg border border-border bg-muted/40 p-3">
                    <div className="text-sm"><b className="break-all">{r.address}</b> · ready</div>
                    <div className="text-xs text-muted-foreground">This becomes gmAdmin's address for people (sign-in on websites, emails, payments); the one above still works at home, and nodes keep using it.</div>
                </div>
            )}
            <div><Button disabled={busy || !changed} onClick={save}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button></div>
        </Section>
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
    const [support, setSupport] = useState('');
    useEffect(() => {
        if (!swr.data) return;
        const m = swr.data.smtp;
        setSmtp({ host: m.host, port: String(m.port), secure: m.secure, user: m.user, pass: '', from: m.from });
        setPublicUrl(swr.data.publicAddress ?? '');
        setLoginSteam(swr.data.loginSteam);
        setLoginDiscord(swr.data.loginDiscord);
        setDiscordId(swr.data.discordClientId);
        setSupport(swr.data.supportContact ?? '');
    }, [swr.data]);

    const save = async () => {
        setBusy(true);
        const body: Record<string, unknown> = { publicUrl, loginSteam, supportContact: support.trim() };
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
                <Field id="hs-url" label="gmAdmin's address" hint={`Only the address: an IP or a name. Empty: this machine's address on your network (${swr.data.machineAddress || 'not found'}). Write https:// in front when gmAdmin is behind HTTPS.`}>
                    <Input id="hs-url" value={publicUrl} onChange={(e) => setPublicUrl(e.target.value)} placeholder={swr.data.machineAddress || 'panel.example.com'} />
                </Field>
                <Field id="hs-port" label="Panel port" hint="Set when gmAdmin starts (TXHOST_TXA_PORT).">
                    <Input id="hs-port" value={String(swr.data.panelPort)} readOnly disabled />
                </Field>
            </div>
            <div className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="text-sm">People open gmAdmin at <b className="break-all">{swr.data.publicUrl}</b></div>
                <div className="text-xs text-muted-foreground">Used by sign-in on your websites, links in emails and other nodes. Save to see a change here.</div>
            </div>
        </Section>
        <ReachSection />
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
        <DomainsSection />
        <Section title="Support">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                <Field id="hs-support" label="Support for accounts" hint="A link (Discord, a website) or an email address. Empty: no Support in the menu and no support line on errors.">
                    <Input id="hs-support" value={support} onChange={(e) => setSupport(e.target.value)} placeholder="https://discord.gg/example" autoComplete="off" />
                </Field>
            </div>
            <div className="rounded-xl border bg-background/40 p-3 flex flex-col gap-2">
                <div className="text-xs text-muted-foreground">On an error, accounts see:</div>
                <div className="rounded-lg border border-red-900 bg-red-950/30 p-3">
                    <div className="text-sm font-semibold">There isn't enough RAM left on your plan.</div>
                    <div className="text-xs text-muted-foreground">{support.trim() ? <>For help, contact the host: <span className="text-blue-300">{support.trim().replace(/^https?:\/\//, '').replace(/\/$/, '')}</span></> : 'No support line (none set).'}</div>
                </div>
            </div>
            <p className="text-xs text-muted-foreground m-0">gmAdmin's own GitHub is only shown to the host: Support in the host's menu, and when gmAdmin itself crashes.</p>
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
