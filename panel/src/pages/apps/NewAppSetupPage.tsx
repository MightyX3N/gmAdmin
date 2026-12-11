import { RecipeFolders, type SlotPick } from '@/pages/hosting/RecipeFolders';
import { useEffect, useState } from 'react';
import { useParams, useSearch } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard } from '@/pages/billing/bits';
import { PoolCard } from '@/pages/billing/PoolCard';
import type { PoolOffer } from '@/pages/hosting/NewServerPage';
import { act, formatMb, useApi } from '@/pages/hosting/api';
import { SizeInput } from '@/pages/hosting/bits';
import { leftIn, PoolSelect, usePools } from '@/pages/billing/Pools';
import HostHelpers, { type Helper } from '@/pages/host/HostHelpers';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from './FolderPicker';
import JobDialog from './JobDialog';
import RecipeSetup from './RecipeSetup';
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
    /** what a new one starts with: what apps of its kind used here (measured), else what the host set */
    startSize?: { memory: number, disk: number, measured: number | null };
    /** names on the host's domains this person may use, and their own name */
    domains?: { id: number, domain: string, base: string }[];
    me?: string;
};
type AccountResp = { isFullAdmin?: boolean };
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
 * reached (accounts: from their pool, on a node class they have)
 */
export default function NewAppSetupPage() {
    const { sid } = useParams<{ sid: string }>();
    //an app recipe ("Jellyfin with your media"): its folders and first-time setup on top of the app
    const search = new URLSearchParams(useSearch());
    const recipeId = search.get('recipe');
    //Add a host server: the host's own app, in no pool
    const hostParam = search.get('host') === '1';
    const [helpers, setHelpers] = useState<Helper[]>([]);
    const readySwr = useApi<ReadyApps>(recipeId ? '/gmadmin/ready-apps' : null);
    const recipe = recipeId ? readySwr.data?.recipes.find((r) => r.id === recipeId) : undefined;
    const [picks, setPicks] = useState<Record<string, SlotPick>>({});
    const [nodeId, setNodeId] = useState<number | null>(null);
    const swr = useApi<StoreAppResp>(`/gmadmin/store/${encodeURIComponent(sid ?? '')}${nodeId ? `?node=${nodeId}` : ''}`, { keepPreviousData: true, revalidateOnFocus: false });
    const acc = useApi<AccountResp>('/gmadmin/account');
    const d = swr.data;
    const isHost = !!d?.isHost;
    const hostMode = isHost && hostParam;
    //accounts: the pool it is made from, and the node classes it can go on
    const offer = useApi<PoolOffer>(acc.data && !acc.data.isFullAdmin ? '/gmadmin/plans' : null).data;
    const [classId, setClassId] = useState<number | ''>('');
    //its size, and the pool it comes out of
    const poolsSwr = usePools();
    const pools = acc.data && !acc.data.isFullAdmin ? poolsSwr.data : undefined;
    const [poolPick, setPoolPick] = useState('main');
    const picked = leftIn(pools, poolPick);
    const [memory, setMemory] = useState<number | null>(null);
    const [disk, setDisk] = useState<number | null>(null);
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
        if (d.startSize) {
            setMemory((m) => m ?? d.startSize!.memory);
            setDisk((x) => x ?? d.startSize!.disk);
        }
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

    if (recipeId && readySwr.data && !recipe) return <div className="rounded-xl border bg-card p-6 text-sm">That recipe isn't here any more.</div>;
    if (!d || (recipeId && !recipe)) return swr.error
        ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;

    const fields = d.app.form.filter((f) => f.type !== 'random');
    const nodeName = d.nodes.find((n) => n.id === nodeId)?.name ?? d.node.name;
    const missing = d.app.form.find((f) => f.required && f.type !== 'random' && !(env[f.env_variable] ?? '').trim());
    const clashes = d.clashes ?? [];
    const recipeKeys = new Set(recipe?.folders.map((f) => f.key) ?? []);
    const rootLabel = (id: string) => roots.data?.find((r) => r.id === id)?.label.replace(/ \(network folder\)$/, '') ?? id;
    const recipeMissing = recipe && (recipe.folders.some((f) => !media[f.key])
        ? 'Pick the folder for your media first.'
        : recipe.setup && (!admin.name.trim() || admin.password.length < 4) ? 'Give Jellyfin\'s admin a name and a password (at least 4 characters).' : '');
    const install = async () => {
        setBusy(true);
        const out = await act<{ id: string, job: string }>('POST', '/gmadmin/apps', {
            storeId: d.app.id, name: name.trim(), nodeId: nodeId ?? undefined, env, folders: isHost ? folders : {}, gpu: isHost && gpu,
            net: way, domain: domain.trim(), ports, classId: classId || undefined,
            memory: memory ?? undefined, disk: disk ?? undefined, poolId: picked?.pool ? picked.pool.id : undefined,
            hostOwned: hostMode || undefined, helpers: hostMode ? helpers : undefined,
            ...(recipe ? {
                recipeId: recipe.id, slotFolders: picks,
                recipe: { folders: Object.fromEntries(recipe.folders.map((f) => [f.key, { root: media[f.key], path: '' }])), admin: recipe.setup ? admin : undefined },
            } : {}),
        });
        setBusy(false);
        if (out?.id) setJob({ job: out.job, id: out.id });
    };

    const back = (
        <a href={hostMode ? '/servers/new?tab=apps&host=1' : '/servers/new?tab=apps'} onClick={(e) => { e.preventDefault(); navigate(hostMode ? '/servers/new?tab=apps&host=1' : '/servers/new?tab=apps'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />{hostMode ? 'Add a host server' : 'Add server'}
        </a>
    );
    //a recipe that asks its own settings (WordPress): its own page
    if (recipe?.settings?.length) return <>{back}<RecipeSetup recipe={recipe} d={d} hostMode={hostMode} isHost={isHost} offer={offer} pools={pools} /></>;

    return <>
        <a href={hostMode ? '/servers/new?tab=apps&host=1' : '/servers/new?tab=apps'} onClick={(e) => { e.preventDefault(); navigate(hostMode ? '/servers/new?tab=apps&host=1' : '/servers/new?tab=apps'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />{hostMode ? 'Add a host server' : 'Add server'}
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
        {offer?.pool && <PoolCard pool={offer.pool} />}
        {offer?.blocked && <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-4 text-sm" role="alert">{offer.blocked}</div>}
        <Section title="App">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="na-name" className="text-sm font-medium">Name</label>
                    <Input id="na-name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
                </div>
                {isHost ? (
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="na-node" className="text-sm font-medium">Node</label>
                        <select id="na-node" className="h-10 rounded-md border bg-background px-3 text-sm" value={nodeId ?? ''} onChange={(e) => setNodeId(Number(e.target.value))}>
                            {d.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </select>
                    </div>
                ) : null}
                <PoolSelect d={pools} value={poolPick} onChange={setPoolPick} id="na-pool" />
                {!isHost && offer && offer.classes.length > 1 && !picked?.pool?.classId ? (
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="na-class" className="text-sm font-medium">Nodes</label>
                        <select id="na-class" className="h-10 rounded-md border bg-background px-3 text-sm" value={classId || offer.classes[0].id} onChange={(e) => setClassId(Number(e.target.value))}>
                            {offer.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                    </div>
                ) : null}
            </div>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5 min-w-0">
                    <span className="text-sm font-medium">RAM</span>
                    <SizeInput value={memory} onChange={setMemory} />
                    <span className="text-xs text-muted-foreground">{d.startSize?.measured ? `${d.app.name} used about ${formatMb(d.startSize.measured)} here. ` : ''}{!isHost && (picked ? picked.memory : offer?.pool && offer.pool.limits.memory !== null ? offer.pool.limits.memory - offer.pool.used.memory : null) !== null
                        ? `${formatMb(Math.max(0, (picked ? picked.memory : offer!.pool!.limits.memory! - offer!.pool!.used.memory)!))} left in ${picked?.pool ? (picked.pool.kind === 'test' ? 'your test pool' : picked.pool.label) : 'your pool'}.` : ''}</span>
                </div>
                <div className="flex flex-col gap-1.5 min-w-0">
                    <span className="text-sm font-medium">Storage</span>
                    <SizeInput value={disk} onChange={setDisk} />
                    <span className="text-xs text-muted-foreground">{!isHost && (picked ? picked.disk : offer?.pool && offer.pool.limits.disk !== null ? offer.pool.limits.disk - offer.pool.used.disk : null) !== null
                        ? `${formatMb(Math.max(0, (picked ? picked.disk : offer!.pool!.limits.disk! - offer!.pool!.used.disk)!))} left.` : ''}</span>
                </div>
            </div>
            <p className="text-xs text-muted-foreground m-0">Apps always run, so their RAM counts all the time.{picked?.pool?.endsAt ? ` Made in ${picked.pool.kind === 'test' ? 'the test pool' : `"${picked.pool.label}"`}: deleted when it ends, unless you move it to your pool first.` : ''}</p>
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
        {hostMode && <HostHelpers value={helpers} onChange={setHelpers} />}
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
        <div className="rounded-xl border bg-card p-4 flex gap-4 items-center flex-wrap">
            <div className="flex-1 min-w-[220px] text-sm">
                <b>{name || d.app.name}</b> · {d.app.name}{d.app.version ? ` ${d.app.version}` : ''} · {isHost ? nodeName : offer?.classes.find((c) => c.id === (classId || offer.classes[0]?.id))?.name ?? nodeName} · {reachText(way)}
                {missing && <><br /><span className="text-xs text-amber-300">Fill in "{missing.label}" first.</span></>}
                {recipeMissing && <><br /><span className="text-xs text-amber-300">{recipeMissing}</span></>}
            </div>
            <Button disabled={busy || !name.trim() || !!missing || !!recipeMissing || portsLeftTaken(clashes, ports) || (way === 'domain' && !domain.trim())} onClick={install}>
                {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install
            </Button>
        </div>
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Installing ${name || d.app.name}`}
            onClose={() => { const id = job?.id; setJob(null); if (id) navigate(hostMode ? '/host/servers' : `/app/${id}`); }} />
    </>;
}
