/**
 * "Install Ollama" (Host area > Assistant): installs Ollama as an app on this machine (with gmAdmin's agent first
 * if it's missing), downloads a model that fits the machine, and sets the assistant to use them.
 * Also "Download another model". One job at a time; the panel asks how far it is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { all, getSetting, one, setSetting } from './db';
import { agentOf, agentRequest } from './agent';
import { assistantSettings, saveAssistantSettings, setOllamaComputeHook } from './assistant';
import type { NodeRow } from './wings';
import consoleFactory from '@lib/console';
const console = consoleFactory('Hosting:Ollama');

export type OllamaJob = {
    state: 'running' | 'done' | 'failed';
    /** what it's doing, in words */
    step: string;
    /** 0-100 while downloading a model */
    pct?: number;
    model?: string;
    note?: string;
    error?: string;
    at: number;
};
let job: OllamaJob | null = null;
export const ollamaJob = () => job;

const set = (p: Partial<OllamaJob>) => { job = { ...(job ?? { state: 'running', step: '', at: Date.now() }), ...p, at: Date.now() }; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const localNode = () => one<NodeRow>('SELECT * FROM nodes WHERE local = 1');

//MARK: Which model
const MB = 1024 * 1024;
const fetchText = async (url: string) => {
    const resp = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' });
    if (!resp.ok) throw new Error(`${url}: ${resp.status}`);
    return resp.text();
};
const sizeMb = (n: string, unit: string) => Number(n) * (unit === 'TB' ? 1024 * 1024 : unit === 'GB' ? 1024 : 1);

/**
 * The most popular model in Ollama's library that can use tools (the assistant offers changes with them), and its
 * sizes that fit in about half the memory this machine has free, smallest first. null when the library can't be read.
 */
/**
 * The most popular kinds of model in Ollama's library that can use tools (up to max of them), each with its sizes
 * that fit in about half the memory this machine has free, smallest first. [] when none fit.
 */
export const ollamaFamilies = async (freeMb: number, max: number) => {
    const budget = freeMb * 0.5;
    const html = await fetchText('https://ollama.com/library?sort=popular');
    const models = html.split('<li ').map((li) => {
        const name = /href="\/library\/([a-z0-9._-]+)"/.exec(li)?.[1];
        const caps = [...li.matchAll(/>(tools|thinking|embedding|cloud|vision|audio)</g)].map((m) => m[1]);
        return name ? { name, caps } : null;
    }).filter((m): m is { name: string, caps: string[] } => !!m && m.caps.includes('tools') && !m.caps.includes('embedding'));
    //models that answer straight away first (thinking ones take much longer on a machine without a big graphics card)
    const ordered = [...models.filter((m) => !m.caps.includes('thinking')), ...models.filter((m) => m.caps.includes('thinking'))];
    const out: { name: string, sizes: { tag: string, mb: number }[] }[] = [];
    for (const m of ordered.slice(0, 12)) {
        if (out.length >= max) break;
        let tags: { tag: string, mb: number }[] = [];
        try {
            const t = await fetchText(`https://ollama.com/library/${m.name}/tags`);
            tags = [...t.matchAll(/href="\/library\/([a-z0-9._-]+:[a-z0-9._-]+)" class="md:hidden[\s\S]*?•\s*([\d.]+)\s*(MB|GB|TB)/g)]
                .map((x) => ({ tag: x[1], mb: sizeMb(x[2], x[3]) }))
                //the usual ones: "name:3b" (not each quantization), and not the ones that run in Ollama's cloud
                .filter((x) => /^[^:]+:\d+(\.\d+)?[bm]$/.test(x.tag) && !/cloud/.test(x.tag));
        } catch {
            continue;
        }
        const fits = [...new Map(tags.filter((x) => x.mb <= budget).map((x) => [x.tag, x])).values()].sort((a, b) => a.mb - b.mb);
        if (fits.length) out.push({ name: m.name, sizes: fits });
    }
    return out;
};
/** The most popular kind's sizes that fit (see ollamaFamilies), or null */
export const ollamaCandidates = async (freeMb: number) => (await ollamaFamilies(freeMb, 1))[0]?.sizes ?? null;
/** The biggest that still fits (kept for "Download another model"'s hint) */
export const suggestOllamaModel = async (freeMb: number) => {
    const c = await ollamaCandidates(freeMb);
    return c?.length ? { model: c[c.length - 1].tag, mb: c[c.length - 1].mb } : null;
};

/** How fast this machine writes with a model: word pieces a second (Ollama times it) */
const tokensPerSecond = async (url: string, model: string) => {
    const resp = await fetch(`${url}/api/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(300_000),
        body: JSON.stringify({ model, prompt: 'Write the numbers from one to forty in words, separated by spaces.', stream: false, keep_alive: '30m', options: { num_predict: 96 } }),
    });
    const d = await resp.json().catch(() => null) as any;
    if (!resp.ok || !d?.eval_count || !d?.eval_duration) throw new Error(d?.error ?? 'Ollama didn\'t answer the timing question.');
    return d.eval_count / (d.eval_duration / 1e9);
};
/** Word pieces a second the assistant should at least write: about 15 words, faster than most people read */
const READABLE_TOKENS_PER_SECOND = 20;

//MARK: Using gmAdmin's tools
/**
 * A few questions where a model has to use the assistant's tools the way gmAdmin needs: call the tool with the right
 * values instead of writing about it. Asked on a made-up server; gmAdmin's real tools have the same names.
 */
const TOOL_TEST = {
    system: 'You are gmAdmin\'s assistant: you help someone run their game server. Changes happen only by calling a tool; never write that something was done. The server: "GMod One", Garry\'s Mod, running. Its settings: Max Players = 32, Map = gm_construct, Gamemode = sandbox.',
    tools: [
        { name: 'search_workshop', description: 'Search the Steam Workshop for Garry\'s Mod addons, maps and more. Returns items with their numbers.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
        { name: 'offer_workshop_add', description: 'Offer to add a Steam Workshop item to this server. Give its number from search_workshop, or its name.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
        { name: 'offer_change_setting', description: 'Offer to change one of this server\'s game settings (the names are in the facts).', parameters: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' } }, required: ['name', 'value'] } },
        { name: 'offer_console_command', description: 'Offer to send a command in the server\'s console.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
    ],
    questions: [
        { ask: 'Set max players to 20.', ok: (c: ToolCall[]) => c.some((x) => x.name === 'offer_change_setting' && /max\s*_?players/i.test(String(x.args.name ?? '')) && String(x.args.value ?? '').trim() === '20') },
        { ask: 'Add the Wiremod addon from the Steam Workshop.', ok: (c: ToolCall[]) => c.some((x) => (x.name === 'search_workshop' && /wire/i.test(String(x.args.query ?? ''))) || (x.name === 'offer_workshop_add' && /wire|\d{6,}/i.test(String(x.args.id ?? '')))) && !c.some((x) => x.name === 'offer_change_setting' || x.name === 'offer_console_command') },
        { ask: 'Send the command status in the console.', ok: (c: ToolCall[]) => c.some((x) => x.name === 'offer_console_command' && String(x.args.command ?? '').trim() === 'status') },
    ],
};
type ToolCall = { name: string, args: Record<string, unknown> };

/** How many of the tool questions a model gets right, and how fast it wrote (word pieces a second) */
const toolScore = async (url: string, model: string) => {
    let passed = 0, tokens = 0, seconds = 0;
    for (const q of TOOL_TEST.questions) {
        const resp = await fetch(`${url}/api/chat`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(600_000),
            body: JSON.stringify({
                model, stream: false, keep_alive: '30m', options: { num_predict: 200, temperature: 0 },
                messages: [{ role: 'system', content: TOOL_TEST.system }, { role: 'user', content: q.ask }],
                tools: TOOL_TEST.tools.map((t) => ({ type: 'function', function: t })),
            }),
        });
        const d = await resp.json().catch(() => null) as any;
        if (!resp.ok || !d?.message) throw new Error(d?.error ?? `Ollama didn't answer (${resp.status}).`);
        const calls: ToolCall[] = (d.message.tool_calls ?? []).map((c: any) => {
            let args = c?.function?.arguments ?? {};
            if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
            return { name: String(c?.function?.name ?? ''), args };
        });
        if (q.ok(calls)) passed++;
        if (d.eval_count && d.eval_duration) { tokens += d.eval_count; seconds += d.eval_duration / 1e9; }
    }
    return { passed, total: TOOL_TEST.questions.length, tps: seconds ? tokens / seconds : 0 };
};
export type OllamaPick = { model: string, passed: number, total: number, words: number, others: { model: string, passed: number }[] };
/** What Install Ollama picked, and why (shown on Host area → Assistant) */
export const ollamaPick = (): OllamaPick | null => {
    try { return JSON.parse(getSetting('ollama_pick') || 'null'); } catch { return null; }
};
const deleteModel = (url: string, model: string) => fetch(`${url}/api/delete`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) }).catch(() => { });

//MARK: The graphics chip
/**
 * What Ollama found to run models on, as it wrote it in its log when it started: a graphics chip
 * ("AMD Radeon 780M Graphics (RADV PHOENIX)", through Vulkan, CUDA or ROCm) or only the processor. Kept, since the log
 * moves on.
 */
const rememberCompute = async (node: NodeRow, agentId: string) => {
    const r = await agentRequest<{ log: string }>(node, 'GET', `/api/apps/${encodeURIComponent(agentId)}/logs`, undefined, 15_000);
    const lines = (r?.log ?? '').split('\n').filter((l) => /inference compute/.test(l));
    if (!lines.length) return;
    const gpu = lines.find((l) => !/library=cpu\b/i.test(l));
    const name = gpu ? /description="([^"]+)"/.exec(gpu)?.[1]?.replace(/\s*\((RADV|NVK|ANV)[^)]*\)\s*$/, '').trim() ?? '' : '';
    setSetting('ollama_compute', gpu ? `gpu:${name}` : 'cpu');
};
setOllamaComputeHook(async () => {
    const app = findOllamaApp();
    //only gmAdmin's own Ollama app: its log can be read
    if (!app) return null;
    if (!getSetting('ollama_compute')) {
        const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', app.node_id);
        if (node) await rememberCompute(node, app.agent_id).catch(() => null);
    }
    const saved = getSetting('ollama_compute');
    if (!saved) return null;
    return saved.startsWith('gpu:') ? { gpu: true, name: saved.slice(4) || null } : { gpu: false, name: null };
});

//MARK: Steps
/** Ollama's address on this machine: the Ollama app's port */
const findOllamaApp = () => all<{ id: number, agent_id: string, node_id: number, store_id: string }>('SELECT id, agent_id, node_id, store_id FROM apps WHERE store_id LIKE \'ollama%\' ORDER BY id DESC')[0];

const waitAgent = async () => {
    const node = localNode();
    if (node && agentOf(node)) {
        try { await agentRequest(node, 'GET', '/api/state', undefined, 5000); return node; } catch { }
    }
    //gmAdmin's container installs it (scripts/docker/agent-installer.js)
    const tokenFile = process.env.GMADMIN_AGENT_TOKEN_FILE || '';
    const dir = process.env.GMADMIN_AGENT_INSTALL_DIR || (tokenFile ? path.join(path.dirname(tokenFile), '.agent-install') : '');
    if (!dir || !fs.existsSync(dir)) throw new Error('gmAdmin\'s agent isn\'t on this machine, and gmAdmin can\'t install it from here. Run the install command on the machine first.');
    set({ step: 'Installing gmAdmin\'s agent' });
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'running', step: 'Starting', at: Date.now() }));
    fs.writeFileSync(path.join(dir, 'request'), String(Date.now()));
    for (let i = 0; i < 200; i++) {
        await sleep(1500);
        let st: any = null;
        try { st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')); } catch { }
        if (st?.state === 'failed') throw new Error(`The agent didn't install: ${st.error}`);
        if (st?.state === 'done') break;
    }
    const n = localNode();
    if (!n || !agentOf(n)) throw new Error('The agent didn\'t start in time.');
    return n;
};

const ollamaWorks = async (url: string) => {
    try {
        const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(4000) });
        return r.ok;
    } catch {
        return false;
    }
};

/** Downloads a model into Ollama, telling how far it is */
const pull = async (url: string, model: string) => {
    set({ step: `Downloading ${model}`, model, pct: 0 });
    const resp = await fetch(`${url}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal: AbortSignal.timeout(6 * 3600_000) });
    if (!resp.ok || !resp.body) throw new Error(`Ollama didn't start the download (${resp.status}).`);
    const decoder = new TextDecoder();
    let buf = '';
    let total = 0, done = 0;
    for await (const chunk of resp.body as any as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
            if (!line.trim()) continue;
            let m: any;
            try { m = JSON.parse(line); } catch { continue; }
            if (m.error) throw new Error(`Ollama: ${m.error}`);
            if (m.total) { total = m.total; done = m.completed ?? 0; }
            const pct = total ? Math.floor((done / total) * 100) : undefined;
            set({ step: `Downloading ${model}`, pct, note: total ? `${(done / 1024 ** 3).toFixed(1)} of ${(total / 1024 ** 3).toFixed(1)} GB` : undefined });
        }
    }
};

/**
 * Install Ollama: agent (if missing), the Ollama app, a model, the assistant's settings.
 * installApp: makes the app through gmAdmin's own app route, as the host who clicked.
 */
export const installOllama = (installApp: (storeId: string, opts: { gpu: boolean }) => Promise<{ id: string, job?: string }>) => {
    if (job?.state === 'running') return;
    set({ state: 'running', step: 'Starting', pct: undefined, error: undefined, note: undefined, model: undefined });
    (async () => {
        const node = await waitAgent();
        //what it runs on is read again from the (new) app's log
        setSetting('ollama_compute', '');
        let app = findOllamaApp();
        if (!app) setSetting('ollama_pick', '');
        if (!app) {
            //with a graphics card the agent sees: the build for it; otherwise the one for the processor
            const sys = await agentRequest<any>(node, 'GET', '/api/system', undefined, 10_000).catch(() => null);
            const store = await agentRequest<any>(node, 'GET', '/api/store?q=ollama', undefined, 30_000);
            const ids: string[] = (store?.apps ?? []).map((a: any) => a.id);
            const nvidia = sys?.gpu && fs.existsSync('/dev/nvidia0') && ids.includes('ollama-nvidia');
            const storeId = nvidia ? 'ollama-nvidia' : ids.includes('ollama-cpu') ? 'ollama-cpu' : ids.find((i) => i.startsWith('ollama'));
            if (!storeId) throw new Error('Ollama isn\'t in the app stores this machine has.');
            set({ step: 'Installing Ollama' });
            //a graphics chip the agent can give apps (AMD, Intel): Ollama uses it through Vulkan
            const out = await installApp(storeId, { gpu: !nvidia && !!sys?.gpu });
            if (out.job) {
                for (let i = 0; i < 400; i++) {
                    await sleep(1500);
                    const j = await agentRequest<any>(node, 'GET', `/api/jobs/${encodeURIComponent(out.job)}`, undefined, 10_000).catch(() => null);
                    if (j?.step) set({ step: `Installing Ollama: ${String(j.step).toLowerCase()}` });
                    if (j?.error) throw new Error(`Ollama didn't install: ${j.error}`);
                    if (j?.done) break;
                }
            }
            app = findOllamaApp();
            if (!app) throw new Error('Ollama didn\'t install.');
        }
        const appNode = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', app.node_id) ?? node;
        const d = await agentRequest<any>(appNode, 'GET', `/api/apps/${encodeURIComponent(app.agent_id)}`, undefined, 15_000);
        const port = Number(d?.port) || Number(d?.net?.ports?.find((p: any) => p.container === 11434)?.host) || 0;
        if (!port) throw new Error('Ollama has no port on this machine.');
        const host = appNode.local ? '127.0.0.1' : appNode.fqdn;
        const url = `http://${host}:${port}`;
        set({ step: 'Starting Ollama' });
        for (let i = 0; i < 60 && !(await ollamaWorks(url)); i++) await sleep(2000);
        if (!(await ollamaWorks(url))) throw new Error(`Ollama doesn't answer at ${url}.`);
        saveAssistantSettings({ provider: 'ollama', url, model: assistantSettings().provider === 'ollama' ? assistantSettings().model : '' });
        //a model: the one it already has, or one that fits this machine
        const have = await fetch(`${url}/api/tags`).then((r) => r.json()).catch(() => ({ models: [] })) as { models?: { name: string }[] };
        let model = have.models?.[0]?.name;
        if (!model) {
            set({ step: 'Picking a model for this machine' });
            const sys = await agentRequest<any>(appNode, 'GET', '/api/system', undefined, 10_000).catch(() => null);
            const freeMb = sys?.memTotal ? (sys.memTotal - (sys.memUsed ?? 0)) / MB : 4096;
            //a few popular kinds of model that can use tools
            const families = await ollamaFamilies(freeMb, 3).catch(() => []);
            if (!families.length) {
                set({ state: 'done', step: 'Ollama is installed', note: 'Ollama\'s model list couldn\'t be read: download a model below.' });
                return;
            }
            //the smallest of the first kind, timed on this machine: how fast it runs a model of a size
            const probe = families[0].sizes[0];
            await pull(url, probe.tag);
            set({ step: `Timing ${probe.tag} on this machine`, pct: undefined, note: undefined });
            const tps = await tokensPerSecond(url, probe.tag).catch(() => 0);
            //of each kind, the biggest that still writes fast enough here, and the next size up: a model that is a bit
            //slow but uses the tools right beats a fast one that doesn't
            const tags: { tag: string, mb: number }[] = [];
            for (const f of families) {
                const fastIdx = tps ? Math.max(0, f.sizes.reduce((at, x, i) => tps * (probe.mb / x.mb) >= READABLE_TOKENS_PER_SECOND ? i : at, -1)) : 0;
                for (const x of f.sizes.slice(fastIdx, fastIdx + 2)) if (!tags.some((t) => t.tag === x.tag)) tags.push(x);
            }
            //each answers the tool questions; the one that uses gmAdmin's tools right wins (then: fast enough, then bigger).
            //Only the best so far stays downloaded.
            const scored: { tag: string, mb: number, passed: number, total: number, tps: number }[] = [];
            const rank = (a: typeof scored[number], b: typeof scored[number]) =>
                b.passed - a.passed || (b.tps >= READABLE_TOKENS_PER_SECOND ? 1 : 0) - (a.tps >= READABLE_TOKENS_PER_SECOND ? 1 : 0) || b.mb - a.mb;
            let best: typeof scored[number] | undefined;
            for (const [n, { tag, mb }] of tags.entries()) {
                try {
                    if (tag !== probe.tag) await pull(url, tag);
                    set({ step: `Asking ${tag} questions where it has to use gmAdmin's tools`, pct: undefined, note: tags.length > 1 ? `Model ${n + 1} of ${tags.length}` : undefined });
                    const x = { tag, mb, ...await toolScore(url, tag) };
                    scored.push(x);
                    if (!best || rank(x, best) < 0) {
                        if (best) await deleteModel(url, best.tag);
                        best = x;
                    } else await deleteModel(url, tag);
                } catch (error) {
                    console.warn(`Ollama: ${tag}: ${(error as Error).message}`);
                    await deleteModel(url, tag);
                }
            }
            if (!best) throw new Error('No model could be downloaded and asked.');
            if (probe.tag !== best.tag) await deleteModel(url, probe.tag);
            setSetting('ollama_pick', JSON.stringify({
                model: best.tag, passed: best.passed, total: best.total, words: Math.round(best.tps * 0.75),
                others: scored.filter((x) => x.tag !== best.tag).map((x) => ({ model: x.tag, passed: x.passed })),
            } satisfies OllamaPick));
            model = best.tag;
        }
        rememberCompute(appNode, app.agent_id).catch(() => { });
        saveAssistantSettings({ provider: 'ollama', url, model });
        set({ state: 'done', step: 'Ollama is ready', model, pct: 100, note: undefined });
    })().catch((error) => set({ state: 'failed', error: (error as Error).message }));
};

/** Download another model into the Ollama the assistant uses */
export const pullOllamaModel = (model: string) => {
    if (job?.state === 'running') return;
    const s = assistantSettings();
    const url = (s.url || 'http://127.0.0.1:11434').replace(/\/+$/, '').replace(/\/v1$/, '');
    set({ state: 'running', step: `Downloading ${model}`, model, pct: 0, error: undefined, note: undefined });
    (async () => {
        if (!(await ollamaWorks(url))) throw new Error(`Ollama isn't answering at ${url}.`);
        await pull(url, model);
        saveAssistantSettings({ provider: 'ollama', url: s.url, model });
        set({ state: 'done', step: `${model} is ready`, pct: 100 });
    })().catch((error) => set({ state: 'failed', error: (error as Error).message }));
};
