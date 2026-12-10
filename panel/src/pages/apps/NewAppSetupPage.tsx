import { RecipeFolders, type SlotPick } from '@/pages/hosting/RecipeFolders';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearch } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard, num, PERIODS, type Period } from '@/pages/billing/bits';
import PlanPicker, { choiceCost, choiceName, limitOffer, type PlanChoice, type PlansOffer } from '@/pages/billing/PlanPicker';
import { act, useApi } from '@/pages/hosting/api';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from './FolderPicker';
import JobDialog from './JobDialog';
import { reachText } from './appsApi';
import { PortClashes, portsLeftTaken, type PortClash, type ReadyApps } from './HostAppsPage';
import { firstAppWay, type Ways } from '@/pages/address/bits';

type FormField = {
    type: string, label: string, hint?: string, placeholder?: string, default?: unknown, required?: boolean, env_variable: string,
    options?: { label: string, value: unknown }[],
};
type StoreAppResp = {
    app: {
        id: string, name: string, shortDesc: string, description: string, categories: string[], version: string, verified: boolean,
        noGui: boolean, form: FormField[], folders: { key: string, label: string, hint: string }[], catalog: string,
    };
    gpuAvailable: boolean;
    lan: boolean;
    playitLinked: boolean;
    node: { id: number, name: string };
    nodes: { id: number, name: string, groupId: number | null }[];
    isHost: boolean;
    clashes?: PortClash[];
    ways?: Ways;
};
type AccountResp = { isFullAdmin?: boolean, plansInUse?: boolean };
type Way = 'home' | 'playit' | 'forward' | 'domain';

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** One setting the app asks for when it is installed */
function FormInput({ f, value, onChange }: { f: FormField, value: string, onChange: (v: string) => void }) {
    const id = `env-${f.env_variable}`;
    if (f.type === 'boolean') return <CheckRow checked={value === 'true'} onChange={(v) => onChange(v ? 'true' : 'false')} title={f.label} hint={f.hint} />;
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{f.label}{f.required ? '' : ' (optional)'}</label>
            {f.options?.length ? (
                <select id={id} className="h-10 rounded-md border bg-background px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
                    {!f.required && <option value="">—</option>}
                    {f.options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
                </select>
            ) : (
                <Input id={id} type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'}
                    placeholder={f.placeholder ?? (f.type === 'random' ? 'Made for you when left empty' : '')} value={value} onChange={(e) => onChange(e.target.value)} />
            )}
            {f.hint && <span className="text-xs text-muted-foreground">{f.hint}</span>}
        </div>
    );
}

/**
 * Add server → Apps → an app: its name and machine, its settings, its network folders (the host), how it is
 * reached, and a plan (accounts, when plans are in use)
 */
export default function NewAppSetupPage() {
    const { sid } = useParams<{ sid: string }>();
    //an app recipe ("Jellyfin with your media"): its folders and first-time setup on top of the app
    const recipeId = new URLSearchParams(useSearch()).get('recipe');
    const readySwr = useApi<ReadyApps>(recipeId ? '/gmadmin/ready-apps' : null);
    const recipe = recipeId ? readySwr.data?.recipes.find((r) => r.id === recipeId) : undefined;
    const [picks, setPicks] = useState<Record<string, SlotPick>>({});
    const [nodeId, setNodeId] = useState<number | null>(null);
    const swr = useApi<StoreAppResp>(`/gmadmin/store/${encodeURIComponent(sid ?? '')}${nodeId ? `?node=${nodeId}` : ''}`, { keepPreviousData: true, revalidateOnFocus: false });
    const acc = useApi<AccountResp>('/gmadmin/account');
    const d = swr.data;
    const isHost = !!d?.isHost;
    const usePlans = !acc.data?.isFullAdmin && !!acc.data?.plansInUse;
    const offerSwr = useApi<PlansOffer>(usePlans ? '/gmadmin/plans' : null);
    //a recipe for some plans only: only those are offered with it
    const offer = useMemo(() => offerSwr.data && limitOffer(offerSwr.data, recipe?.plans), [offerSwr.data, recipe?.id]);
    const [period, setPeriod] = useState<Period>('month');
    const [choice, setChoice] = useState<PlanChoice | null>(null);
    const roots = useFolderRoots(d?.node.id);
    const [name, setName] = useState('');
    const [gpu, setGpu] = useState(false);
    const [env, setEnv] = useState<Record<string, string>>({});
    const [folders, setFolders] = useState<Record<string, Picked>>({});
    const [picking, setPicking] = useState<string | null>(null);
    const [way, setWay] = useState<Way>('home');
    const [domain, setDomain] = useState('');
    const [media, setMedia] = useState<Record<string, string>>({});
    const [admin, setAdmin] = useState({ name: '', password: '' });
    const [ports, setPorts] = useState<Record<string, number>>({});
    const [busy, setBusy] = useState(false);
    const [job, setJob] = useState<{ job: string, id: string } | null>(null);

    useEffect(() => {
        if (!d) return;
        setName((n) => n || d.app.name);
        setGpu((g) => g || (isHost && d.gpuAvailable && /media|photo|video|stream/i.test(d.app.categories.join(' '))));
        setEnv((e) => Object.keys(e).length ? e : Object.fromEntries(d.app.form.filter((f) => f.type !== 'random').map((f) => [f.env_variable, f.default === undefined ? '' : String(f.default)])));
        if (!nodeId) setNodeId(d.node.id);
        setWay((w) => d.ways && !d.ways[({ home: 'local', playit: 'playit', forward: 'forward', domain: 'https' } as const)[w]] ? firstAppWay(d.ways) : w);
    }, [d?.app.id, JSON.stringify(d?.ways)]);
    useEffect(() => {
        setPorts(Object.fromEntries((d?.clashes ?? []).map((c) => [`${c.port}/${c.proto}`, c.free])));
    }, [JSON.stringify(d?.clashes ?? [])]);
    //the recipe's folders: a network folder first (else this machine)
    useEffect(() => {
        if (!recipe || !roots.data) return;
        const first = roots.data.find((r) => r.id.startsWith('nas:') && r.connected) ?? roots.data[0];
        setMedia((m) => Object.fromEntries(recipe.folders.map((f) => [f.key, m[f.key] || first?.id || ''])));
    }, [recipe?.id, roots.data]);
    useEffect(() => {
        if (!offer) return;
        const offered = PERIODS.filter((p) => offer.plans.some((pl) => pl.prices[p] !== undefined));
        if (offered.length && !offered.includes(period)) setPeriod(offered.includes('month') ? 'month' : offered[0]);
        //the account's own pool comes first; a choice the recipe doesn't allow is dropped
        if (choice?.kind === 'pool' && !offer.pool) setChoice(null);
        else if (offer.pool && !choice) setChoice({ kind: 'pool' });
    }, [offer]);

    if (recipeId && readySwr.data && !recipe) return <div className="rounded-xl border bg-card p-6 text-sm">That recipe isn't here any more.</div>;
    if (!d || (recipeId && !recipe)) return swr.error
        ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;

    const fields = d.app.form.filter((f) => f.type !== 'random');
    const nodeName = d.nodes.find((n) => n.id === nodeId)?.name ?? d.node.name;
    const cost = offer ? choiceCost(offer, choice, period) : 0;
    const missing = d.app.form.find((f) => f.required && f.type !== 'random' && !(env[f.env_variable] ?? '').trim());
    const clashes = d.clashes ?? [];
    const recipeKeys = new Set(recipe?.folders.map((f) => f.key) ?? []);
    const rootLabel = (id: string) => roots.data?.find((r) => r.id === id)?.label.replace(/ \(network folder\)$/, '') ?? id;
    const recipeMissing = recipe && (recipe.folders.some((f) => !media[f.key])
        ? 'Pick the folder for your media first.'
        : recipe.setup && (!admin.name.trim() || admin.password.length < 4) ? 'Give Jellyfin\'s admin a name and a password (at least 4 characters).' : '');
    const install = async () => {
        setBusy(true);
        const planPart = !usePlans || !choice ? {}
            : choice.kind === 'pool' ? { pool: true }
            : choice.kind === 'sub' ? { subscriptionId: choice.id }
                : choice.kind === 'free' ? { planId: offer?.free?.planId, period: 'free' }
                    : { planId: choice.planId, period };
        const out = await act<{ id: string, job: string }>('POST', '/gmadmin/apps', {
            storeId: d.app.id, name: name.trim(), nodeId: nodeId ?? undefined, env, folders: isHost ? folders : {}, gpu: isHost && gpu,
            net: way, domain: domain.trim(), ports, ...planPart,
            ...(recipe ? {
                recipeId: recipe.id, slotFolders: picks,
                recipe: { folders: Object.fromEntries(recipe.folders.map((f) => [f.key, { root: media[f.key], path: '' }])), admin: recipe.setup ? admin : undefined },
            } : {}),
        });
        setBusy(false);
        if (out?.id) setJob({ job: out.job, id: out.id });
    };

    return <>
        <a href="/servers/new?tab=apps" onClick={(e) => { e.preventDefault(); navigate('/servers/new?tab=apps'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />Add server
        </a>
        {recipe ? <>
            <PageHeading title={recipe.name} sub={`A recipe · ${d.app.name} from the ${cap(d.app.catalog === 'casaos' ? 'CasaOS' : d.app.catalog === 'runtipi' ? 'Runtipi' : d.app.catalog)} store, set up`} />
            {recipe.folders.map((f) => (
                <Section key={f.key} title="Your media">
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))]">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={`rm-${f.key}`} className="text-sm font-medium">{f.ask}</label>
                            <select id={`rm-${f.key}`} className="h-10 rounded-md border bg-background px-3 text-sm" value={media[f.key] ?? ''}
                                onChange={(e) => e.target.value === '+add' ? navigate('/host/storage') : setMedia({ ...media, [f.key]: e.target.value })}>
                                {(roots.data ?? []).filter((r) => r.id.startsWith('nas:')).map((r) => <option key={r.id} value={r.id} disabled={!r.connected}>{rootLabel(r.id)}{r.connected ? '' : ' (not connected)'}</option>)}
                                {(roots.data ?? []).filter((r) => !r.id.startsWith('nas:')).map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                                <option value="+add">Add a network folder…</option>
                            </select>
                        </div>
                    </div>
                    <div className="text-sm">Made in it if missing, and given to {d.app.name}: {f.make.map((m, i) => <span key={m}>{i > 0 && ' · '}<code>{rootLabel(media[f.key] ?? '')} / {m}</code></span>)}</div>
                    <p className="text-xs text-muted-foreground m-0">Folders already there are used as they are; nothing in them is moved or deleted.</p>
                </Section>
            ))}
            {recipe.slots.length > 0 && (
                <RecipeFolders slots={recipe.slots} fixed={recipe.fixed} forApp isHost={isHost} who={d.app.name} value={picks} onChange={setPicks} />
            )}
            {recipe.setup?.kind === 'jellyfin' && (
                <Section title={d.app.name}>
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="rj-name" className="text-sm font-medium">Jellyfin admin name</label>
                            <Input id="rj-name" value={admin.name} autoComplete="off" onChange={(e) => setAdmin({ ...admin, name: e.target.value })} />
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="rj-pw" className="text-sm font-medium">Password</label>
                            <Input id="rj-pw" type="password" autoComplete="new-password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} />
                            <span className="text-xs text-muted-foreground">For logging in to Jellyfin itself.</span>
                        </div>
                    </div>
                    <div className="text-sm">Jellyfin's first-time setup is done for you: the admin, the language, and the libraries {recipe.setup.libraries.join(', ').replace(/, ([^,]*)$/, ' and $1')}.</div>
                </Section>
            )}
        </> : <>
            <PageHeading title={d.app.name} sub={[d.app.categories.map(cap).join(', '), d.app.verified ? 'Verified' : '', 'set it up'].filter(Boolean).join(' · ')} />
            {d.app.shortDesc && <p className="text-sm text-muted-foreground m-0 -mt-2">{d.app.shortDesc}</p>}
        </>}
        <Section title="App">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="na-name" className="text-sm font-medium">Name</label>
                    <Input id="na-name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="na-node" className="text-sm font-medium">Node</label>
                    <select id="na-node" className="h-10 rounded-md border bg-background px-3 text-sm" value={nodeId ?? ''} onChange={(e) => setNodeId(Number(e.target.value))}>
                        {d.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                    </select>
                </div>
            </div>
            {isHost && d.gpuAvailable && (
                <CheckRow checked={gpu} onChange={setGpu} title="Use the GPU" hint="For transcoding and other work the graphics chip does faster." />
            )}
        </Section>
        {fields.length > 0 && (
            <Section title="Its settings">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]">
                    {fields.map((f) => <FormInput key={f.env_variable} f={f} value={env[f.env_variable] ?? ''} onChange={(v) => setEnv({ ...env, [f.env_variable]: v })} />)}
                </div>
            </Section>
        )}
        {isHost && d.app.folders.filter((f) => !recipeKeys.has(f.key)).length > 0 && (
            <div className="flex flex-wrap gap-5 items-start">
                <div className="flex-[2_1_420px] min-w-0">
                    <Section title="Network folders">
                        <div className="flex flex-col gap-2.5">
                            {d.app.folders.filter((f) => !recipeKeys.has(f.key)).map((f) => (
                                <div key={f.key} className="flex gap-2.5 items-center flex-wrap p-3 border rounded-[10px]">
                                    <span className="text-sm flex-1 min-w-[200px]"><b>{f.label}</b><br /><span className="text-xs text-muted-foreground">{f.hint || 'Optional'}</span></span>
                                    <code className="[overflow-wrap:anywhere]">{folders[f.key] ? pickedText(folders[f.key], roots.data) : 'Not picked'}</code>
                                    <Button variant="outline" onClick={() => setPicking(f.key)}>Pick a folder</Button>
                                </div>
                            ))}
                        </div>
                        <p className="text-xs text-muted-foreground m-0">Big files stay in network folders; the app's own data (settings, database) stays on this machine's SSD. Not picked: a folder of its own on this machine.</p>
                    </Section>
                </div>
                {picking && (
                    <div className="flex-[1_1_260px] min-w-0">
                        <FolderPicker node={nodeId} start={folders[picking]} onPick={(p) => { setFolders({ ...folders, [picking]: p }); setPicking(null); }} onCancel={() => setPicking(null)} />
                    </div>
                )}
            </div>
        )}
        <PortClashes clashes={clashes} ports={ports} onChange={setPorts} note={false} />
        <Section title="Reached from">
            <div className="flex flex-col gap-2">
                {(d.ways)?.local !== false && <RadioCard name="r" checked={way === 'home'} onChange={() => setWay('home')} title="Local network" hint={d.lan ? 'Its own address on the local network.' : 'This machine\'s address on the local network and a port.'} />}
                {(d.ways)?.playit !== false && <RadioCard name="r" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={d.playitLinked ? 'From anywhere, no router setup.' : 'From anywhere, no router setup. The host connects playit.gg first, under Sharing online.'} />}
                {(d.ways)?.forward !== false && <RadioCard name="r" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding" hint="From anywhere, your router is asked by UPnP." />}
                {(d.ways)?.https !== false && <RadioCard name="r" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS" hint="Your own domain." />}
                {way === 'domain' && (
                    <div className="flex flex-col gap-1.5 max-w-[420px] pl-1">
                        <label htmlFor="na-domain" className="text-sm font-medium">Web address</label>
                        <Input id="na-domain" placeholder={`${d.app.id}.example.com`} value={domain} onChange={(e) => setDomain(e.target.value)} />
                        <span className="text-xs text-muted-foreground">Point it to this machine at your domain's DNS; gmAdmin gets the certificate.</span>
                    </div>
                )}
            </div>
        </Section>
        {usePlans && (
            <Section title="Plan">
                {!offer ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
                    : <PlanPicker offer={offer} gameId="app" period={period} setPeriod={setPeriod} choice={choice} setChoice={setChoice} />}
            </Section>
        )}
        <div className="rounded-xl border bg-card p-4 flex gap-4 items-center flex-wrap">
            <div className="flex-1 min-w-[220px] text-sm">
                <b>{name || d.app.name}</b> · {d.app.name}{d.app.version ? ` ${d.app.version}` : ''} · {nodeName} · {reachText(way)}
                {usePlans && offer && choice && <> · {choiceName(offer, choice)}: {choice.kind === 'new' ? `${num(cost)} ${offer.name} now` : choice.kind === 'free' ? 'free' : choice.kind === 'pool' ? 'no credits' : 'already paid'}</>}
                {missing && <><br /><span className="text-xs text-amber-300">Fill in "{missing.label}" first.</span></>}
                {recipeMissing && <><br /><span className="text-xs text-amber-300">{recipeMissing}</span></>}
            </div>
            <Button disabled={busy || !name.trim() || !!missing || !!recipeMissing || portsLeftTaken(clashes, ports) || (usePlans && !choice) || (way === 'domain' && !domain.trim())} onClick={install}>
                {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install
            </Button>
        </div>
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Installing ${name || d.app.name}`}
            onClose={() => { const id = job?.id; setJob(null); if (id) navigate(`/app/${id}`); }} />
    </>;
}
