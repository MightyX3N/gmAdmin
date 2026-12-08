import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { all, one, run } from './db';

/**
 * Games are Pterodactyl/Pelican eggs (PTDL_v1/v2, PLCN_v1-v3, JSON or YAML),
 * plus the minimum resources a server of that game needs.
 */
export type GameVariable = {
    name: string;
    description: string;
    env: string;
    default: string;
    userViewable: boolean;
    userEditable: boolean;
    rules: string[];
};

export type GameRow = {
    id: number;
    uuid: string;
    name: string;
    category: string;
    description: string;
    author: string;
    source: string;
    docker_images: string;
    startup: string;
    config_files: string;
    config_startup: string;
    config_stop: string;
    install_script: string;
    install_container: string;
    install_entrypoint: string;
    variables: string;
    file_denylist: string;
    features: string;
    min_memory: number | null;
    min_disk: number | null;
    min_cpu: number | null;
    ports_needed: number;
    enabled: number;
    gmadmin_panel: number;
};

const asJsonString = (v: unknown, fallback: string) => {
    if (v === undefined || v === null || v === '') return fallback;
    if (typeof v === 'string') return v;
    return JSON.stringify(v);
};

const splitRules = (rules: unknown): string[] => {
    if (Array.isArray(rules)) return rules.map(String);
    if (typeof rules === 'string') return rules.split('|').map((r) => r.trim()).filter(Boolean);
    return [];
};

/**
 * Reads an egg file (JSON or YAML) into the fields of the games table
 */
export const parseEgg = (raw: string, fileName = 'egg.json') => {
    const data: any = fileName.endsWith('.yaml') || fileName.endsWith('.yml') || !raw.trim().startsWith('{')
        ? yaml.load(raw)
        : JSON.parse(raw);
    if (!data || typeof data !== 'object') throw new Error('That is not an egg file.');
    const version = String(data.meta?.version ?? '');
    if (!/^(PTDL|PLCN)_v\d$/.test(version)) throw new Error(`Unknown egg format "${version || 'none'}".`);
    if (!data.name) throw new Error('The egg has no name.');

    //Docker images: PTDL_v1 had a single image
    let images: Record<string, string> = {};
    if (data.docker_images && typeof data.docker_images === 'object') {
        images = Array.isArray(data.docker_images)
            ? Object.fromEntries(data.docker_images.map((i: string) => [i, i]))
            : data.docker_images;
    } else if (typeof data.image === 'string') {
        images = { [data.image]: data.image };
    }
    if (!Object.keys(images).length) throw new Error('The egg has no Docker image.');

    //Startup: PLCN_v3 has several named commands, the first is the default
    let startup: string = data.startup;
    if (!startup && data.startup_commands && typeof data.startup_commands === 'object') {
        startup = Object.values(data.startup_commands)[0] as string;
    }
    if (!startup) throw new Error('The egg has no startup command.');

    const install = data.scripts?.installation ?? {};
    const variables: GameVariable[] = (Array.isArray(data.variables) ? data.variables : [])
        .slice()
        .sort((a: any, b: any) => (a.sort ?? 0) - (b.sort ?? 0))
        .map((v: any) => ({
            name: String(v.name ?? v.env_variable),
            description: String(v.description ?? ''),
            env: String(v.env_variable),
            default: v.default_value === null || v.default_value === undefined ? '' : String(v.default_value),
            userViewable: !!v.user_viewable,
            userEditable: !!v.user_editable,
            rules: splitRules(v.rules),
        }))
        .filter((v: GameVariable) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.env))
        .map(withFilledDefault);

    return {
        uuid: typeof data.uuid === 'string' && data.uuid ? data.uuid : crypto.randomUUID(),
        name: String(data.name),
        description: String(data.description ?? ''),
        author: String(data.author ?? ''),
        docker_images: JSON.stringify(images),
        startup,
        config_files: asJsonString(data.config?.files, '{}'),
        config_startup: asJsonString(data.config?.startup, '{}'),
        config_stop: String(data.config?.stop ?? '^C'),
        install_script: String(install.script ?? '').replace(/\r\n/g, '\n'),
        install_container: String(install.container ?? 'ghcr.io/parkervcp/installers:debian'),
        install_entrypoint: String(install.entrypoint ?? 'bash'),
        variables: JSON.stringify(variables),
        file_denylist: JSON.stringify(Array.isArray(data.file_denylist) ? data.file_denylist : []),
        features: JSON.stringify(Array.isArray(data.features) ? data.features : []),
    };
};

export type ParsedEgg = ReturnType<typeof parseEgg>;

/**
 * Adds a game, or updates the one with the same egg uuid (keeping the host's minimums and settings)
 */
export const upsertGame = (egg: ParsedEgg, extra: {
    category?: string,
    source?: string,
    min_memory?: number | null,
    min_disk?: number | null,
    min_cpu?: number | null,
    gmadmin_panel?: boolean,
} = {}) => {
    const now = Date.now();
    const existing = one<GameRow>('SELECT * FROM games WHERE uuid = ?', egg.uuid);
    if (existing) {
        run(`UPDATE games SET name = ?, description = ?, author = ?, docker_images = ?, startup = ?, config_files = ?,
            config_startup = ?, config_stop = ?, install_script = ?, install_container = ?, install_entrypoint = ?,
            variables = ?, file_denylist = ?, features = ?, source = COALESCE(?, source), updated_at = ? WHERE id = ?`,
        egg.name, egg.description, egg.author, egg.docker_images, egg.startup, egg.config_files,
        egg.config_startup, egg.config_stop, egg.install_script, egg.install_container, egg.install_entrypoint,
        egg.variables, egg.file_denylist, egg.features, extra.source ?? null, now, existing.id);
        return existing.id;
    }
    const res = run(`INSERT INTO games (uuid, name, category, description, author, source, docker_images, startup,
        config_files, config_startup, config_stop, install_script, install_container, install_entrypoint, variables,
        file_denylist, features, min_memory, min_disk, min_cpu, gmadmin_panel, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    egg.uuid, egg.name, extra.category ?? 'Other', egg.description, egg.author, extra.source ?? '', egg.docker_images,
    egg.startup, egg.config_files, egg.config_startup, egg.config_stop, egg.install_script, egg.install_container,
    egg.install_entrypoint, egg.variables, egg.file_denylist, egg.features,
    extra.min_memory ?? null, extra.min_disk ?? null, extra.min_cpu ?? null,
    extra.gmadmin_panel === false ? 0 : 1, now, now);
    return Number(res.lastInsertRowid);
};


/**
 * The bundled egg collection (built from pelican-eggs, MIT), see scripts/build/gmAdmin-eggs.ts
 */
export type LibraryEntry = {
    file: string;
    name: string;
    category: string;
    description: string;
    uuid: string;
    minMemory?: number;
    minDisk?: number;
    source: string;
};
let libraryCache: { dir: string, entries: LibraryEntry[] } | null = null;
export const getLibrary = (dir: string) => {
    if (libraryCache?.dir === dir) return libraryCache.entries;
    const indexPath = path.join(dir, 'index.json');
    const entries: LibraryEntry[] = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : [];
    libraryCache = { dir, entries };
    return entries;
};

export const importFromLibrary = (dir: string, file: string) => {
    const entry = getLibrary(dir).find((e) => e.file === file);
    if (!entry) throw new Error('That game is not in the library.');
    const full = path.join(dir, entry.file);
    if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error('Invalid file.');
    const egg = parseEgg(fs.readFileSync(full, 'utf8'), entry.file);
    //eggs without a uuid of their own keep the library's key, so the library knows it was added (and adding again updates it)
    const raw = fs.readFileSync(full, 'utf8');
    if (!/"uuid"\s*:|^uuid\s*:/m.test(raw)) egg.uuid = entry.uuid;
    return upsertGame(egg, {
        category: entry.category,
        source: entry.source,
        min_memory: entry.minMemory ?? null,
        min_disk: entry.minDisk ?? null,
    });
};

/**
 * Values gmAdmin fills in when an egg leaves them empty but its install needs them.
 * Paper's download API (and others) refuse requests without a User-Agent naming the software.
 */
const FILLED_DEFAULTS: Record<string, string> = {
    USER_AGENT: 'gmAdmin (https://github.com/MightyX3N/gmadmin)',
};
const withFilledDefault = (v: GameVariable): GameVariable => (
    v.default === '' && FILLED_DEFAULTS[v.env] ? { ...v, default: FILLED_DEFAULTS[v.env] } : v
);

/** A game's variables as stored, with the defaults gmAdmin fills in */
export const parseGameVariables = (json: string): GameVariable[] => (JSON.parse(json) as GameVariable[]).map(withFilledDefault);

export const getGame = (id: number) => one<GameRow>('SELECT * FROM games WHERE id = ?', id);
export const listGames = (onlyEnabled = false) => all<GameRow>(
    `SELECT * FROM games ${onlyEnabled ? 'WHERE enabled = 1' : ''} ORDER BY category, name COLLATE NOCASE`,
);

/**
 * Checks a variable value against the egg's rules (the common Laravel ones eggs use)
 */
export const checkVariable = (v: GameVariable, value: string): string | null => {
    const rules = v.rules;
    const has = (r: string) => rules.includes(r);
    if (value === '' || value === undefined) {
        return has('required') ? `${v.name} is required.` : null;
    }
    for (const rule of rules) {
        const [key, arg] = rule.split(':');
        if (key === 'numeric' || key === 'integer') {
            if (!/^-?\d+(\.\d+)?$/.test(value)) return `${v.name} must be a number.`;
            if (key === 'integer' && !/^-?\d+$/.test(value)) return `${v.name} must be a whole number.`;
        } else if (key === 'boolean') {
            if (!['0', '1', 'true', 'false'].includes(value.toLowerCase())) return `${v.name} must be true or false.`;
        } else if (key === 'max' && arg) {
            const isNum = rules.includes('numeric') || rules.includes('integer');
            if (isNum ? Number(value) > Number(arg) : value.length > Number(arg)) return `${v.name} is too ${isNum ? 'big' : 'long'} (max ${arg}).`;
        } else if (key === 'min' && arg) {
            const isNum = rules.includes('numeric') || rules.includes('integer');
            if (isNum ? Number(value) < Number(arg) : value.length < Number(arg)) return `${v.name} is too ${isNum ? 'small' : 'short'} (min ${arg}).`;
        } else if (key === 'between' && arg) {
            const [lo, hi] = arg.split(',').map(Number);
            const isNum = rules.includes('numeric') || rules.includes('integer');
            const n = isNum ? Number(value) : value.length;
            if (n < lo || n > hi) return `${v.name} must be between ${lo} and ${hi}${isNum ? '' : ' characters'}.`;
        } else if (key === 'size' && arg) {
            const isNum = rules.includes('numeric') || rules.includes('integer');
            if (isNum ? Number(value) !== Number(arg) : value.length !== Number(arg)) {
                return `${v.name} must be ${isNum ? '' : 'exactly '}${arg}${isNum ? '' : ' characters'}.`;
            }
        } else if (key === 'digits' && arg) {
            if (!/^\d+$/.test(value) || value.length !== Number(arg)) return `${v.name} must be ${arg} digits.`;
        } else if (key === 'digits_between' && arg) {
            const [lo, hi] = arg.split(',').map(Number);
            if (!/^\d+$/.test(value) || value.length < lo || value.length > hi) return `${v.name} must be ${lo} to ${hi} digits.`;
        } else if (key === 'in' && arg) {
            if (!arg.split(',').includes(value)) return `${v.name} must be one of: ${arg.split(',').join(', ')}.`;
        } else if (key === 'regex' && arg) {
            const m = rule.slice(6).match(/^\/(.*)\/([a-z]*)$/);
            try {
                if (m && !new RegExp(m[1], m[2].replace(/[^imsu]/g, '')).test(value)) return `${v.name} is not in the right format.`;
            } catch { }
        } else if (key === 'alpha_num') {
            if (!/^[a-z0-9]+$/i.test(value)) return `${v.name} can only have letters and numbers.`;
        } else if (key === 'alpha_dash') {
            if (!/^[\w-]+$/.test(value)) return `${v.name} can only have letters, numbers, dashes and underscores.`;
        } else if (key === 'url') {
            try { new URL(value); } catch { return `${v.name} must be a link.`; }
        }
    }
    return null;
};
