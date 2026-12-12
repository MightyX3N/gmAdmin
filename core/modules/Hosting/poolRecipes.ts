/**
 * Running a pool recipe (poolRecipeSpec.ts): its parts are made in one pool (everything checked first: if it doesn't
 * fit, nothing is made), then its steps connect them. How far it is, is kept (setting pool_recipe_run_<id>), so the
 * panel shows each step; a step that fails stops it there with why, and Try again carries on from that step: what it
 * already made stays, so nothing is set up twice. Its answers are kept only until it is done.
 */
import crypto from 'node:crypto';
import yaml from 'js-yaml';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting } from './db';
import { UserError, getNode, type UserRow } from './servers';
import { checkRoom, getPool, privateAddressOf, type PoolRow } from './nodePools';
import { loadRecipe, recipeLibraryEntry } from './recipes';
import type { PoolRecipe, PoolRecipePart, PoolRecipeStep } from './poolRecipeSpec';
import type { ServerRow } from './wings';
const console = consoleFactory('Hosting:PoolRecipes');

export type RunState = {
    id: string;
    userId: number;
    poolId: number;
    recipeId: string;
    name: string;
    status: 'running' | 'failed' | 'done';
    /** each part: what was made for it */
    made: Record<string, { kind: 'server' | 'app', id: number, gmId?: string, uuid?: string }>;
    /** steps done (making the parts is step 0) */
    done: number;
    total: number;
    lines: { text: string, state: 'done' | 'now' | 'waiting' | 'failed' }[];
    error?: string;
    /** answers and secrets: kept only until it is done */
    vars?: Record<string, string>;
    started: number;
};
const key = (id: string) => `pool_recipe_run_${id}`;
const save = (s: RunState) => setSetting(key(s.id), JSON.stringify(s));
export const runState = (id: string): RunState | null => {
    try { return JSON.parse(getSetting(key(id)) || 'null'); } catch { return null; }
};
/** The runs of an account (newest first) */
export const runsOf = (userId: number) => all<{ key: string, value: string }>('SELECT key, value FROM settings WHERE key LIKE \'pool_recipe_run_%\'')
    .map((r) => { try { return JSON.parse(r.value) as RunState; } catch { return null; } })
    .filter((r): r is RunState => !!r && r.userId === userId).sort((a, b) => b.started - a.started);
/** What the panel shows (no answers or secrets) */
export const runPublic = (s: RunState) => ({ id: s.id, poolId: s.poolId, name: s.name, status: s.status, done: s.done, total: s.total, lines: s.lines, error: s.error ?? null, started: s.started });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fill = (text: string, vars: Record<string, string>) => text.replace(/\$\{([\w.-]+)\}/g, (whole, k: string) => (k in vars ? vars[k] : whole));
const fillDeep = (v: unknown, vars: Record<string, string>): unknown => {
    if (typeof v === 'string') return fill(v, vars);
    if (Array.isArray(v)) return v.map((x) => fillDeep(x, vars));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x, vars)]));
    return v;
};
/** if: "key", "key=value", "!key" */
const passes = (cond: string | undefined, vars: Record<string, string>) => {
    if (!cond) return true;
    const not = cond.startsWith('!');
    const c = not ? cond.slice(1) : cond;
    const [k, v] = c.split('=');
    const ok = v === undefined ? !!vars[k] && vars[k] !== 'false' : vars[k] === v;
    return not ? !ok : ok;
};

/** The recipe's parts, sizes added up: what the pool needs free */
export const recipeNeeds = (r: PoolRecipe) => ({
    memory: r.parts.reduce((n, p) => n + p.memory, 0),
    disk: r.parts.reduce((n, p) => n + p.disk, 0),
    items: r.parts.length,
    ports: r.parts.filter((p) => p.public).length,
});
export const loadPoolRecipe = async (id: string) => {
    const r = await loadRecipe(id);
    if (!r.pool) throw new UserError('That isn\'t a pool recipe.');
    return r.pool;
};
/** Whether it fits a pool, and what's missing when it doesn't */
export const recipeFits = (pool: PoolRow, r: PoolRecipe) => {
    const need = recipeNeeds(r);
    try {
        checkRoom(pool, { memory: 0, disk: need.disk, items: need.items });
    } catch (error) {
        return (error as Error).message;
    }
    const used = one<{ m: number }>('SELECT COALESCE(SUM(memory), 0) AS m FROM (SELECT memory FROM servers WHERE pool_id = ? UNION ALL SELECT memory FROM apps WHERE pool_id = ?)', pool.id, pool.id)!.m;
    if (pool.memory !== null && used + need.memory > pool.memory) return `It needs ${need.memory} MB of memory; ${pool.label} has ${Math.max(0, pool.memory - used)} MB free.`;
    const freePorts = one<{ n: number }>('SELECT COUNT(*) AS n FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL AND COALESCE(notes, \'\') != \'private\'', pool.id)!.n;
    if (freePorts < need.ports) return `It needs ${need.ports} free port${need.ports === 1 ? '' : 's'}; ${pool.label} has ${freePorts}.`;
    return null;
};

/** Starts a pool recipe in a pool: checked first, then it runs on its own (runState shows how far) */
export const runPoolRecipe = async (user: UserRow, pool: PoolRow, recipeId: string, answers: Record<string, unknown>) => {
    const r = await loadPoolRecipe(recipeId);
    if (pool.user_id !== user.id) throw new UserError('That pool isn\'t yours.');
    const misfit = recipeFits(pool, r);
    if (misfit) throw new UserError(`${pool.label} doesn't have room: ${misfit} Nothing is installed.`);
    const node = getNode(pool.node_id!);
    if (!node) throw new UserError('The node of that pool isn\'t there any more.');
    if (r.parts.some((p) => !p.public) && !await privateAddressOf(node)) throw new UserError('This node can\'t make private ports (it has no gmAdmin agent).');
    const vars: Record<string, string> = {};
    for (const a of r.ask) {
        const v = answers?.[a.key] ?? a.default;
        if (a.kind === 'select' && !a.options.some((o) => o.value === String(v))) throw new UserError(`Pick one for "${a.ask}".`);
        vars[a.key] = a.kind === 'check' ? (v === true || v === 'true' ? 'true' : 'false') : String(v ?? '').slice(0, 200);
        if (a.required && (vars[a.key] === 'false' || !vars[a.key])) throw new UserError(`"${a.ask}" is needed to set it up.`);
    }
    const names: Record<string, string> = {};
    for (const p of r.parts) {
        const n = String((answers?.names as any)?.[p.key] ?? '').trim();
        names[p.key] = n ? n.slice(0, 64) : p.name;
    }
    vars.__names = JSON.stringify(names);
    const id = crypto.randomBytes(6).toString('hex');
    const state: RunState = {
        id, userId: user.id, poolId: pool.id, recipeId, name: r.name, status: 'running', made: {}, done: 0, total: r.steps.length + 1,
        lines: [{ text: `Installing ${r.parts.map((p) => names[p.key]).join(', ')}`, state: 'now' }, ...r.steps.map((s) => ({ text: stepText(s, names), state: 'waiting' as const }))],
        vars, started: Date.now(),
    };
    save(state);
    go(state).catch(() => { });
    return runPublic(state);
};
/** Try again: carries on from the step that failed */
export const retryRun = (user: UserRow, id: string) => {
    const s = runState(id);
    if (!s || s.userId !== user.id) throw new UserError('No such setup.');
    if (s.status !== 'failed') throw new UserError('It isn\'t stopped.');
    s.status = 'running';
    delete s.error;
    s.lines = s.lines.map((l) => (l.state === 'failed' ? { ...l, state: 'now' } : l));
    save(s);
    go(s).catch(() => { });
    return runPublic(s);
};

const stepText = (s: PoolRecipeStep, names: Record<string, string>) => {
    const n = (l: string[]) => l.map((k) => names[k] ?? k).join(' and ');
    if (s.kind === 'secret') return 'Making a secret';
    if (s.kind === 'write') return `Writing ${s.file} in ${n(s.to)}`;
    if (s.kind === 'set') return `Changing ${s.file} in ${n(s.in)}`;
    return `${s.kind === 'stop' ? 'Stopping' : 'Starting'} ${n(s.parts)}`;
};

const go = async (s: RunState) => {
    const r = await loadPoolRecipe(s.recipeId);
    const pool = getPool(s.poolId);
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', s.userId);
    const vars = s.vars ?? {};
    try {
        if (!pool || !user) throw new Error('Its pool or account isn\'t there any more.');
        if (s.done === 0) {
            await makeParts(s, r, pool, user);
            s.lines[0].state = 'done';
            s.done = 1;
            save(s);
        }
        partVars(s, r, vars);
        for (let i = s.done - 1; i < r.steps.length; i++) {
            const step = r.steps[i];
            s.lines[i + 1].state = 'now';
            save(s);
            if (passes(step.if, vars)) await doStep(s, step, vars);
            s.lines[i + 1].state = 'done';
            s.done = i + 2;
            s.vars = vars;
            save(s);
        }
        s.status = 'done';
        delete s.vars;
        save(s);
        const { emitEvent } = await import('./webhooks');
        emitEvent('pool.changed', { id: s.poolId, recipe: s.recipeId });
    } catch (error) {
        const why = (error as Error).message;
        console.warn(`${s.name}: ${why}`);
        s.status = 'failed';
        s.error = why;
        s.lines = s.lines.map((l) => (l.state === 'now' ? { ...l, state: 'failed' } : l));
        s.vars = vars;
        save(s);
    }
};

/** Makes each part that isn't made yet, and waits for them to be installed */
const makeParts = async (s: RunState, r: PoolRecipe, pool: PoolRow, user: UserRow) => {
    const names: Record<string, string> = JSON.parse(s.vars?.__names ?? '{}');
    const node = getNode(pool.node_id!)!;
    const priv = r.parts.some((p) => !p.public) ? await privateAddressOf(node) : null;
    for (const p of r.parts) {
        if (s.made[p.key]) continue;
        s.made[p.key] = await makePart(p, names[p.key] ?? p.name, pool, user, p.public ? null : priv, r.name);
        save(s);
    }
    //installed: each server out of "installing", each app's install job done
    const until = Date.now() + 30 * 60_000;
    for (const p of r.parts) {
        const m = s.made[p.key];
        if (m.kind !== 'server') continue;
        for (;;) {
            const row = one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id);
            if (!row) throw new Error(`${names[p.key]} isn't there any more.`);
            if (row.status === 'install_failed') throw new Error(`${names[p.key]} didn't install. Its console shows why.`);
            if (row.status !== 'installing') break;
            if (Date.now() > until) throw new Error(`${names[p.key]} took too long to install.`);
            await sleep(3000);
        }
    }
};
const makePart = async (p: PoolRecipePart, name: string, pool: PoolRow, user: UserRow, privateAddress: string | null, group: string) => {
    if (p.app) {
        const { installApp } = await import('@routes/gmadmin/apps');
        const out: any = await installApp({ storeId: p.app, name, memory: p.memory, disk: p.disk, poolId: pool.id }, { me: user, isHost: false, log: () => { } });
        const app = one<{ id: number }>('SELECT id FROM apps WHERE uuid = ?', out.id)!;
        run('UPDATE apps SET recipe_group = ? WHERE id = ?', group, app.id);
        return { kind: 'app' as const, id: app.id, uuid: out.id };
    }
    const { createHostedServer } = await import('./hostedServers');
    const { importFromLibrary } = await import('./games');
    const { hostingConfig } = await import('./config');
    const { ownerPermissions } = await import('./accounts');
    const recipe = p.recipe ? await loadRecipe(p.recipe) : undefined;
    const file = recipe?.game || p.game!;
    const lib = recipeLibraryEntry({ game: file });
    if (!lib) throw new Error(`The game ${file} isn't in the game library.`);
    const gameId = one<{ id: number }>('SELECT id FROM games WHERE uuid = ?', lib.uuid)?.id ?? importFromLibrary(hostingConfig.eggsDir, lib.file);
    //its image: the one the recipe names (by its name in the egg), else the egg's first
    const images: Record<string, string> = JSON.parse(one<{ docker_images: string }>('SELECT docker_images FROM games WHERE id = ?', gameId)?.docker_images ?? '{}');
    const image = p.image ? images[p.image] ?? Object.entries(images).find(([k]) => k.toLowerCase() === p.image!.toLowerCase())?.[1] : undefined;
    if (p.image && !image) throw new Error(`${file} has no image "${p.image}" (it has ${Object.keys(images).join(', ')}).`);
    const out = await createHostedServer(user, {
        name, gameId, recipe, memory: p.memory, disk: p.disk, cpu: 0, environment: p.env, poolId: pool.id, startOnCompletion: false, image,
        privateAddress: privateAddress ?? undefined,
    }, { user, isAdmin: false });
    run('UPDATE servers SET recipe_group = ? WHERE id = ?', group, out.hosted.id);
    const admin = txCore.adminStore.getAdminByName(user.username) as any;
    if (admin?.servers) await txCore.adminStore.setAdminServerPerms(user.username, out.instance.id, ownerPermissions()).catch(() => { });
    return { kind: 'server' as const, id: out.hosted.id, gmId: out.instance.id, uuid: out.hosted.uuid };
};
/** ${parts.<part>.address|port|ip|name} */
const partVars = (s: RunState, r: PoolRecipe, vars: Record<string, string>) => {
    const names: Record<string, string> = JSON.parse(vars.__names ?? '{}');
    for (const p of r.parts) {
        const m = s.made[p.key];
        if (!m) continue;
        const a = one<{ ip: string, port: number }>(`SELECT ip, port FROM allocations WHERE ${m.kind === 'server' ? 'server_id' : 'app_id'} = ? ORDER BY id LIMIT 1`, m.id);
        vars[`parts.${p.key}.name`] = names[p.key] ?? p.name;
        if (a) {
            vars[`parts.${p.key}.ip`] = a.ip;
            vars[`parts.${p.key}.port`] = String(a.port);
            vars[`parts.${p.key}.address`] = `${a.ip}:${a.port}`;
        }
    }
};

//MARK: Steps
const targetOf = async (s: RunState, part: string) => {
    const m = s.made[part];
    if (!m) throw new Error(`The part ${part} wasn't made.`);
    if (m.kind === 'server') {
        const row = one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id)!;
        return { node: getNode(row.node_id)!, uuid: row.uuid };
    }
    const app = one<any>('SELECT * FROM apps WHERE id = ?', m.id)!;
    return { node: getNode(app.node_id)!, uuid: app.uuid, app: { agentId: app.agent_id } };
};
const doStep = async (s: RunState, step: PoolRecipeStep, vars: Record<string, string>) => {
    const { remoteWrite, remoteReadBuffer } = await import('./remoteFiles');
    if (step.kind === 'secret') {
        //made once: a Try again keeps the same secret
        if (!vars[step.name]) vars[step.name] = crypto.randomBytes(18).toString('base64url');
        return;
    }
    if (step.kind === 'write') {
        for (const part of step.to) await remoteWrite(await targetOf(s, part), step.file, fill(step.text, vars));
        return;
    }
    if (step.kind === 'set') {
        const values = fillDeep(step.values, vars) as Record<string, unknown>;
        for (const part of step.in) {
            const t = await targetOf(s, part);
            const before = await remoteReadBuffer(t, step.file).then((b) => b.toString('utf8')).catch(() => '');
            await remoteWrite(t, step.file, setValues(step.file, before, values));
        }
        return;
    }
    const { powerHosted } = await import('./hostedServers');
    if (step.kind === 'stop') {
        for (const part of step.parts) {
            const m = s.made[part];
            if (m.kind === 'server' && m.gmId && one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id)!.state !== 'offline') await powerHosted(m.gmId, 'stop', s.name).catch(() => { });
        }
        const until = Date.now() + 3 * 60_000;
        for (const part of step.parts) {
            const m = s.made[part];
            while (m.kind === 'server' && one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id)!.state !== 'offline') {
                if (Date.now() > until) throw new Error(`${one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id)!.name} didn't stop.`);
                await sleep(2000);
            }
        }
        return;
    }
    //start: each one, then wait until they all run
    for (const part of step.parts) {
        const m = s.made[part];
        if (m.kind === 'server' && m.gmId) {
            const row = one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id)!;
            if (!['starting', 'running'].includes(row.state)) await powerHosted(m.gmId, 'start', s.name);
        }
    }
    const until = Date.now() + 10 * 60_000;
    for (const part of step.parts) {
        const m = s.made[part];
        if (m.kind !== 'server') continue;
        for (;;) {
            const row = one<ServerRow>('SELECT * FROM servers WHERE id = ?', m.id)!;
            if (row.state === 'running') break;
            if (row.state === 'offline' && Date.now() > until - 9 * 60_000 && await stoppedFor(m.gmId)) throw new Error(`${row.name} stopped. Its console shows why.`);
            if (Date.now() > until) throw new Error(`${row.name} didn't start in 10 minutes.`);
            await sleep(3000);
        }
    }
};
/** gmAdmin isn't starting it (it stopped, or waits for someone, like its EULA) */
const stoppedFor = async (gmId?: string) => {
    if (!gmId) return false;
    const { serverContext } = await import('@lib/serverContext');
    const srv = serverContext.get(gmId);
    if (!srv) return true;
    return serverContext.run(srv, () => !!txCore.fxRunner.isIdle);
};

/** Sets values in a config file, by its kind (.properties, .yml, .toml, .json); nested keys with dots or objects */
export const setValues = (file: string, before: string, values: Record<string, unknown>) => {
    const ext = file.toLowerCase().split('.').pop() ?? '';
    const flat = (o: Record<string, unknown>, pre = ''): [string, unknown][] => Object.entries(o).flatMap(([k, v]) => (
        v && typeof v === 'object' && !Array.isArray(v) ? flat(v as Record<string, unknown>, `${pre}${k}.`) : [[`${pre}${k}`, v] as [string, unknown]]));
    if (ext === 'properties' || ext === 'cfg' || ext === 'ini' || ext === 'txt') {
        const lines = before.split(/\r?\n/);
        for (const [k, v] of flat(values)) {
            const i = lines.findIndex((l) => l.split('=')[0].trim() === k);
            const line = `${k}=${v}`;
            if (i === -1) lines.push(line); else lines[i] = line;
        }
        return lines.filter((l, i) => l || i < lines.length - 1).join('\n') + '\n';
    }
    let data: any = {};
    if (before.trim()) data = ext === 'toml' ? parseToml(before) : ext === 'json' ? JSON.parse(before) : yaml.load(before) ?? {};
    for (const [k, v] of Object.entries(values)) {
        //a whole table given as an object replaces it ("servers: {...}"); a dotted key goes in nested
        const path = k.split('.');
        let at = data;
        for (const p of path.slice(0, -1)) {
            if (!at[p] || typeof at[p] !== 'object') at[p] = {};
            at = at[p];
        }
        at[path[path.length - 1]] = v;
    }
    if (ext === 'toml') return stringifyToml(data) + '\n';
    if (ext === 'json') return JSON.stringify(data, null, 2) + '\n';
    return yaml.dump(data, { lineWidth: -1 });
};

/** Which pool recipes the host offers, and for each what it needs (for Add server and the shop's products) */
export const listPoolRecipes = async () => {
    const { listRecipeIndex, recipesOff } = await import('./recipes');
    const off = recipesOff();
    const out = [];
    for (const e of (await listRecipeIndex()).filter((x) => x.kind === 'pool' && !off.includes(x.id))) {
        try {
            const r = await loadPoolRecipe(e.id);
            out.push({
                id: e.id, name: r.name, description: r.description, needs: recipeNeeds(r), ask: r.ask,
                parts: r.parts.map((p) => ({
                    key: p.key, name: p.name, memory: p.memory, disk: p.disk, public: p.public,
                    game: p.game ? recipeLibraryEntry({ game: p.game })?.name ?? p.game : p.recipe ?? p.app,
                })),
            });
        } catch (error) {
            console.warn(`Pool recipe ${e.id}: ${(error as Error).message}`);
        }
    }
    return out;
};
