/**
 * "Install Ollama" (Host area > Assistant): installs Ollama as an app on this machine (with gmAdmin's agent first
 * if it's missing), downloads a model that fits the machine, and sets the assistant to use them.
 * Also "Download another model". One job at a time; the panel asks how far it is.
 */
import fs from 'node:fs';
import path from 'node:path';
import { all, one } from './db';
import { agentOf, agentRequest } from './agent';
import { assistantSettings, saveAssistantSettings } from './assistant';
import type { NodeRow } from './wings';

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
 * The most popular model in Ollama's library that can use tools (the assistant offers changes with them) and fits
 * in about half the memory this machine has free: its largest size that fits. null when the library can't be read.
 */
export const suggestOllamaModel = async (freeMb: number) => {
    const budget = freeMb * 0.5;
    const html = await fetchText('https://ollama.com/library?sort=popular');
    const models = html.split('<li ').map((li) => {
        const name = /href="\/library\/([a-z0-9._-]+)"/.exec(li)?.[1];
        const caps = [...li.matchAll(/>(tools|thinking|embedding|cloud|vision|audio)</g)].map((m) => m[1]);
        return name ? { name, caps } : null;
    }).filter((m): m is { name: string, caps: string[] } => !!m && m.caps.includes('tools') && !m.caps.includes('embedding'));
    //models that answer straight away first (thinking ones take longer on a machine without a big graphics card)
    const ordered = [...models.filter((m) => !m.caps.includes('thinking')), ...models.filter((m) => m.caps.includes('thinking'))];
    for (const m of ordered.slice(0, 8)) {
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
        const fits = tags.filter((x) => x.mb <= budget).sort((a, b) => b.mb - a.mb);
        if (fits.length) return { model: fits[0].tag, mb: fits[0].mb };
    }
    return null;
};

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
export const installOllama = (installApp: (storeId: string) => Promise<{ id: string, job?: string }>) => {
    if (job?.state === 'running') return;
    set({ state: 'running', step: 'Starting', pct: undefined, error: undefined, note: undefined, model: undefined });
    (async () => {
        const node = await waitAgent();
        let app = findOllamaApp();
        if (!app) {
            //with a graphics card the agent sees: the build for it; otherwise the one for the processor
            const sys = await agentRequest<any>(node, 'GET', '/api/system', undefined, 10_000).catch(() => null);
            const store = await agentRequest<any>(node, 'GET', '/api/store?q=ollama', undefined, 30_000);
            const ids: string[] = (store?.apps ?? []).map((a: any) => a.id);
            const nvidia = sys?.gpu && fs.existsSync('/dev/nvidia0') && ids.includes('ollama-nvidia');
            const storeId = nvidia ? 'ollama-nvidia' : ids.includes('ollama-cpu') ? 'ollama-cpu' : ids.find((i) => i.startsWith('ollama'));
            if (!storeId) throw new Error('Ollama isn\'t in the app stores this machine has.');
            set({ step: 'Installing Ollama' });
            const out = await installApp(storeId);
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
            const pick = await suggestOllamaModel(freeMb).catch(() => null);
            if (!pick) {
                set({ state: 'done', step: 'Ollama is installed', note: 'Ollama\'s model list couldn\'t be read: download a model below.' });
                return;
            }
            await pull(url, pick.model);
            model = pick.model;
        }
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
