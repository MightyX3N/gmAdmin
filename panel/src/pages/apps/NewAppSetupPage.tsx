import { useEffect, useState } from 'react';
import { useParams } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ChevronLeftIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section } from '@/components/gm/bits';
import { CheckRow, RadioCard, num, PERIODS, type Period } from '@/pages/billing/bits';
import PlanPicker, { choiceCost, choiceName, type PlanChoice, type PlansOffer } from '@/pages/billing/PlanPicker';
import { act, useApi } from '@/pages/hosting/api';
import FolderPicker, { pickedText, useFolderRoots, type Picked } from './FolderPicker';
import JobDialog from './JobDialog';
import { reachText } from './appsApi';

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
 * Add server → Apps → an app: its name and machine, its settings, its folders on the NAS (the host), how it is
 * reached, and a plan (accounts, when plans are in use)
 */
export default function NewAppSetupPage() {
    const { sid } = useParams<{ sid: string }>();
    const [nodeId, setNodeId] = useState<number | null>(null);
    const swr = useApi<StoreAppResp>(`/gmadmin/store/${encodeURIComponent(sid ?? '')}${nodeId ? `?node=${nodeId}` : ''}`, { keepPreviousData: true, revalidateOnFocus: false });
    const acc = useApi<AccountResp>('/gmadmin/account');
    const d = swr.data;
    const isHost = !!d?.isHost;
    const usePlans = !acc.data?.isFullAdmin && !!acc.data?.plansInUse;
    const offerSwr = useApi<PlansOffer>(usePlans ? '/gmadmin/plans' : null);
    const offer = offerSwr.data;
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
    const [busy, setBusy] = useState(false);
    const [job, setJob] = useState<{ job: string, id: string } | null>(null);

    useEffect(() => {
        if (!d) return;
        setName((n) => n || d.app.name);
        setGpu((g) => g || (isHost && d.gpuAvailable && /media|photo|video|stream/i.test(d.app.categories.join(' '))));
        setEnv((e) => Object.keys(e).length ? e : Object.fromEntries(d.app.form.filter((f) => f.type !== 'random').map((f) => [f.env_variable, f.default === undefined ? '' : String(f.default)])));
        if (!nodeId) setNodeId(d.node.id);
    }, [d?.app.id]);
    useEffect(() => {
        if (!offer) return;
        const offered = PERIODS.filter((p) => offer.plans.some((pl) => pl.prices[p] !== undefined));
        if (offered.length && !offered.includes(period)) setPeriod(offered.includes('month') ? 'month' : offered[0]);
    }, [offer]);

    if (!d) return swr.error
        ? <div className="rounded-xl border bg-card p-6 text-sm">{(swr.error as Error).message}</div>
        : <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;

    const fields = d.app.form.filter((f) => f.type !== 'random');
    const nodeName = d.nodes.find((n) => n.id === nodeId)?.name ?? d.node.name;
    const cost = offer ? choiceCost(offer, choice, period) : 0;
    const missing = d.app.form.find((f) => f.required && f.type !== 'random' && !(env[f.env_variable] ?? '').trim());
    const install = async () => {
        setBusy(true);
        const planPart = !usePlans || !choice ? {}
            : choice.kind === 'sub' ? { subscriptionId: choice.id }
                : choice.kind === 'free' ? { planId: offer?.free?.planId, period: 'free' }
                    : { planId: choice.planId, period };
        const out = await act<{ id: string, job: string }>('POST', '/gmadmin/apps', {
            storeId: d.app.id, name: name.trim(), nodeId: nodeId ?? undefined, env, folders: isHost ? folders : {}, gpu: isHost && gpu,
            net: way, domain: domain.trim(), ...planPart,
        });
        setBusy(false);
        if (out?.id) setJob({ job: out.job, id: out.id });
    };

    return <>
        <a href="/servers/new?tab=apps" onClick={(e) => { e.preventDefault(); navigate('/servers/new?tab=apps'); }} className="text-sm text-muted-foreground inline-flex gap-1.5 items-center w-fit hover:text-foreground">
            <ChevronLeftIcon className="size-[15px]" />Add server
        </a>
        <PageHeading title={d.app.name} sub={[d.app.categories.map(cap).join(', '), d.app.verified ? 'Verified' : '', 'set it up'].filter(Boolean).join(' · ')} />
        {d.app.shortDesc && <p className="text-sm text-muted-foreground m-0 -mt-2">{d.app.shortDesc}</p>}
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
        {isHost && d.app.folders.length > 0 && (
            <div className="flex flex-wrap gap-5 items-start">
                <div className="flex-[2_1_420px] min-w-0">
                    <Section title="Folders on your NAS">
                        <div className="flex flex-col gap-2.5">
                            {d.app.folders.map((f) => (
                                <div key={f.key} className="flex gap-2.5 items-center flex-wrap p-3 border rounded-[10px]">
                                    <span className="text-sm flex-1 min-w-[200px]"><b>{f.label}</b><br /><span className="text-xs text-muted-foreground">{f.hint || 'Optional'}</span></span>
                                    <code className="[overflow-wrap:anywhere]">{folders[f.key] ? pickedText(folders[f.key], roots.data) : 'Not picked'}</code>
                                    <Button variant="outline" onClick={() => setPicking(f.key)}>Pick a folder</Button>
                                </div>
                            ))}
                        </div>
                        <p className="text-xs text-muted-foreground m-0">Big files stay on the NAS; the app's own data (settings, database) stays on this machine's SSD. Not picked: a folder of its own on this machine.</p>
                    </Section>
                </div>
                {picking && (
                    <div className="flex-[1_1_260px] min-w-0">
                        <FolderPicker node={nodeId} start={folders[picking]} onPick={(p) => { setFolders({ ...folders, [picking]: p }); setPicking(null); }} onCancel={() => setPicking(null)} />
                    </div>
                )}
            </div>
        )}
        <Section title="Reached from">
            <div className="flex flex-col gap-2">
                <RadioCard name="r" checked={way === 'home'} onChange={() => setWay('home')} title="Only at home" hint={d.lan ? 'Its own address on your home network.' : 'This machine\'s address at home and a port.'} />
                <RadioCard name="r" checked={way === 'playit'} onChange={() => setWay('playit')} title="playit.gg" hint={d.playitLinked ? 'From anywhere, no router setup.' : 'From anywhere, no router setup. The host connects playit.gg first, under Sharing online.'} />
                <RadioCard name="r" checked={way === 'forward'} onChange={() => setWay('forward')} title="Port forwarding" hint="From anywhere, your router is asked by UPnP." />
                <RadioCard name="r" checked={way === 'domain'} onChange={() => setWay('domain')} title="A web address with HTTPS" hint="Your own domain." />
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
                {usePlans && offer && choice && <> · {choiceName(offer, choice)}: {choice.kind === 'new' ? `${num(cost)} ${offer.name} now` : choice.kind === 'free' ? 'free' : 'already paid'}</>}
                {missing && <><br /><span className="text-xs text-amber-300">Fill in "{missing.label}" first.</span></>}
            </div>
            <Button disabled={busy || !name.trim() || !!missing || (usePlans && !choice) || (way === 'domain' && !domain.trim())} onClick={install}>
                {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Install
            </Button>
        </div>
        <JobDialog appId={job?.id ?? ''} jobId={job?.job ?? null} title={`Installing ${name || d.app.name}`}
            onClose={() => { const id = job?.id; setJob(null); if (id) navigate(`/app/${id}`); }} />
    </>;
}
