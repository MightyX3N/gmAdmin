/**
 * The assistant: an AI (picked by the host) that answers questions about gmAdmin and a server, and offers changes
 * the person then makes with "Do it". This file: the host's settings, who may ask and what it costs, talking to the
 * provider (Anthropic, or anything with the OpenAI chat API: OpenAI, OpenRouter, Ollama, others), and the numbers.
 */
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { all, getSetting, one, run, setSetting } from './db';
import { effectiveOf } from './roles';
import { UserError, type UserRow } from './servers';

export const PROVIDERS = {
    ollama: { name: 'Ollama (on your own machine)', url: 'http://127.0.0.1:11434', needsKey: false },
    anthropic: { name: 'Anthropic (Claude)', url: '', needsKey: true },
    openai: { name: 'OpenAI', url: 'https://api.openai.com/v1', needsKey: true },
    openrouter: { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', needsKey: true },
    custom: { name: 'Another OpenAI-compatible API', url: '', needsKey: false },
} as const;
export type Provider = keyof typeof PROVIDERS;

export type AssistantSettings = {
    provider: Provider;
    /** Ollama's address, or another API's (ending in /v1 or not) */
    url: string;
    model: string;
    who: 'off' | 'host' | 'everyone';
    canChange: boolean;
    canRead: boolean;
    /** free questions a day per account; after that, credits per question */
    free: number;
    cost: number;
    whenShort: 'stop' | 'allow';
};
const DEFAULTS: AssistantSettings = {
    provider: 'ollama', url: '', model: '', who: 'off', canChange: true, canRead: true, free: 5, cost: 2, whenShort: 'stop',
};
const KEY_SETTING = 'assistant_key';

export const assistantSettings = (): AssistantSettings => {
    try {
        return { ...DEFAULTS, ...JSON.parse(getSetting('assistant_settings', '{}')) };
    } catch {
        return { ...DEFAULTS };
    }
};
export const hasAssistantKey = () => !!getSetting(KEY_SETTING);

const wholeNumber = (v: unknown, what: string, max = 100_000) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > max) throw new UserError(`${what} must be a whole number from 0 to ${max}.`);
    return n;
};

/** Saves the host's settings. key: a new API key ('' takes it away, undefined keeps the one there is) */
export const saveAssistantSettings = (input: any) => {
    const cur = assistantSettings();
    const provider = (input?.provider ?? cur.provider) as Provider;
    if (!(provider in PROVIDERS)) throw new UserError('Pick an AI provider.');
    const url = String(input?.url ?? cur.url).trim();
    if (url && !/^https?:\/\/[^\s]+$/.test(url)) throw new UserError('The address must start with http:// or https://');
    if (provider === 'custom' && !url) throw new UserError('Give the address of the API.');
    const next: AssistantSettings = {
        provider,
        url,
        model: String(input?.model ?? cur.model).trim().slice(0, 200),
        who: ['off', 'host', 'everyone'].includes(input?.who) ? input.who : cur.who,
        canChange: input?.canChange === undefined ? cur.canChange : !!input.canChange,
        canRead: input?.canRead === undefined ? cur.canRead : !!input.canRead,
        free: input?.free === undefined ? cur.free : wholeNumber(input.free, 'Free questions a day'),
        cost: input?.cost === undefined ? cur.cost : wholeNumber(input.cost, 'Credits per question'),
        whenShort: input?.whenShort === 'allow' ? 'allow' : input?.whenShort === 'stop' ? 'stop' : cur.whenShort,
    };
    if (typeof input?.key === 'string') setSetting(KEY_SETTING, input.key.trim());
    setSetting('assistant_settings', JSON.stringify(next));
    return next;
};

//MARK: Who may ask
const monthStart = () => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(1);
    return d.getTime();
};

/**
 * What a person gets: whether they may ask at all, and their free questions and price.
 * The host doesn't count questions (they pay the provider themselves).
 */
export const allowanceOf = (user: UserRow | undefined, isHost: boolean) => {
    const s = assistantSettings();
    const off = (why: string) => ({ allowed: false as const, why });
    if (s.who === 'off' || !s.model) return off('The assistant is off.');
    if (isHost) return { allowed: true as const, free: null, cost: 0, used: 0, left: null, whenShort: s.whenShort, host: true };
    if (s.who === 'host' || !user) return off('Only the host can use the assistant here.');
    //their roles (Use the Assistant)
    if (one('SELECT 1 FROM roles LIMIT 1') && !effectiveOf(user.id).own.assistant) return off('Your roles don\'t include the assistant.');
    //their plans decide (the pools they have): the most questions a month any of them gives; -1 unlimited, null the host's number
    const pools = all<{ questions: number | null }>('SELECT questions FROM pools WHERE user_id = ? AND status != \'paused\'', user.id);
    let free: number | null = s.free;
    if (pools.length) {
        const each = pools.map((p) => (p.questions === null ? s.free : p.questions === -1 ? null : p.questions));
        free = each.some((x) => x === null) ? null : Math.max(...(each as number[]));
        if (free === 0) return off('Your plan doesn\'t include the assistant.');
    }
    const cost = 0;
    const used = one<{ n: number }>('SELECT COUNT(*) AS n FROM assistant_use WHERE user_id = ? AND created_at >= ?', user.id, monthStart())?.n ?? 0;
    return { allowed: true as const, free, cost, used, left: free === null ? null : Math.max(0, free - used), whenShort: s.whenShort, host: false };
};

/**
 * Before a question: may they ask, and what it will cost (0: free). Taken with takeCharge once it was answered.
 */
export const priceOfQuestion = async (user: UserRow, isHost: boolean) => {
    const a = allowanceOf(user, isHost);
    if (!a.allowed) throw new UserError(a.why);
    if (a.host || a.left === null || a.left > 0) return 0;
    if (a.whenShort === 'allow') return 0;
    throw new UserError('No questions left this month. More come with the next month, or a bigger plan.');
};
/** Takes the credits of an answered question (on the billing site); 0 when they can't be taken now */
export const takeCharge = async (_user: UserRow, _amount: number) => 0;

export const recordUse = (u: { userId: number, serverId?: string | null, credits: number, tokensIn: number, tokensOut: number, usd: number | null }) => {
    const r = run('INSERT INTO assistant_use (user_id, server_id, credits, tokens_in, tokens_out, usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        u.userId, u.serverId ?? null, u.credits, u.tokensIn, u.tokensOut, u.usd, Date.now());
    return Number(r.lastInsertRowid);
};
export const addChanges = (useId: number, n: number) => run('UPDATE assistant_use SET changes = changes + ? WHERE id = ?', n, useId);

/** The host's numbers for this month */
export const monthStats = () => {
    const d = new Date();
    const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const r = one<{ q: number, c: number, usd: number | null, unknown: number }>(`SELECT COUNT(*) AS q, COALESCE(SUM(changes), 0) AS c,
        SUM(usd) AS usd, SUM(CASE WHEN usd IS NULL THEN 1 ELSE 0 END) AS unknown FROM assistant_use WHERE created_at >= ?`, start);
    return { questions: r?.q ?? 0, changes: r?.c ?? 0, usd: r?.usd ?? 0, unpriced: r?.unknown ?? 0 };
};

//MARK: Prices
/**
 * What the provider charges, from OpenRouter's public model list (it lists the prices of Anthropic's, OpenAI's
 * and most other models), kept for a day. Ollama costs nothing.
 */
let priceCache: { day: string, prices: Map<string, { in: number, out: number }> } | null = null;
const normalizeModel = (m: string) => m.toLowerCase().replace(/^.*\//, '').replace(/[._:]/g, '-').replace(/-\d{8}$/, '').replace(/-latest$/, '');
const priceList = async () => {
    const day = new Date().toISOString().slice(0, 10);
    if (priceCache?.day === day) return priceCache.prices;
    const prices = new Map<string, { in: number, out: number }>();
    try {
        const resp = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15_000) });
        const data = await resp.json() as { data: { id: string, pricing?: { prompt?: string, completion?: string } }[] };
        for (const m of data.data ?? []) {
            const pin = Number(m.pricing?.prompt);
            const pout = Number(m.pricing?.completion);
            if (!Number.isFinite(pin) || !Number.isFinite(pout) || pin < 0) continue;
            prices.set(m.id.toLowerCase(), { in: pin, out: pout });
            const short = normalizeModel(m.id);
            if (!prices.has(short)) prices.set(short, { in: pin, out: pout });
        }
    } catch (error) {
        console.warn(`Assistant: no price list (${(error as Error).message})`);
    }
    priceCache = { day, prices };
    return prices;
};
const priceOf = async (provider: Provider, model: string, tokensIn: number, tokensOut: number, reported?: number | null) => {
    if (typeof reported === 'number' && Number.isFinite(reported)) return reported;
    if (provider === 'ollama') return 0;
    const list = await priceList();
    const p = list.get(model.toLowerCase()) ?? list.get(normalizeModel(model));
    return p ? tokensIn * p.in + tokensOut * p.out : null;
};

//MARK: Talking to the AI
export type ChatMessage = { role: 'user' | 'assistant', text: string };
export type ToolDef = { name: string, description: string, input: Record<string, unknown> };
export type ToolCall = { name: string, input: any };

const apiUrl = (s: AssistantSettings) => {
    if (s.provider === 'anthropic') return s.url || undefined;
    const base = (s.url || PROVIDERS[s.provider].url).replace(/\/+$/, '');
    //Ollama and most others serve the OpenAI API under /v1
    return /\/v\d+$/.test(base) || s.provider === 'openrouter' ? base : `${base}/v1`;
};
const keyOf = () => getSetting(KEY_SETTING);

const anthropicClient = (s: AssistantSettings, key: string) => new Anthropic({ apiKey: key || 'none', baseURL: apiUrl(s), timeout: 120_000, maxRetries: 1 });
const openaiClient = (s: AssistantSettings, key: string) => new OpenAI({ apiKey: key || 'none', baseURL: apiUrl(s), timeout: 180_000, maxRetries: 1 });

/** The models the provider has (for the host to pick from) */
export const listModels = async (override?: Partial<AssistantSettings> & { key?: string }) => {
    const s = { ...assistantSettings(), ...override };
    const key = override?.key || keyOf();
    if (PROVIDERS[s.provider].needsKey && !key) throw new UserError('Give the API key first.');
    if (s.provider === 'anthropic') {
        const c = new Anthropic({ apiKey: key, baseURL: apiUrl(s), timeout: 20_000, maxRetries: 0 });
        const out: string[] = [];
        for await (const m of c.models.list({ limit: 100 })) out.push(m.id);
        return out;
    }
    if (s.provider === 'ollama') {
        const base = (s.url || PROVIDERS.ollama.url).replace(/\/+$/, '').replace(/\/v1$/, '');
        const resp = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
        if (!resp?.ok) throw new UserError(`Ollama isn't answering at ${base}.`);
        const data = await resp.json() as { models?: { name: string }[] };
        return (data.models ?? []).map((m) => m.name).sort();
    }
    const c = new OpenAI({ apiKey: key || 'none', baseURL: apiUrl(s), timeout: 20_000, maxRetries: 0 });
    const out: string[] = [];
    for await (const m of c.models.list()) out.push(m.id);
    return out.sort();
};

/**
 * A tool call the model wrote as text instead of calling it (small local models in Ollama often do:
 * {"name": "offer_install_mod", "parameters": {...}}, sometimes in a ```json block, sometimes several). Only
 * whole answers that are nothing but calls of the tools it has count; anything else stays text.
 */
export const toolCallsInText = (content: string, tools: ToolDef[]) => {
    let t = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (!t.startsWith('{') && !t.startsWith('[')) return null;
    const names = new Set(tools.map((x) => x.name));
    const parse = (raw: string): any[] | null => {
        try {
            const v = JSON.parse(raw);
            return Array.isArray(v) ? v : [v];
        } catch {
            return null;
        }
    };
    //one object, an array, or one object per line
    let items = parse(t) ?? (t.split(/\n+/).every((l) => l.trim().startsWith('{')) ? t.split(/\n+/).map((l) => parse(l.trim())?.[0] ?? null) : null);
    if (!items || !items.length || items.some((x) => !x || typeof x !== 'object')) return null;
    const calls: ToolCall[] = [];
    for (const it of items) {
        const f = it.function && typeof it.function === 'object' ? it.function : it;
        const name = f.name ?? it.tool ?? it.tool_name;
        let input = f.parameters ?? f.arguments ?? f.input ?? it.parameters ?? it.arguments ?? {};
        if (typeof input === 'string') {
            try { input = JSON.parse(input || '{}'); } catch { return null; }
        }
        if (typeof name !== 'string' || !names.has(name) || typeof input !== 'object') return null;
        //one argument under another name than the tool's one missing required argument ("name" for "id"): that one
        const schema: any = tools.find((x) => x.name === name)?.input ?? {};
        const known = Object.keys(schema.properties ?? {});
        const missing = (schema.required ?? []).filter((k: string) => input[k] === undefined);
        const unknown = Object.keys(input).filter((k) => !known.includes(k));
        if (missing.length === 1 && unknown.length === 1) {
            input = { ...input, [missing[0]]: input[unknown[0]] };
            delete input[unknown[0]];
        }
        calls.push({ name, input });
    }
    return calls;
};

/**
 * One turn of the conversation. The AI may call tools (the changes it offers); onTool answers each call,
 * and the AI then writes its answer. Returns the answer and how much it used.
 */
export const converse = async (opts: {
    system: string[],
    messages: ChatMessage[],
    tools: ToolDef[],
    onTool: (call: ToolCall) => Promise<string> | string,
    override?: Partial<AssistantSettings> & { key?: string },
    maxTokens?: number,
    /** the answer so far, while it's being written */
    onText?: (textSoFar: string) => void,
    /** stops writing; what was written so far is the answer */
    signal?: AbortSignal,
}) => {
    const s = { ...assistantSettings(), ...opts.override };
    const key = opts.override?.key ?? keyOf();
    if (PROVIDERS[s.provider].needsKey && !key) throw new UserError('The host hasn\'t given the assistant an API key yet.');
    let tokensIn = 0;
    let tokensOut = 0;
    let reported: number | null = null;
    let text = '';
    //time the model spent writing (Ollama says): for its speed
    let evalSeconds = 0;
    if (s.provider === 'anthropic') {
        const client = anthropicClient(s, key);
        //the documentation is the same every time: cached by Anthropic, so it costs less after the first question
        const system = opts.system.map((t, i) => ({ type: 'text' as const, text: t, ...(i === 0 ? { cache_control: { type: 'ephemeral' as const } } : {}) }));
        const messages: Anthropic.MessageParam[] = opts.messages.map((m) => ({ role: m.role, content: m.text }));
        const tools = opts.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input as Anthropic.Tool.InputSchema }));
        for (let round = 0; round < 4; round++) {
            if (opts.signal?.aborted) break;
            const start = text;
            const stream = client.messages.stream({ model: s.model, max_tokens: opts.maxTokens ?? 1500, system, messages, ...(tools.length ? { tools } : {}) }, { signal: opts.signal });
            stream.on('text', () => opts.onText?.(start + (stream.currentMessage?.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')));
            let resp: Anthropic.Message;
            try {
                resp = await stream.finalMessage();
            } catch (error) {
                if (opts.signal?.aborted) { text = start + (stream.currentMessage?.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n'); break; }
                throw error;
            }
            tokensIn += (resp.usage.input_tokens ?? 0) + (resp.usage.cache_creation_input_tokens ?? 0) + (resp.usage.cache_read_input_tokens ?? 0);
            tokensOut += resp.usage.output_tokens ?? 0;
            text += resp.content.filter((c): c is Anthropic.TextBlock => c.type === 'text').map((c) => c.text).join('\n');
            const uses = resp.content.filter((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use');
            if (!uses.length || resp.stop_reason !== 'tool_use') break;
            messages.push({ role: 'assistant', content: resp.content });
            const results: Anthropic.ToolResultBlockParam[] = [];
            for (const u of uses) {
                let out: string;
                try {
                    out = await opts.onTool({ name: u.name, input: u.input });
                } catch (error) {
                    out = `Not possible: ${(error as Error).message}`;
                }
                results.push({ type: 'tool_result', tool_use_id: u.id, content: out });
            }
            messages.push({ role: 'user', content: results });
            if (text) text += '\n\n';
        }
    } else if (s.provider === 'ollama') {
        //Ollama's own API: it can be told how much text the question needs (its OpenAI API cuts long questions short)
        const base = (s.url || PROVIDERS.ollama.url).replace(/\/+$/, '').replace(/\/v1$/, '');
        const post = async (p: string, body: unknown) => {
            const resp = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(600_000) });
            const data = await resp.json().catch(() => ({})) as any;
            if (!resp.ok || data.error) throw new Error(data.error ?? `Ollama answered ${resp.status}`);
            return data;
        };
        const messages: any[] = [{ role: 'system', content: opts.system.join('\n\n') }, ...opts.messages.map((m) => ({ role: m.role, content: m.text }))];
        //enough room for everything (about 3 characters a word piece), but not more than the model can take
        const info = await post('/api/show', { model: s.model }).catch(() => null);
        const maxCtx = Number(Object.entries(info?.model_info ?? {}).find(([k]) => k.endsWith('.context_length'))?.[1]) || 0;
        const chars = messages.reduce((n, m) => n + String(m.content).length, 0) + JSON.stringify(opts.tools).length;
        const want = Math.ceil((chars / 3 + (opts.maxTokens ?? 1500) + 512) / 1024) * 1024;
        const numCtx = maxCtx ? Math.min(want, maxCtx) : want;
        const tools = opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input } }));
        for (let round = 0; round < 4; round++) {
            if (opts.signal?.aborted) break;
            //streamed: the answer shows word by word; the model stays loaded between questions
            const resp = await fetch(`${base}/api/chat`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: opts.signal ?? AbortSignal.timeout(600_000),
                body: JSON.stringify({
                    model: s.model, messages, stream: true, keep_alive: '30m', ...(tools.length ? { tools } : {}),
                    options: { num_ctx: numCtx, num_predict: opts.maxTokens ?? 1500 },
                }),
            }).catch((error) => { if (opts.signal?.aborted) return null; throw error; });
            if (!resp) break;
            if (!resp.ok || !resp.body) {
                const data = await resp.json().catch(() => ({})) as any;
                throw new Error(data.error ?? `Ollama answered ${resp.status}`);
            }
            const msg: any = { role: 'assistant', content: '', tool_calls: [] };
            const start = text ? `${text}\n\n` : '';
            let last: any = {};
            const decoder = new TextDecoder();
            let buf = '';
            try {
                for await (const chunk of resp.body as any as AsyncIterable<Uint8Array>) {
                    buf += decoder.decode(chunk, { stream: true });
                    let nl: number;
                    while ((nl = buf.indexOf('\n')) >= 0) {
                        const line = buf.slice(0, nl).trim();
                        buf = buf.slice(nl + 1);
                        if (!line) continue;
                        const part = JSON.parse(line);
                        if (part.error) throw new Error(part.error);
                        if (part.message?.content) {
                            msg.content += part.message.content;
                            opts.onText?.(start + msg.content);
                        }
                        if (part.message?.tool_calls?.length) msg.tool_calls.push(...part.message.tool_calls);
                        if (part.done) last = part;
                    }
                }
            } catch (error) {
                if (!opts.signal?.aborted) throw error;
            }
            tokensIn += last.prompt_eval_count ?? 0;
            tokensOut += last.eval_count ?? 0;
            if (last.eval_duration) evalSeconds += last.eval_duration / 1e9;
            //a call written as text: made into a real one, and not shown as the answer
            if (!msg.tool_calls.length && msg.content) {
                const written = toolCallsInText(msg.content, opts.tools);
                if (written) {
                    msg.tool_calls = written.map((c) => ({ function: { name: c.name, arguments: c.input } }));
                    msg.content = '';
                    opts.onText?.(start.trim());
                }
            }
            if (msg.content) text = start + msg.content;
            if (opts.signal?.aborted) break;
            const resp2 = { message: msg.tool_calls.length ? msg : { ...msg, tool_calls: undefined } };
            const calls = resp2.message.tool_calls ?? [];
            if (!calls.length) break;
            messages.push(resp2.message);
            for (const c of calls) {
                let out: string;
                try {
                    const args = c.function?.arguments;
                    out = await opts.onTool({ name: c.function?.name, input: typeof args === 'string' ? JSON.parse(args || '{}') : args ?? {} });
                } catch (error) {
                    out = `Not possible: ${(error as Error).message}`;
                }
                messages.push({ role: 'tool', content: out, tool_name: c.function?.name });
            }
        }
    } else {
        const client = openaiClient(s, key);
        const messages: OpenAI.ChatCompletionMessageParam[] = [
            { role: 'system', content: opts.system.join('\n\n') },
            ...opts.messages.map((m) => ({ role: m.role, content: m.text })),
        ];
        const tools: OpenAI.ChatCompletionTool[] = opts.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input } }));
        for (let round = 0; round < 4; round++) {
            if (opts.signal?.aborted) break;
            const start = text ? `${text}\n\n` : '';
            const stream = await client.chat.completions.create({
                model: s.model, messages, max_tokens: opts.maxTokens ?? 1500, ...(tools.length ? { tools } : {}), stream: true,
                stream_options: { include_usage: true },
                //OpenRouter says what it cost
                ...(s.provider === 'openrouter' ? { usage: { include: true } } as any : {}),
            } as OpenAI.ChatCompletionCreateParamsStreaming, { signal: opts.signal });
            let content = '';
            const calls: { id: string, name: string, args: string }[] = [];
            try {
                for await (const part of stream) {
                    if (part.usage) {
                        tokensIn += part.usage.prompt_tokens ?? 0;
                        tokensOut += part.usage.completion_tokens ?? 0;
                        const cost = (part.usage as any)?.cost;
                        if (typeof cost === 'number') reported = (reported ?? 0) + cost;
                    }
                    const delta = part.choices?.[0]?.delta;
                    if (!delta) continue;
                    if (delta.content) {
                        content += delta.content;
                        opts.onText?.(start + content);
                    }
                    for (const tc of delta.tool_calls ?? []) {
                        const c = calls[tc.index] ??= { id: '', name: '', args: '' };
                        if (tc.id) c.id = tc.id;
                        if (tc.function?.name) c.name += tc.function.name;
                        if (tc.function?.arguments) c.args += tc.function.arguments;
                    }
                }
            } catch (error) {
                if (!opts.signal?.aborted) throw error;
            }
            //a call written as text (some models behind OpenAI-like APIs): made into a real one
            if (!calls.length && content) {
                const written = toolCallsInText(content, opts.tools);
                if (written) {
                    calls.push(...written.map((c, i) => ({ id: `text-${round}-${i}`, name: c.name, args: JSON.stringify(c.input) })));
                    content = '';
                    opts.onText?.(start.trim());
                }
            }
            if (content) text = start + content;
            if (opts.signal?.aborted || !calls.length) break;
            const msg: OpenAI.ChatCompletionAssistantMessageParam = {
                role: 'assistant', content: content || null,
                tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.args || '{}' } })),
            };
            messages.push(msg);
            for (const c of calls) {
                let out: string;
                try {
                    out = await opts.onTool({ name: c.name, input: JSON.parse(c.args || '{}') });
                } catch (error) {
                    out = `Not possible: ${(error as Error).message}`;
                }
                messages.push({ role: 'tool', tool_call_id: c.id, content: out });
            }
        }
    }
    const usd = await priceOf(s.provider, s.model, tokensIn, tokensOut, reported);
    return { text: text.trim(), tokensIn, tokensOut, usd, evalSeconds };
};

/** The host's "Test it": a tiny question, timed */
export const testAssistant = async (override: Partial<AssistantSettings> & { key?: string }) => {
    const started = Date.now();
    //a key typed in but not saved yet is tried as it is
    const s = { ...assistantSettings(), ...override };
    const key = override.key || keyOf();
    if (PROVIDERS[s.provider].needsKey && !key) throw new UserError('Give the API key first.');
    if (s.provider === 'ollama') {
        const base = (s.url || PROVIDERS.ollama.url).replace(/\/+$/, '').replace(/\/v1$/, '');
        const tags = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok ? r.json() : null).catch(() => null) as { models?: { name: string }[] } | null;
        if (!tags) throw new UserError(`Ollama isn't answering at ${base.replace(/^https?:\/\//, '')}. Install it above, or give its address.`);
        if (!tags.models?.length) throw new UserError('Ollama has no models yet. Download one below.');
        if (s.model && !tags.models.some((m) => m.name === s.model)) throw new UserError(`Ollama doesn't have ${s.model}. Download it below, or pick another.`);
    }
    if (s.provider === 'custom' && !s.url) throw new UserError('Give the address of the API.');
    if (!s.model) throw new UserError('Pick a model.');
    //for Ollama it writes a little more, so its speed can be measured
    const out = await converse({
        system: [s.provider === 'ollama' ? 'Answer with the numbers from one to twenty in words, separated by spaces, and nothing else.' : 'Answer with the single word: Works'],
        messages: [{ role: 'user', text: 'Are you there?' }],
        tools: [],
        onTool: () => '',
        override: { ...s, key: override.key || undefined },
        maxTokens: s.provider === 'ollama' ? 80 : 20,
    });
    const result: { ok: true, seconds: number, answer: string, wordsPerSecond?: number, runsOn?: 'gpu' | 'cpu', gpuName?: string | null } = {
        ok: true, seconds: Math.round((Date.now() - started) / 100) / 10, answer: out.text.slice(0, 200),
    };
    if (s.provider === 'ollama') {
        //about 3 words for every 4 word pieces
        if (out.evalSeconds > 0 && out.tokensOut > 1) result.wordsPerSecond = Math.round((out.tokensOut / out.evalSeconds) * 0.75);
        const where = await ollamaRunsOn((s.url || PROVIDERS.ollama.url).replace(/\/+$/, '').replace(/\/v1$/, ''), s.model);
        if (where) Object.assign(result, where);
    }
    return result;
};

/**
 * Whether Ollama runs the model on a graphics chip (part of it in the chip's memory) or the processor, and the chip's
 * name as Ollama wrote it in its log when it started (gmAdmin's Ollama app only)
 */
export const ollamaRunsOn = async (base: string, model: string) => {
    //Ollama's own list says what it found when it started (its log): a graphics chip, or only the processor.
    //(Its /api/ps counts memory on the processor as "vram" too, so that can't tell.)
    const info = await ollamaComputeHook().catch(() => null);
    if (!info) return null;
    return { runsOn: info.gpu ? 'gpu' as const : 'cpu' as const, gpuName: info.gpu ? info.name : null };
};
type Compute = { gpu: boolean, name: string | null };
let computeHook: (() => Promise<Compute | null>) | null = null;
/** Set by ollamaSetup (it knows gmAdmin's Ollama app and can read its log) */
export const setOllamaComputeHook = (fn: () => Promise<Compute | null>) => { computeHook = fn; };
const ollamaComputeHook = async () => computeHook ? computeHook() : null;

