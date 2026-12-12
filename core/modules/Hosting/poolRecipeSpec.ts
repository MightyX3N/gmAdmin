/**
 * A pool recipe (kind: pool): several servers and apps set up together in one pool, like a Minecraft network
 * (a Velocity proxy and Paper backends). Its parts are games (library files), game recipes or apps; only parts
 * with port: public get one of the pool's ports, the others get a private port (reached inside the node only).
 * Its steps connect them: a secret, files written or changed in a part, and starting or stopping parts in order
 * (a game makes its config files when it first starts: start it, stop it, then change them).
 *
 *   $engine: 4
 *   kind: pool
 *   name: Minecraft network
 *   parts:
 *     proxy: { game: minecraft/proxy/java/velocity/egg-pterodactyl-velocity.json, name: Velocity, memory: 1GB, disk: 4GB, port: public }
 *     lobby: { game: minecraft/java/paper/egg-paper.yaml, name: Lobby, memory: 2.5GB, disk: 10GB }
 *   ask:
 *     - { key: forwarding, ask: Forwarding, options: [{ value: modern, label: Velocity modern forwarding }, ...], default: modern }
 *   steps:
 *     - secret: forwarding_secret
 *     - write: { to: proxy, file: forwarding.secret, text: "${forwarding_secret}" }
 *     - set: { in: [lobby], file: server.properties, values: { online-mode: false } }
 *     - start: [lobby]
 * In texts and values: ${key} (an answer or a secret), ${parts.<part>.address} (ip:port), .port, .ip, .name.
 */
export type PoolRecipePart = {
    key: string;
    name: string;
    /** a library game (egg file), a game recipe's id, or a store app */
    game?: string;
    recipe?: string;
    app?: string;
    memory: number;
    disk: number;
    /** which of the game's images (by its name in the egg, like "Java 21"); none: the egg's first */
    image?: string;
    public: boolean;
    env: Record<string, string>;
};
export type PoolRecipeAsk = { key: string, ask: string, hint: string, kind: 'select' | 'check' | 'text', options: { value: string, label: string, hint: string }[], default: string | boolean, required: boolean };
export type PoolRecipeStep =
    | { kind: 'secret', name: string, if?: string }
    | { kind: 'write', to: string[], file: string, text: string, if?: string }
    | { kind: 'set', in: string[], file: string, values: Record<string, unknown>, if?: string }
    | { kind: 'start', parts: string[], if?: string }
    | { kind: 'stop', parts: string[], if?: string };
export type PoolRecipe = { name: string, description: string, parts: PoolRecipePart[], ask: PoolRecipeAsk[], steps: PoolRecipeStep[] };

class SpecError extends Error { }
/** "1GB", "2.5 GB", "512MB", 1024 (MB) → MB */
export const sizeMb = (v: unknown, what: string) => {
    if (typeof v === 'number' && v > 0) return Math.round(v);
    const m = /^\s*(\d+(?:\.\d+)?)\s*(gb|g|mb|m)?\s*$/i.exec(String(v ?? ''));
    if (!m) throw new SpecError(`${what} needs a size like 2GB or 512MB.`);
    const n = Number(m[1]);
    return Math.round(/^g/i.test(m[2] ?? 'mb') ? n * 1024 : n);
};
const list = (v: unknown) => (Array.isArray(v) ? v : [v]).map((x) => String(x ?? '')).filter(Boolean);
const safeFile = (f: unknown) => {
    const s = String(f ?? '').replace(/^\/+/, '');
    if (!s || s.split('/').some((p) => p === '..')) throw new SpecError(`"${f}" isn't a file inside the server.`);
    return s;
};

export const parsePoolRecipe = (id: string, data: any): PoolRecipe => {
    const parts: PoolRecipePart[] = [];
    for (const [key, raw] of Object.entries<any>(data.parts ?? {})) {
        if (!/^[a-z][\w-]{0,31}$/.test(key)) throw new SpecError(`"${key}" isn't a part name (small letters, numbers, - and _).`);
        const kinds = ['game', 'recipe', 'app'].filter((k) => raw?.[k]);
        if (kinds.length !== 1) throw new SpecError(`The part ${key} needs one of game, recipe or app.`);
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw.env ?? {})) {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new SpecError(`Invalid variable name "${k}" in ${key}.`);
            env[k] = String(v);
        }
        parts.push({
            key, name: String(raw.name ?? key).slice(0, 64), game: raw.game ? String(raw.game) : undefined, recipe: raw.recipe ? String(raw.recipe) : undefined, app: raw.app ? String(raw.app) : undefined,
            memory: sizeMb(raw.memory, `The memory of ${key}`), disk: sizeMb(raw.disk ?? '5GB', `The disk of ${key}`), image: raw.image ? String(raw.image) : undefined, public: raw.port === 'public', env,
        });
    }
    if (!parts.length) throw new SpecError('A pool recipe needs parts.');
    const keys = new Set(parts.map((p) => p.key));
    const ask: PoolRecipeAsk[] = (Array.isArray(data.ask) ? data.ask : []).map((a: any) => {
        const key = String(a?.key ?? a?.id ?? '');
        if (!/^\w{1,32}$/.test(key)) throw new SpecError(`"${key}" isn't a name for a question.`);
        const options = (Array.isArray(a.options) ? a.options : []).map((o: any) => (typeof o === 'object' ? { value: String(o.value), label: String(o.label ?? o.value), hint: String(o.hint ?? '') } : { value: String(o), label: String(o), hint: '' }));
        const kind = options.length ? 'select' : a.kind === 'check' ? 'check' : 'text';
        return { key, ask: String(a.ask ?? a.label ?? key), hint: String(a.hint ?? ''), kind, options, default: kind === 'check' ? !!a.default : String(a.default ?? options[0]?.value ?? ''), required: !!a.required };
    });
    const partList = (v: unknown, where: string) => {
        const l = list(v);
        for (const k of l) if (!keys.has(k)) throw new SpecError(`${where}: there is no part "${k}".`);
        if (!l.length) throw new SpecError(`${where} needs a part.`);
        return l;
    };
    const steps: PoolRecipeStep[] = (Array.isArray(data.steps) ? data.steps : []).map((st: any, i: number) => {
        const where = `Step ${i + 1}`;
        const cond = st?.if ? String(st.if) : undefined;
        if (st?.secret) return { kind: 'secret', name: String(st.secret).replace(/\W/g, ''), if: cond };
        if (st?.write) return { kind: 'write', to: partList(st.write.to, where), file: safeFile(st.write.file), text: String(st.write.text ?? ''), if: cond };
        if (st?.set) {
            if (!st.set.values || typeof st.set.values !== 'object') throw new SpecError(`${where} needs values.`);
            return { kind: 'set', in: partList(st.set.in, where), file: safeFile(st.set.file), values: st.set.values, if: cond };
        }
        if (st?.start) return { kind: 'start', parts: partList(st.start, where), if: cond };
        if (st?.stop) return { kind: 'stop', parts: partList(st.stop, where), if: cond };
        throw new SpecError(`${where} isn't one gmAdmin knows (secret, write, set, start or stop).`);
    });
    void id;
    return { name: String(data.name ?? id), description: String(data.description ?? ''), parts, ask, steps };
};
