import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PageHeading, Section, StackTable, Tag } from '@/components/gm/bits';
import { act, api, formatMb, useApi } from '@/pages/hosting/api';
import { CheckRow, RadioCard, SelectField, num } from '@/pages/billing/bits';

type Settings = {
    provider: string, url: string, model: string, who: 'off' | 'host' | 'everyone', canChange: boolean, canRead: boolean,
    free: number, cost: number, whenShort: 'stop' | 'allow',
};
type PlanA = { id: number, name: string, set: boolean, included: boolean, free: number | null, cost: number };
type OllamaJob = { state: 'running' | 'done' | 'failed', step: string, pct?: number, model?: string, note?: string, error?: string };
type OllamaResp = { job: OllamaJob | null, freeMb: number | null , pick?: { model: string, passed: number, total: number, words: number, others: { model: string, passed: number }[] } | null };
type Resp = {
    settings: Settings, hasKey: boolean, providers: { id: string, name: string, url: string, needsKey: boolean }[],
    plans: PlanA[], stats: { questions: number, changes: number, usd: number, unpriced: number, cost: { amount: number, currency: string } | null }, creditsName: string,
};

/** A labelled number box */
function NumField({ id, label, value, onChange }: { id: string, label: string, value: string, onChange: (v: string) => void }) {
    return (
        <div className="flex flex-col gap-1.5 min-w-0">
            <label htmlFor={id} className="text-sm font-medium">{label}</label>
            <Input id={id} inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} />
        </div>
    );
}

/** What one plan gives of the assistant */
function PlanDialog({ plan, creditsName, onClose }: { plan: PlanA | null, creditsName: string, onClose: (saved: boolean) => void }) {
    const [inc, setInc] = useState(true);
    const [unlimited, setUnlimited] = useState(false);
    const [free, setFree] = useState('0');
    const [cost, setCost] = useState('0');
    useEffect(() => {
        if (!plan) return;
        setInc(plan.included);
        setUnlimited(plan.free === null);
        setFree(String(plan.free ?? 0));
        setCost(String(plan.cost));
    }, [plan]);
    const save = async () => {
        if (!plan) return;
        const ok = await act('PUT', `/gmadmin/assistant/plans/${plan.id}`, { included: inc, free: unlimited ? null : Number(free || 0), cost: Number(cost || 0) }, 'Saved.');
        if (ok) onClose(true);
    };
    return (
        <Dialog open={!!plan} onOpenChange={(o) => { if (!o) onClose(false); }}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{plan?.name}: the assistant</DialogTitle>
                    <DialogDescription>Accounts with this plan get this. With more plans, the best one counts.</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <CheckRow checked={inc} onChange={setInc} title="Included" />
                    <CheckRow checked={unlimited} onChange={setUnlimited} title="Unlimited questions" disabled={!inc} />
                    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))]">
                        <NumField id="pa-free" label="Free questions a day" value={unlimited ? '' : free} onChange={setFree} />
                        <NumField id="pa-cost" label={`After that, ${creditsName} per question`} value={unlimited ? '' : cost} onChange={setCost} />
                    </div>
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
                    <Button onClick={save}>Save</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Host area > Assistant: which AI answers, who may ask, and what it costs
 */
export default function HostAssistantPage() {
    const swr = useApi<Resp>('/gmadmin/assistant/settings');
    const data = swr.data;
    const [s, setS] = useState<Settings | null>(null);
    const [key, setKey] = useState('');
    const [nums, setNums] = useState({ free: '', cost: '' });
    const [models, setModels] = useState<string[] | null>(null);
    const [modelsNote, setModelsNote] = useState('');
    const [checked, setChecked] = useState(false);
    const [test, setTest] = useState<{ busy: boolean, ok?: boolean, text?: string }>({ busy: false });
    const [editPlan, setEditPlan] = useState<PlanA | null>(null);
    const [pullName, setPullName] = useState('');
    const ollamaSwr = useApi<OllamaResp>(s?.provider === 'ollama' ? '/gmadmin/assistant/ollama' : null, { refreshInterval: (d) => d?.job?.state === 'running' ? 1500 : 0 });
    const ojob = ollamaSwr.data?.job;
    const pick = ollamaSwr.data?.pick;

    useEffect(() => {
        if (!data || s) return;
        setS(data.settings);
        setNums({ free: String(data.settings.free), cost: String(data.settings.cost) });
    }, [data]);

    //Install Ollama or a download finished: the settings it saved (address, model) and its models
    useEffect(() => {
        if (ojob?.state !== 'done') return;
        swr.mutate().then((fresh) => { if (fresh) setS((cur) => cur && ({ ...cur, url: fresh.settings.url, model: fresh.settings.model })); });
        loadModels();
    }, [ojob?.state, ojob?.model]);

    //the models the provider has (with the key typed in, or the saved one)
    const provider = data?.providers.find((p) => p.id === s?.provider);
    const loadModels = async () => {
        if (!s || !provider) return;
        if (provider.needsKey && !key && !data?.hasKey) {
            setModels(null);
            setModelsNote('Give the API key to see the models.');
            return;
        }
        try {
            const out = await api<{ models: string[] }>('POST', '/gmadmin/assistant/models', { provider: s.provider, url: s.url, key: key || undefined });
            setModels(out.models);
            setModelsNote(out.models.length ? '' : 'The provider has no models.');
            if (out.models.length && !out.models.includes(s.model)) setS((cur) => cur && ({ ...cur, model: out.models[0] }));
        } catch (error) {
            setModels(null);
            setModelsNote((error as Error).message);
        }
        setChecked(true);
    };
    useEffect(() => {
        const t = setTimeout(loadModels, 500);
        return () => clearTimeout(t);
    }, [s?.provider, s?.url, key, data?.hasKey]);

    if (!data || !s) return <>
        <PageHeading title="Assistant" sub="An AI that helps people set up and run their servers, in gmAdmin." />
        <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>
    </>;
    const set = (p: Partial<Settings>) => setS({ ...s, ...p });
    const showUrl = s.provider === 'ollama' || s.provider === 'custom';
    //Ollama answered with its model list (an empty one included)
    const ollamaUp = s.provider === 'ollama' && models !== null;

    const save = async () => {
        const out = await act('PUT', '/gmadmin/assistant/settings', {
            ...s, free: Number(nums.free || 0), cost: Number(nums.cost || 0), ...(key ? { key } : {}),
        }, 'Saved.');
        if (out) {
            setKey('');
            swr.mutate();
        }
    };
    const runTest = async () => {
        setTest({ busy: true });
        try {
            const out = await api<{ seconds: number, wordsPerSecond?: number, runsOn?: 'gpu' | 'cpu', gpuName?: string | null }>('POST', '/gmadmin/assistant/test', { provider: s.provider, url: s.url || provider?.url || '', model: s.model, key: key || undefined });
            //Ollama: where it runs, and how fast it writes on this machine
            const where = out.runsOn === 'gpu' ? `on the graphics chip${out.gpuName ? ` (${out.gpuName})` : ''}` : out.runsOn === 'cpu' ? 'on the processor' : '';
            setTest({ busy: false, ok: true, text: ['Works', `answered in ${out.seconds.toLocaleString()} s`, where, out.wordsPerSecond ? `about ${out.wordsPerSecond} word${out.wordsPerSecond === 1 ? "" : "s"} a second` : ''].filter(Boolean).join(' · ') });
        } catch (error) {
            setTest({ busy: false, ok: false, text: (error as Error).message });
        }
    };
    //providers charge in dollars: shown in the host's currency (today's rate), with the dollars when it's another one
    const usdText = data.stats.usd.toLocaleString(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
    const usd = data.stats.cost && data.stats.cost.currency !== 'USD'
        ? `${data.stats.cost.amount.toLocaleString(undefined, { style: 'currency', currency: data.stats.cost.currency, minimumFractionDigits: 2 })} (it charges in dollars: ${usdText})`
        : usdText;

    return <>
        <PageHeading title="Assistant" sub="An AI that helps people set up and run their servers, in gmAdmin."
            actions={<Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save}>Save</Button>} />
        <Section title="The AI">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <SelectField id="as-provider" label="AI provider" value={s.provider} onChange={(v) => { if (v === s.provider) return; set({ provider: v, url: '', model: '' }); setModels(null); setChecked(false); setTest({ busy: false }); }}
                    options={data.providers.map((p) => ({ value: p.id, label: p.name }))} />
                {showUrl && (
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <label htmlFor="as-url" className="text-sm font-medium">Address</label>
                        <Input id="as-url" value={s.url || provider?.url || ''} placeholder={provider?.url || 'https://…/v1'} onChange={(e) => set({ url: e.target.value })} />
                        <span className="text-xs text-muted-foreground">{s.provider === 'ollama' ? 'Ollama on this machine. Change it only if Ollama runs somewhere else.' : 'Where the API is.'}</span>
                    </div>
                )}
                {s.provider !== 'ollama' && (
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <label htmlFor="as-key" className="text-sm font-medium">API key</label>
                        <Input id="as-key" type="password" autoComplete="off" value={key} placeholder={data.hasKey ? '••••••••••••••••' : ''} onChange={(e) => setKey(e.target.value)} />
                        <span className="text-xs text-muted-foreground">Kept on this machine.{provider?.needsKey ? '' : ' Only if the API needs one.'}</span>
                    </div>
                )}
                {models && models.length ? (
                    <SelectField id="as-model" label="Model" value={s.model} onChange={(v) => set({ model: v })}
                        options={(models.includes(s.model) || !s.model ? models : [s.model, ...models]).map((m) => ({ value: m, label: m }))} />
                ) : s.provider === 'ollama' ? (
                    <SelectField id="as-model" label="Model" value="none" onChange={() => { }}
                        options={[{ value: 'none', label: ollamaUp ? 'Download a model below' : 'Comes with Install Ollama' }]} />
                ) : (
                    <div className="flex flex-col gap-1.5 min-w-0">
                        <label htmlFor="as-model" className="text-sm font-medium">Model</label>
                        <Input id="as-model" value={s.model} onChange={(e) => set({ model: e.target.value })} />
                        {modelsNote && <span className="text-xs text-muted-foreground">{modelsNote}</span>}
                    </div>
                )}
            </div>
            {s.provider === 'ollama' && <p className="m-0 text-xs text-muted-foreground">Ollama needs no API key, so that field only shows for the other providers.</p>}
            {s.provider === 'ollama' && (ojob?.state === 'running' || (checked && !ollamaUp)) && (
                <div className="rounded-xl border border-blue-700 bg-background/40 p-4 flex flex-col gap-2.5">
                    {ojob?.state === 'running' ? <>
                        <b className="text-sm">{ojob.step}…</b>
                        <div className="h-1.5 rounded-full bg-zinc-700 overflow-hidden"><div className={ojob.pct !== undefined ? 'h-full bg-blue-600 transition-[width] duration-700' : 'h-full w-1/3 bg-blue-600 animate-pulse'} style={ojob.pct !== undefined ? { width: `${ojob.pct}%` } : undefined} /></div>
                        {ojob.note && <div className="text-sm text-muted-foreground">{ojob.note}</div>}
                    </> : <>
                        <b className="text-sm">Ollama isn't on this machine</b>
                        <div className="text-sm text-zinc-300">Ollama runs AI models on your own machine: free, and questions never leave it. gmAdmin installs it as an app and downloads a model that fits this machine, then picks it here.</div>
                        <div className="flex gap-2 flex-wrap items-center">
                            <Button onClick={async () => { if (await act('POST', '/gmadmin/assistant/ollama/install', {})) ollamaSwr.mutate(); }}>Install Ollama</Button>
                            <span className="text-xs text-muted-foreground">Needs gmAdmin's agent (installed with it if missing).</span>
                        </div>
                        {ojob?.state === 'failed' && <div className="text-sm text-red-300">It didn't install: {ojob.error}</div>}
                    </>}
                </div>
            )}
            {s.provider === 'ollama' && ollamaUp && ojob?.state !== 'running' && (
                <div className="rounded-xl border bg-background/40 p-4 flex flex-col gap-2.5">
                    <b className="text-sm">{models?.length ? 'Download another model' : 'Download a model'}</b>
                    <form className="flex gap-2 flex-wrap" onSubmit={async (e) => { e.preventDefault(); if (pullName.trim() && await act('POST', '/gmadmin/assistant/ollama/pull', { model: pullName.trim() })) { setPullName(''); ollamaSwr.mutate(); } }}>
                        <Input aria-label="Model name" placeholder="llama3.2:3b" value={pullName} onChange={(e) => setPullName(e.target.value)} className="flex-1 min-w-[200px]" />
                        <Button type="submit" variant="outline" disabled={!pullName.trim()}>Download</Button>
                    </form>
                    {ojob?.state === 'done' && ojob.note && <div className="text-sm text-amber-300">{ojob.note}</div>}
                    {ojob?.state === 'failed' && <div className="text-sm text-red-300">{ojob.error}</div>}
                    <p className="m-0 text-xs text-muted-foreground">Names come from <a href="https://ollama.com/library" target="_blank" rel="noreferrer" className="text-blue-300 underline">Ollama's model list</a>. Smaller models answer faster{ollamaSwr.data?.freeMb ? `; this machine has ${formatMb(ollamaSwr.data.freeMb)} of RAM free` : ''}.</p>
                </div>
            )}
            {s.provider === 'ollama' && ollamaUp && <p className="m-0 text-xs text-muted-foreground">Install Ollama picks the model on this machine: it times a small model, takes the biggest one of a few popular kinds that still writes about 15 words a second or more and the next size up, then asks each a few questions where it has to use gmAdmin's tools (change a setting, find an addon, send a command). The one that does them right wins; the others are deleted. With a graphics chip (AMD, Intel or NVIDIA) Ollama uses it.</p>}
            {s.provider === 'ollama' && ollamaUp && pick && ojob?.state !== 'running' && (
                <div className={pick.passed === pick.total ? 'text-sm text-green-300' : 'text-sm text-amber-300'} data-ollama-pick>
                    Picked {pick.model}: it used gmAdmin's tools right in {pick.passed} of {pick.total} questions{pick.words ? `, about ${pick.words} word${pick.words === 1 ? '' : 's'} a second` : ''}.
                    {pick.others.length > 0 && ` Also tried: ${pick.others.map((o) => `${o.model} (${o.passed} of ${pick.total})`).join(', ')}.`}
                </div>
            )}
            <div className="flex gap-2 flex-wrap items-center">
                <Button variant="outline" onClick={runTest} disabled={test.busy}>{test.busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Test it</Button>
                {test.text && <span className={test.ok ? 'text-sm text-green-300' : 'text-sm text-red-300'}>{test.text}</span>}
            </div>
        </Section>
        <Section title="Who can use it">
            <div className="flex flex-col gap-2">
                <RadioCard name="as-who" checked={s.who === 'off'} onChange={() => set({ who: 'off' })} title="Off" />
                <RadioCard name="as-who" checked={s.who === 'host'} onChange={() => set({ who: 'host' })} title="Only the host" />
                <RadioCard name="as-who" checked={s.who === 'everyone'} onChange={() => set({ who: 'everyone' })} title="Everyone with an account"
                    hint="Each person is limited by their plan and credits below." />
            </div>
            <CheckRow checked={s.canChange} onChange={(v) => set({ canChange: v })} title="It can make changes, after asking"
                hint={'It shows what it will change and waits for "Do it". It can only do what that person\'s account may do, and every change goes in the server\'s History.'} />
            <CheckRow checked={s.canRead} onChange={(v) => set({ canRead: v })} title="It can read servers' consoles and settings"
                hint="So it can answer about this server. They are sent to the provider above with the question." />
        </Section>
        <Section title="Cost">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <NumField id="as-free" label="Free questions a day, per account" value={nums.free} onChange={(v) => setNums({ ...nums, free: v })} />
                <NumField id="as-cost" label={`After that, ${data.creditsName} per question`} value={nums.cost} onChange={(v) => setNums({ ...nums, cost: v })} />
                <SelectField id="as-short" label={`Without enough ${data.creditsName}`} value={s.whenShort} onChange={(v) => set({ whenShort: v })}
                    options={[{ value: 'stop', label: 'Stop until tomorrow' }, { value: 'allow', label: 'Allow anyway' }]} />
            </div>
            <p className="text-xs text-muted-foreground m-0">Set both to 0 to make it free and unlimited. Plans can change these below.</p>
        </Section>
        <Section title="Per plan">
            {data.plans.length ? (
                <StackTable>
                    <table>
                        <thead><tr><th>Plan</th><th>Assistant</th><th>Free questions</th><th>After that</th><th></th></tr></thead>
                        <tbody>
                            {data.plans.map((p) => (
                                <tr key={p.id}>
                                    <td className="font-semibold">{p.name}</td>
                                    <td>{p.included ? <Tag tone="green">Included</Tag> : <Tag>Not included</Tag>}</td>
                                    <td className="text-sm">{!p.included ? '—' : p.free === null ? 'Unlimited' : `${num(p.free)} a day`}</td>
                                    <td className="text-sm">{!p.included || p.free === null || !p.cost ? '—' : `${num(p.cost)} ${p.cost === 1 ? data.creditsName.replace(/s$/, '') : data.creditsName} after`}</td>
                                    <td><Button variant="outline" onClick={() => setEditPlan(p)}>Edit</Button></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </StackTable>
            ) : <div className="text-sm text-muted-foreground">No plans yet. Everyone gets the numbers above.</div>}
        </Section>
        <Section title="Use">
            <div className="text-sm">This month: {num(data.stats.questions)} questions · {num(data.stats.changes)} changes made · about {usd} at the provider{data.stats.unpriced ? ` (${num(data.stats.unpriced)} without a known price)` : ''}</div>
            <p className="text-xs text-muted-foreground m-0">Every answer says it might not be perfect. It answers from gmAdmin's own documentation and what it can see of the server.</p>
        </Section>
        <PlanDialog plan={editPlan} creditsName={data.creditsName} onClose={(saved) => { setEditPlan(null); if (saved) swr.mutate(); }} />
    </>;
}
