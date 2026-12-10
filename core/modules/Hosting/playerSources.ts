import path from 'node:path';
import got from '@lib/got';
import { GameDig } from 'gamedig';
import { serverContext } from '@lib/serverContext';
import { all, one, run } from './db';
import { sfs } from './serverFs';
import type { GameRow } from './games';

/**
 * Where a game's players, allowlist and bans come from. gmAdmin has its own for the games it knows
 * (Garry's Mod: 'builtin'); for the rest the host sets a source per game in the Library, from these:
 *  - file: a file in the server's folder (one ID per line, a JSON list, or a JSON list of objects)
 *  - http: an address that answers JSON (for a server plugin that reports its players)
 *  - command: a console command whose answer is read with a pattern
 *  - query: the game's query protocol (names and counts only)
 */
export type FileSource = {
    type: 'file';
    path: string;
    format: 'lines' | 'json' | 'objects';
    idField?: string; nameField?: string; reasonField?: string;
    /** admins: the field with their level, and the levels there are (Minecraft's ops.json: 1 to 4) */
    levelField?: string; levels?: { value: string, label: string }[];
    /** sent after the file changed while the server runs */
    reloadCommand?: string;
    /** while running, these change the list instead of the file ({name}, {id}, {reason}) */
    addCommand?: string; removeCommand?: string;
    /** Minecraft: names are turned into UUIDs with Mojang's API when the file is edited */
    idLookup?: 'mojang';
    /** the allowlist's on/off: commands while running, a line in a properties file while stopped */
    toggle?: { on: string, off: string, file: string, key: string };
};
export type Source =
    | { type: 'builtin' }
    | FileSource
    | { type: 'http', url: string }
    | { type: 'command', command: string, pattern: string, separator?: string }
    | { type: 'query', protocol: string };
export type Kind = 'players' | 'allowlist' | 'bans' | 'admins';
export const KINDS: Kind[] = ['players', 'allowlist', 'bans', 'admins'];
export type GameSources = { players?: Source | null, allowlist?: Source | null, bans?: Source | null, admins?: Source | null, ownersCanChange?: boolean };
export type Entry = { id: string, name: string, reason?: string, level?: string, by?: string, at?: number, ends?: number | false, waiting?: boolean };
/** Admins inside games gmAdmin runs itself (Garry's Mod): what each level may do in the in-game menu */
export const BUILTIN_ADMIN_LEVELS = [
    { value: 'admin', label: 'Admin: everything in the in-game menu' },
    { value: 'moderator', label: 'Moderator: message, warn, kick, ban, spectate' },
];
export const BUILTIN = { players: { type: 'builtin' }, allowlist: { type: 'builtin' }, bans: { type: 'builtin' }, admins: { type: 'builtin' } } as GameSources;

/**
 * Compatibility gmAdmin brings for games it knows, picked by what their eggs say about themselves.
 * The host can change any of it per game; these are only the starting point.
 */
const PRESETS: { matches: (g: GameRow) => boolean, sources: GameSources }[] = [
    {
        //Minecraft Java servers: Pelican's eggs list the "eula" feature for them
        matches: (g) => JSON.parse(g.features || '[]').includes('eula'),
        sources: {
            players: { type: 'command', command: 'list', pattern: 'There are \\d+ of a max of (?<max>\\d+) players online:\\s*(?<names>.*)$', separator: ',' },
            allowlist: {
                type: 'file', path: 'whitelist.json', format: 'objects', idField: 'uuid', nameField: 'name', idLookup: 'mojang',
                reloadCommand: 'whitelist reload', addCommand: 'whitelist add {name}', removeCommand: 'whitelist remove {name}',
                toggle: { on: 'whitelist on', off: 'whitelist off', file: 'server.properties', key: 'white-list' },
            },
            bans: {
                type: 'file', path: 'banned-players.json', format: 'objects', idField: 'uuid', nameField: 'name', reasonField: 'reason',
                idLookup: 'mojang', addCommand: 'ban {name} {reason}', removeCommand: 'pardon {name}',
            },
            //operators: op gives the server's default level (op-permission-level); a level is written to the file while stopped
            admins: {
                type: 'file', path: 'ops.json', format: 'objects', idField: 'uuid', nameField: 'name', levelField: 'level',
                levels: [{ value: '4', label: 'Level 4' }, { value: '3', label: 'Level 3' }, { value: '2', label: 'Level 2' }, { value: '1', label: 'Level 1' }],
                idLookup: 'mojang', addCommand: 'op {name}', removeCommand: 'deop {name}',
            },
            ownersCanChange: true,
        },
    },
];

export const presetSources = (game: GameRow): GameSources => PRESETS.find((p) => p.matches(game))?.sources ?? { ownersCanChange: true };

/** The game's sources: what the host set in the Library, else gmAdmin's preset for it */
export const gameSources = (game: GameRow): GameSources => {
    const row = one<{ player_sources: string | null }>('SELECT player_sources FROM games WHERE id = ?', game.id);
    if (row?.player_sources) {
        try { return JSON.parse(row.player_sources); } catch { }
    }
    return presetSources(game);
};

type HostedRow = { id: number, game_id: number, gm_server_id: string, player_sources: string | null };
const currentHosted = () => {
    const id = serverContext.current()?.id;
    return id ? one<HostedRow>('SELECT id, game_id, gm_server_id, player_sources FROM servers WHERE gm_server_id = ?', id) : undefined;
};

/** The sources of the current server: its own (when its owner picked one) or its game's */
export const serverSources = () => {
    const hosted = currentHosted();
    //servers gmAdmin runs with its own game support (Garry's Mod) use gmAdmin's own pages
    const builtin = txCore.gameAdapters.current.id !== 'egg';
    if (!hosted) return { sources: builtin ? BUILTIN : {}, own: {} as GameSources, canChange: false, builtin };
    const game = one<GameRow>('SELECT * FROM games WHERE id = ?', hosted.game_id)!;
    const fromGame = builtin ? BUILTIN : gameSources(game);
    let own: GameSources = {};
    try { own = hosted.player_sources ? JSON.parse(hosted.player_sources) : {}; } catch { }
    const canChange = fromGame.ownersCanChange !== false;
    const pick = (k: Kind) => (canChange && own[k] !== undefined ? own[k] : fromGame[k]) ?? null;
    return { sources: { players: pick('players'), allowlist: pick('allowlist'), bans: pick('bans'), admins: pick('admins') } as GameSources, own, canChange, builtin };
};

export const setServerSource = (kind: Kind, source: Source | null | undefined) => {
    const hosted = currentHosted();
    if (!hosted) throw new Error('This server is not on a node.');
    let own: GameSources = {};
    try { own = hosted.player_sources ? JSON.parse(hosted.player_sources) : {}; } catch { }
    if (source === undefined) delete own[kind];
    else own[kind] = source;
    run('UPDATE servers SET player_sources = ? WHERE id = ?', JSON.stringify(own), hosted.id);
};

const serverPath = (rel: string) => {
    const root = path.resolve(txConfig.server.dataPath ?? '');
    const abs = path.resolve(root, rel);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('The file must be inside the server\'s folder.');
    return abs;
};

const running = () => !!txCore.fxRunner.child?.isAlive;

const fill = (tpl: string, e: Partial<Entry>) => tpl
    .replace(/\{level\}/g, e.level ?? '')
    .replace(/\{name\}/g, e.name ?? '')
    .replace(/\{id\}/g, e.id ?? '')
    .replace(/\{reason\}/g, (e.reason ?? '').replace(/[\r\n]/g, ' '))
    .trim();

/** Reads a file source as entries */
const readFile = async (src: FileSource): Promise<{ entries: Entry[], raw: any }> => {
    const abs = serverPath(src.path);
    if (!await sfs.exists(abs)) return { entries: [], raw: src.format === 'lines' ? '' : [] };
    const text = await sfs.readText(abs);
    if (src.format === 'lines') {
        const entries = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('//') && !l.startsWith('#'))
            .map((l) => ({ id: l, name: l }));
        return { entries, raw: text };
    }
    let data: any;
    try { data = JSON.parse(text || '[]'); } catch { throw new Error(`${src.path} isn't valid JSON.`); }
    if (!Array.isArray(data)) throw new Error(`${src.path} isn't a JSON list.`);
    if (src.format === 'json') return { entries: data.map((v) => ({ id: String(v), name: String(v) })), raw: data };
    const idF = src.idField || 'id', nameF = src.nameField || 'name', reasonF = src.reasonField, levelF = src.levelField;
    return {
        entries: data.map((o) => ({
            id: String(o?.[idF] ?? ''), name: String(o?.[nameF] ?? o?.[idF] ?? ''), reason: reasonF ? (o?.[reasonF] ?? undefined) : undefined,
            level: levelF && o?.[levelF] !== undefined ? String(o[levelF]) : undefined,
        })),
        raw: data,
    };
};

const writeFile = async (src: FileSource, raw: any) => {
    const abs = serverPath(src.path);
    const text = src.format === 'lines' ? String(raw) : JSON.stringify(raw, null, 2);
    await sfs.writeFile(abs, text);
    if (running() && src.reloadCommand) txCore.fxRunner.sendRawCommand(src.reloadCommand, 'gmAdmin');
};

/** Minecraft names to UUIDs, with Mojang's own API (only used when the file is edited directly) */
const mojangUuid = async (name: string) => {
    const resp = await got(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`, { timeout: { request: 8000 } }).json<any>().catch(() => null);
    const id = resp?.id as string | undefined;
    if (!id) throw new Error(`No Minecraft account is called ${name}.`);
    return id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
};

//players from a command or a query are asked for at most this often
const cache = () => serverContext.current() ? (serverContext.current() as any).__playerCache ??= { at: 0, list: [] as Entry[], max: undefined as number | undefined } : { at: 0, list: [] as Entry[], max: undefined as number | undefined };

/**
 * The list of one kind for the current server
 */
export const readList = async (kind: Kind): Promise<{ source: Source | null, entries: Entry[], enabled?: boolean | null, note?: string, max?: number }> => {
    const { sources } = serverSources();
    const src = sources[kind] ?? null;
    if (!src) return { source: src, entries: [] };
    //games gmAdmin runs itself: their own database
    if (src.type === 'builtin') {
        const b = await import('./builtinLists');
        if (kind === 'bans') return { source: src, entries: b.readBans() };
        if (kind === 'allowlist') return { source: src, entries: b.readAllowlist(), enabled: b.allowlistOn() };
        if (kind === 'admins') return { source: src, entries: b.readAdmins() };
        return { source: src, entries: [] };
    }
    if (src.type === 'file') {
        const { entries } = await readFile(src);
        let enabled: boolean | null = null;
        if (src.toggle) {
            const propsPath = serverPath(src.toggle.file);
            if (await sfs.exists(propsPath)) {
                const m = new RegExp(`^${src.toggle.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=(.*)$`, 'm').exec(await sfs.readText(propsPath));
                enabled = m ? m[1].trim() === 'true' : false;
            }
        }
        return { source: src, entries, enabled };
    }
    if (src.type === 'http') {
        const data = await got(src.url, { timeout: { request: 5000 } }).json<any>();
        const list = Array.isArray(data) ? data : Array.isArray(data?.players) ? data.players : [];
        return { source: src, entries: list.map((p: any) => typeof p === 'string' ? { id: p, name: p } : { id: String(p.id ?? p.uuid ?? p.name ?? ''), name: String(p.name ?? p.id ?? ''), reason: p.reason }) };
    }
    if (src.type === 'command') {
        const c = cache();
        if (Date.now() - c.at < 15_000) return { source: src, entries: c.list, max: c.max };
        if (!running()) return { source: src, entries: [], note: 'The server isn\'t running.' };
        const m = await txCore.fxRunner.runAndCapture(src.command, new RegExp(src.pattern));
        if (!m) return { source: src, entries: c.list, note: 'The server didn\'t answer the command in time.' };
        const sep = src.separator ?? ',';
        //a pattern can name its parts: (?<names>...) and (?<max>...), the player limit
        c.max = Number(m.groups?.max) || undefined;
        const names = (m.groups?.names ?? m[1] ?? '').split(sep).map((s) => s.trim()).filter(Boolean);
        c.at = Date.now();
        c.list = names.map((n) => ({ id: n, name: n }));
        return { source: src, entries: c.list, max: c.max };
    }
    if (src.type === 'query') {
        const port = Number(txCore.gameAdapters.currentSettings.port) || 0;
        const state = await GameDig.query({ type: src.protocol, host: '127.0.0.1', port, givenPortOnly: true, maxRetries: 1, socketTimeout: 2000, attemptTimeout: 5000 });
        return { source: src, entries: state.players.map((p: any) => ({ id: String(p.name ?? ''), name: String(p.name ?? '?') })), max: Number(state.maxplayers) || undefined };
    }
    return { source: src, entries: [] };
};

/** What the current server's source for this kind can do */
export const capabilities = (src: Source | null, kind?: Kind) => {
    const none = { list: false, add: false, remove: false, toggle: false, reason: false, levels: null as { value: string, label: string }[] | null };
    if (src?.type === 'builtin' && (kind === 'allowlist' || kind === 'bans' || kind === 'admins')) {
        return { list: true, add: true, remove: true, toggle: kind === 'allowlist', reason: kind === 'bans', levels: kind === 'admins' ? BUILTIN_ADMIN_LEVELS : null };
    }
    if (!src || src.type === 'builtin') return none;
    if (src.type === 'file') return { list: true, add: true, remove: true, toggle: !!src.toggle, reason: !!src.reasonField, levels: src.levelField ? src.levels ?? null : null };
    return { ...none, list: true };
};

/** The game's answer to a command, as a message for the panel (the last line it printed about it) */
const answerOf = (lines: string[] | null) => {
    const useful = (lines ?? []).filter((l) => !/^(WARN|INFO|ERROR)?:?$/.test(l) && !l.startsWith('com.') && !l.startsWith('java.'));
    return useful.length ? useful[useful.length - 1].replace(/^System chat:\s*/, '') : undefined;
};

/** Adds a player to the allowlist or bans */
export const addEntry = async (kind: 'allowlist' | 'bans' | 'admins', input: { name: string, reason?: string, level?: string }) => {
    const src = serverSources().sources[kind];
    if (!src || src.type !== 'file') throw new Error('This list can\'t be changed from gmAdmin.');
    const name = input.name.trim();
    if (!name) throw new Error('Type a name or ID.');
    //while running the game makes the change (an admin gets the game's default level then)
    if (running() && src.addCommand) return answerOf(await txCore.fxRunner.runAndCollect(fill(src.addCommand, { name, reason: input.reason, level: input.level })));
    const { raw } = await readFile(src);
    if (src.format === 'lines') return writeFile(src, `${String(raw).replace(/\s*$/, '')}\n${name}\n`.replace(/^\n/, ''));
    if (src.format === 'json') return writeFile(src, [...raw, name]);
    const id = src.idLookup === 'mojang' && !/^[0-9a-f-]{32,36}$/i.test(name) ? await mojangUuid(name) : name;
    const obj: Record<string, any> = { [src.idField || 'id']: id, [src.nameField || 'name']: name };
    if (src.reasonField) {
        obj[src.reasonField] = input.reason || 'Banned by an operator.';
        //Minecraft's own fields, so it reads the file like one it wrote
        if (src.idLookup === 'mojang') Object.assign(obj, { created: new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' +0000'), source: 'gmAdmin', expires: 'forever' });
    }
    if (src.levelField) {
        const level = input.level ?? src.levels?.[0]?.value;
        if (level !== undefined) obj[src.levelField] = /^\d+$/.test(level) ? Number(level) : level;
        //Minecraft's own field for operators
        if (src.idLookup === 'mojang') obj.bypassesPlayerLimit = false;
    }
    return writeFile(src, [...raw.filter((o: any) => String(o?.[src.idField || 'id']) !== id), obj]);
};

export const removeEntry = async (kind: 'allowlist' | 'bans' | 'admins', entry: { id: string, name: string }) => {
    const src = serverSources().sources[kind];
    if (!src || src.type !== 'file') throw new Error('This list can\'t be changed from gmAdmin.');
    if (running() && src.removeCommand) return answerOf(await txCore.fxRunner.runAndCollect(fill(src.removeCommand, entry)));
    const { raw } = await readFile(src);
    if (src.format === 'lines') return writeFile(src, String(raw).split(/\r?\n/).filter((l) => l.trim() !== entry.id).join('\n'));
    if (src.format === 'json') return writeFile(src, raw.filter((v: any) => String(v) !== entry.id));
    return writeFile(src, raw.filter((o: any) => String(o?.[src.idField || 'id']) !== entry.id));
};

/** Turns the allowlist on or off */
export const toggleList = async (on: boolean) => {
    const src = serverSources().sources.allowlist;
    if (!src || src.type !== 'file' || !src.toggle) throw new Error('This allowlist can\'t be turned on or off from gmAdmin.');
    if (running()) {
        txCore.fxRunner.sendRawCommand(on ? src.toggle.on : src.toggle.off, 'gmAdmin');
    }
    //also in the file, so it stays that way after a restart
    const p = serverPath(src.toggle.file);
    const text = await sfs.exists(p) ? await sfs.readText(p) : '';
    const re = new RegExp(`^${src.toggle.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=.*$`, 'm');
    const line = `${src.toggle.key}=${on}`;
    await sfs.writeFile(p, re.test(text) ? text.replace(re, line) : `${text.replace(/\s*$/, '')}\n${line}\n`);
};

export const listAllGames = () => all<GameRow>('SELECT * FROM games ORDER BY name COLLATE NOCASE');
