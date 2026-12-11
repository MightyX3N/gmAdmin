import { useEffect, useMemo, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { PoolCard } from '@/pages/billing/PoolCard';
import type { PoolOffer } from '@/pages/hosting/NewServerPage';
import { act, formatMb } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { leftIn, PoolSelect, type usePools } from '@/pages/billing/Pools';
import type { Ways } from '@/pages/address/bits';
import JobDialog from './JobDialog';
import type { ReadyApps } from './HostAppsPage';

export type RecipeSetting = {
    key: string, ask: string, kind: 'text' | 'select' | 'admin' | 'check', hint: string, default: string | boolean, hostOnly: boolean,
    options?: { value: string, label: string }[],
};
type Recipe = ReadyApps['recipes'][number];
type Domain = { id: number, domain: string, base: string };

/** Where it can be reached: a name on the host's domains, the person's own domain, or no web address */
type AddressPick = { kind: 'host', domainId: number, label: string } | { kind: 'own' } | { kind: 'way', way: 'home' | 'playit' };

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'site';

/**
 * An app recipe with settings (WordPress): its settings in sections, an address, its host-only part (only when it is
 * added as a host server), then the server or app itself.
 */
export default function RecipeSetup({ recipe, d, hostMode, isHost, offer, pools }: {
    recipe: Recipe & { settings: RecipeSetting[] },
    d: {
        app: { id: string, name: string }, node: { id: number, name: string }, nodes: { id: number, name: string }[],
        ways?: Ways, startSize?: { memory: number, disk: number, measured: number | null }, domains?: Domain[], me?: string, playitLinked: boolean,
    },
    hostMode: boolean, isHost: boolean, offer?: PoolOffer, pools?: ReturnType<typeof usePools>['data'],
}) {
    const hostOnly = recipe.settings.filter((s) => s.hostOnly);
    const shown = recipe.settings.filter((s) => !s.hostOnly || hostMode);
    const [values, setValues] = useState<Record<string, unknown>>({});
    const [name, setName] = useState(recipe.name === d.app.name ? (hostMode ? 'Main website' : 'My website') : recipe.name);
    const [nodeId, setNodeId] = useState<number>(d.node.id);
    const [poolPick, setPoolPick] = useState('main');
    const picked = leftIn(pools, poolPick);
    const [memory, setMemory] = useState<number | null>(d.startSize?.memory ?? null);
    const [disk, setDisk] = useState<number | null>(d.startSize?.disk ?? null);
    const [busy, setBusy] = useState(false);
    const [job, setJob] = useState<{ job: string, id: string } | null>(null);
    const [ownDomain, setOwnDomain] = useState('');

    useEffect(() => {
        setValues((v) => Object.keys(v).length ? v : Object.fromEntries(recipe.settings.map((s) => [s.key,
            s.kind === 'admin' ? { name: hostMode || !d.me ? (d.me ?? '') : d.me, email: '', password: '' }
                : s.kind === 'check' ? s.default === true
                    : s.default ?? ''])));
    }, [recipe.id]);

    //the main website gets the domain itself; otherwise a name under it
    const main = hostMode && values.main === true;
    const domains = d.ways?.hostDomains !== false ? d.domains ?? [] : [];
    const addresses = useMemo(() => {
        const out: { key: string, label: string, pick: AddressPick }[] = [];
        for (const dm of domains) {
            const names = hostMode
                ? (main ? ['@', 'www'] : [slug(name)])
                : [d.me ? slug(d.me) : slug(name)];
            for (const l of names) out.push({ key: `h:${dm.id}:${l}`, label: l === '@' ? dm.base : `${l}.${dm.base}`, pick: { kind: 'host', domainId: dm.id, label: l } });
        }
        if (d.ways?.ownDomains !== false && d.ways?.https !== false) out.push({ key: 'own', label: hostMode ? 'Your own domain…' : 'Your own domain…', pick: { kind: 'own' } });
        if (d.ways?.local !== false) out.push({ key: 'w:home', label: 'Only on the local network', pick: { kind: 'way', way: 'home' } });
        if (d.ways?.playit !== false && d.playitLinked) out.push({ key: 'w:playit', label: 'Through playit.gg', pick: { kind: 'way', way: 'playit' } });
        return out;
    }, [JSON.stringify(domains), hostMode, main, name, d.me, JSON.stringify(d.ways), d.playitLinked]);
    const [addrKey, setAddrKey] = useState('');
    useEffect(() => {
        if (!addresses.some((a) => a.key === addrKey)) setAddrKey(addresses[0]?.key ?? '');
    }, [addresses.map((a) => a.key).join()]);
    const addr = addresses.find((a) => a.key === addrKey)?.pick;

    const set = (k: string, v: unknown) => setValues({ ...values, [k]: v });
    const sections = useMemo(() => {
        //text and lists together (the first section also holds the address), each account in its own section
        const out: { title: string, items: RecipeSetting[], address: boolean }[] = [];
        const plain = shown.filter((s) => !s.hostOnly && s.kind !== 'admin');
        if (plain.length) out.push({ title: 'Site', items: plain, address: true });
        for (const s of shown.filter((x) => !x.hostOnly && x.kind === 'admin')) out.push({ title: s.ask, items: [s], address: false });
        if (!out.length) out.push({ title: 'Site', items: [], address: true });
        return out;
    }, [recipe.id, hostMode]);

    const missing = (() => {
        for (const s of shown) {
            const v = values[s.key];
            if (s.kind === 'admin') {
                const a = (v ?? {}) as { name: string, email: string, password: string };
                if (!a.name?.trim()) return `Give the ${s.ask.toLowerCase()} a name.`;
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email ?? '')) return `Give the ${s.ask.toLowerCase()} an email address.`;
                if ((a.password ?? '').length < 8) return `Give the ${s.ask.toLowerCase()} a password of at least 8 characters.`;
            } else if (s.kind !== 'check' && !String(v ?? '').trim()) return `Give a ${s.ask.toLowerCase()}.`;
        }
        if (!addr) return 'Pick an address.';
        if (addr.kind === 'own' && !ownDomain.trim()) return 'Type your domain.';
        return '';
    })();

    const install = async () => {
        setBusy(true);
        const settings = Object.fromEntries(shown.map((s) => [s.key, values[s.key]]));
        const net = addr?.kind === 'way' ? addr.way : 'domain';
        const out = await act<{ id: string, job: string }>('POST', '/gmadmin/apps', {
            storeId: d.app.id, name: name.trim(), nodeId: isHost ? nodeId : undefined, env: {}, folders: {},
            net,
            memory: memory ?? undefined, disk: disk ?? undefined, poolId: picked?.pool ? picked.pool.id : undefined,
            hostOwned: hostMode || undefined,
            recipeId: recipe.id, recipe: { folders: {}, settings },
            ...(addr?.kind === 'host' ? { domainName: { kind: 'host', domainId: addr.domainId, label: addr.label } } : {}),
            ...(addr?.kind === 'own' ? { domainName: { kind: 'own', fqdn: ownDomain.trim() } } : {}),
        });
        setBusy(false);
        if (out?.id) setJob({ job: out.job, id: out.id });
    };

    const left = (what: 'memory' | 'disk') => {
        if (isHost) return '';
        const v = picked ? picked[what] : offer?.pool && offer.pool.limits[what] !== null ? offer.pool.limits[what]! - offer.pool.used[what] : null;
        return v === null ? '' : `${formatMb(Math.max(0, v))} left in ${picked?.pool ? (picked.pool.kind === 'test' ? 'your test pool' : picked.pool.label) : 'your pool'}.`;
    };
    const grid = 'grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]';

    return <>
        <PageHeading title={recipe.name} sub={`A recipe · ${recipe.description.replace(/\.$/, '')}`} />
        {!hostMode && offer?.pool && <PoolCard pool={offer.pool} />}
        {!hostMode && offer?.blocked && <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-4 text-sm" role="alert">{offer.blocked}</div>}
        {sections.map((sec, i) => (
            <Section key={sec.title} title={sec.title}>
                <div className={grid}>
                    {sec.items.map((s) => s.kind === 'admin' ? <AdminFields key={s.key} s={s} app={d.app.name} value={(values[s.key] ?? {}) as any} onChange={(v) => set(s.key, v)} /> : s.kind === 'check' ? null : (
                        <div key={s.key} className="flex flex-col gap-1.5 min-w-0">
                            <label htmlFor={`rs-${s.key}`} className="text-sm font-medium">{s.ask}</label>
                            {s.kind === 'select' ? (
                                <select id={`rs-${s.key}`} className="h-10 rounded-md border bg-background px-3 text-sm" value={String(values[s.key] ?? '')} onChange={(e) => set(s.key, e.target.value)}>
                                    {(s.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                </select>
                            ) : <Input id={`rs-${s.key}`} value={String(values[s.key] ?? '')} maxLength={200} onChange={(e) => set(s.key, e.target.value)} />}
                            {s.hint && <span className="text-xs text-muted-foreground">{s.hint}</span>}
                        </div>
                    ))}
                    {sec.address && (
                        <div className="flex flex-col gap-1.5 min-w-0">
                            <label htmlFor="rs-address" className="text-sm font-medium">Address</label>
                            <select id="rs-address" className="h-10 rounded-md border bg-background px-3 text-sm" value={addrKey}
                                onChange={(e) => e.target.value === '+add' ? navigate('/host/settings') : setAddrKey(e.target.value)}>
                                {addresses.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                                {hostMode && <option value="+add">Add a domain…</option>}
                            </select>
                            {addr?.kind === 'own' && <Input aria-label="Your domain" placeholder={hostMode ? 'example.com' : 'site.example.com'} value={ownDomain} onChange={(e) => setOwnDomain(e.target.value)} />}
                            {addr?.kind === 'own' && <span className="text-xs text-muted-foreground">Point it to this machine at your domain's DNS first; gmAdmin gets the certificate.</span>}
                            {addresses.filter((a) => a.pick.kind === 'host').length > 0 && addr?.kind !== 'own' && <span className="text-xs text-muted-foreground">{hostMode ? 'One of your domains.' : 'On the host\'s domain.'}</span>}
                        </div>
                    )}
                </div>
                {sec.items.filter((s) => s.kind === 'check').map((s) => <CheckRow key={s.key} checked={values[s.key] === true} onChange={(v) => set(s.key, v)} title={s.ask} hint={s.hint} />)}
                {i === sections.length - 1 && recipe.settings.some((s) => s.kind === 'admin') && <p className="text-xs text-muted-foreground m-0">The database, the setup screen and the language are done for you.</p>}
            </Section>
        ))}
        {hostMode && hostOnly.length > 0 && (
            <div className="rounded-xl border border-amber-800 bg-card p-4 flex flex-col gap-2.5">
                <div className="flex gap-2 items-center flex-wrap">
                    <b>Host only</b>
                    <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold bg-[#3b2506] text-amber-300">Only on host servers</span>
                </div>
                {hostOnly.filter((s) => s.kind === 'check').map((s) => <CheckRow key={s.key} checked={values[s.key] === true} onChange={(v) => set(s.key, v)} title={s.ask}
                    hint={s.key === 'main' && addr?.kind === 'host' ? `${addresses.find((a) => a.key === addrKey)?.label} goes to ${d.app.name}; gmAdmin stays on ${location.host}.` : s.hint} />)}
                {recipe.app === 'wordpress' && <p className="text-xs text-muted-foreground m-0">Installs and sets up two plugins: OpenID Connect Generic Client (sign-in, GPL) and gmAdmin's own (roles and accounts).</p>}
            </div>
        )}
        <Section title={hostMode ? 'Server' : 'App'}>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0">
                    <label htmlFor="rs-name" className="text-sm font-medium">Name</label>
                    <Input id="rs-name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
                </div>
                {isHost ? (
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <label htmlFor="rs-node" className="text-sm font-medium">Node</label>
                        <select id="rs-node" className="h-10 rounded-md border bg-background px-3 text-sm" value={nodeId} onChange={(e) => setNodeId(Number(e.target.value))}>
                            {d.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </select>
                    </div>
                ) : <PoolSelect d={pools} value={poolPick} onChange={setPoolPick} id="rs-pool" />}
                <div className="flex flex-col gap-1.5 min-w-0">
                    <span className="text-sm font-medium">RAM</span>
                    <SizeInput value={memory} onChange={setMemory} />
                    {left('memory') && <span className="text-xs text-muted-foreground">{left('memory')}</span>}
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <span className="text-sm font-medium">Storage</span>
                    <SizeInput value={disk} onChange={setDisk} />
                </div>
            </div>
        </Section>
        <div>
            <Button className={hostMode ? 'bg-amber-500 text-black hover:bg-amber-400' : ''} disabled={busy || !name.trim() || !!missing} onClick={install}>
                {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install
            </Button>
            {missing && <div className="text-xs text-amber-300 mt-2">{missing}</div>}
        </div>
        {!hostMode && recipe.hasHostOnly && <p className="text-xs text-muted-foreground m-0">The same recipe as the host's, without its host-only part.</p>}
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Installing ${name || recipe.name}`}
            onClose={() => { const id = job?.id; setJob(null); if (id) navigate(hostMode ? '/host/servers' : `/app/${id}`); }} />
    </>;
}

function AdminFields({ s, app, value, onChange }: { s: RecipeSetting, app: string, value: { name: string, email: string, password: string }, onChange: (v: { name: string, email: string, password: string }) => void }) {
    return <>
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={`rs-${s.key}-n`} className="text-sm font-medium">{app} admin name</label>
            <Input id={`rs-${s.key}-n`} value={value.name ?? ''} autoComplete="off" onChange={(e) => onChange({ ...value, name: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={`rs-${s.key}-e`} className="text-sm font-medium">Admin email</label>
            <Input id={`rs-${s.key}-e`} type="email" value={value.email ?? ''} onChange={(e) => onChange({ ...value, email: e.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={`rs-${s.key}-p`} className="text-sm font-medium">Password</label>
            <Input id={`rs-${s.key}-p`} type="password" autoComplete="new-password" value={value.password ?? ''} onChange={(e) => onChange({ ...value, password: e.target.value })} />
            <span className="text-xs text-muted-foreground">For logging in to {app} itself.</span>
        </div>
    </>;
}
