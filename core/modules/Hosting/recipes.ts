import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import consoleFactory from '@lib/console';
import { hostingConfig } from './config';
import { serverContext } from '@lib/serverContext';
import { getLibrary, type GameRow } from './games';
import { all, getSetting, one } from './db';
import { parsePoolRecipe, type PoolRecipe } from './poolRecipeSpec';
const console = consoleFactory('Recipes');

/**
 * Recipes: a game from the library, set up a certain way (OpenRP on Garry's Mod, a Paper server with plugins...).
 * The game installs with its own egg as always; a recipe then
 *  - sets some of the game's settings (egg variables, like GAMEMODE or SRCDS_MAP), and
 *  - runs its tasks right after the game's install, in the same install container on the node,
 *    so downloads happen on the node and work the same on every node.
 *
 * Format (YAML):
 *   $engine: 4
 *   name: OpenRP
 *   description: ...
 *   game: games-steamcmd/gmod/egg-garrys-mod.yaml   (a file of the game library)
 *   variables: { GAMEMODE: openrp }
 *   tasks:
 *     - action: download_github / download_file / unzip / write_file / replace_string / ensure_dir
 *               / remove_path / move_path / copy_path / steamcmd_app_update / mount_game
 *   workshop: [ids or links]   (Garry's Mod, also as `action: workshop_add` with `ids`: added to the server's
                               Workshop list, they download when it starts)
 */
export type RecipeTask = { action: string, [key: string]: unknown };
export type Recipe = {
    id: string;
    name: string;
    description: string;
    author: string;
    game: string;
    variables: Record<string, string>;
    tasks: RecipeTask[];
    workshop: string[];
    /** an app recipe: the store app it sets up (then game is empty) */
    app?: string;
    /** an app recipe's folders: the app's folder (its key) is a folder the person picks, with folders made in it */
    appFolders?: Record<string, { ask: string, make: string[], inside: string }>;
    /** gmAdmin's own first-time setup of the app, after it installed */
    setup?: { jellyfin?: { libraries: { name: string, type: string, folder: string, slot?: string }[] } };
    /** what the person is asked before it installs (settings:), used by its setup steps as {{key}} */
    settings?: RecipeSetting[];
    /** its setup steps (setup: as a list), run in order after it installed */
    steps?: RecipeStep[];
    /** folders it gets (readonly-folders, readwrite-folders, temp-folders): each filled with a shared folder or its own */
    slots: FolderSlot[];
    /** plan-only: the plans (by name) that may use it; the host can change it on the recipe's Edit page */
    planOnly: string[] | null;
    /** a pool recipe (kind: pool): its parts and the steps that connect them */
    pool?: PoolRecipe;
};
/**
 * A setting an app recipe asks for. kind: text (the default), select (from: a list gmAdmin knows, like languages),
 * admin (make: wp-admin: a name, an email and a password), check (on or off: a setting only steps' if: use).
 * host-only: shown and used only when the recipe is added as a host server; refused when an account sends it.
 */
export type RecipeSetting = { key: string, ask: string, kind: 'text' | 'select' | 'admin' | 'check', from?: string, make?: string, hint: string, default: string | boolean, hostOnly: boolean };
/** A setup step: a command (like "wp core install"), or one of gmAdmin's own (run: gmadmin-signin); if: a setting that must be on */
export type RecipeStep = { run: string, if?: string, hostOnly: boolean };
/** The lists a select setting can be from */
export const SETTING_LISTS: Record<string, { value: string, label: string }[]> = {
    languages: [
        { value: 'en_US', label: 'English' }, { value: 'da_DK', label: 'Dansk' }, { value: 'de_DE', label: 'Deutsch' }, { value: 'es_ES', label: 'Español' },
        { value: 'fr_FR', label: 'Français' }, { value: 'it_IT', label: 'Italiano' }, { value: 'nl_NL', label: 'Nederlands' }, { value: 'nb_NO', label: 'Norsk bokmål' },
        { value: 'sv_SE', label: 'Svenska' }, { value: 'fi', label: 'Suomi' }, { value: 'pl_PL', label: 'Polski' }, { value: 'pt_PT', label: 'Português' },
        { value: 'pt_BR', label: 'Português do Brasil' }, { value: 'cs_CZ', label: 'Čeština' }, { value: 'tr_TR', label: 'Türkçe' }, { value: 'ru_RU', label: 'Русский' },
        { value: 'uk', label: 'Українська' }, { value: 'ja', label: '日本語' }, { value: 'zh_CN', label: '简体中文' }, { value: 'ko_KR', label: '한국어' },
    ],
};
const parseSettings = (data: any): RecipeSetting[] => {
    const out: RecipeSetting[] = [];
    for (const [key, raw] of Object.entries<any>(data.settings ?? {})) {
        if (!/^[a-z][\w-]{0,31}$/i.test(key)) throw new Error(`"${key}" isn't a setting name (letters, numbers, - and _).`);
        const v = raw && typeof raw === 'object' ? raw : { ask: String(raw ?? key) };
        const hostOnly = v['host-only'] === true;
        const from = v.from ? String(v.from) : undefined;
        if (from && !SETTING_LISTS[from]) throw new Error(`The setting ${key} is from "${from}", which gmAdmin doesn't know (it knows ${Object.keys(SETTING_LISTS).join(', ')}).`);
        const make = v.make ? String(v.make) : undefined;
        if (make && make !== 'wp-admin' && make !== 'admin') throw new Error(`The setting ${key}: "make: ${make}" isn't known (wp-admin).`);
        //a setting only for the host, with nothing to type, is on or off
        const kind: RecipeSetting['kind'] = v.type === 'check' || (v.type === undefined && hostOnly && !from && !make) ? 'check'
            : make ? 'admin' : from ? 'select' : 'text';
        out.push({
            key, ask: String(v.ask ?? key), kind, from, make, hint: String(v.hint ?? ''), hostOnly,
            default: kind === 'check' ? v.default !== false : v.default !== undefined ? String(v.default) : '',
        });
    }
    return out;
};
const parseSteps = (list: any[], settings: RecipeSetting[]): RecipeStep[] => list.map((s: any) => {
    const step: RecipeStep = typeof s === 'string' ? { run: s, hostOnly: false } : { run: String(s?.run ?? ''), if: s?.if ? String(s.if) : undefined, hostOnly: s?.['host-only'] === true };
    if (!step.run.trim()) throw new Error('A setup step has nothing to run.');
    if (step.if && !settings.some((x) => x.key === step.if)) throw new Error(`A setup step's "if: ${step.if}" isn't one of the settings.`);
    //a step that depends on a host-only setting is host-only too
    if (step.if && settings.find((x) => x.key === step.if)?.hostOnly) step.hostOnly = true;
    return step;
});

/** A folder a recipe gives the app or server: read-only, read and write, or emptied every time it starts */
export type FolderSlot = { key: string, kind: 'ro' | 'rw' | 'temp', to: string, ask: string, make: boolean };

/** readonly-folders / readwrite-folders / temp-folders and plan-only, the same for game and app recipes */
const parseSlots = (data: any): Pick<Recipe, 'slots' | 'planOnly'> => {
    const slots: FolderSlot[] = [];
    const seen = new Set<string>();
    for (const [field, kind] of [['readonly-folders', 'ro'], ['readwrite-folders', 'rw'], ['temp-folders', 'temp']] as const) {
        const list = data[field];
        if (list === undefined || list === null) continue;
        if (typeof list !== 'object' || Array.isArray(list)) throw new Error(`"${field}" must be a list of folders by name (films: { to: /media/films }).`);
        for (const [key, v] of Object.entries<any>(list)) {
            if (!/^[a-z0-9][\w-]{0,39}$/i.test(key)) throw new Error(`"${key}" isn't a folder name (letters, numbers, - and _).`);
            if (seen.has(key)) throw new Error(`The folder "${key}" is listed twice.`);
            seen.add(key);
            const to = String(v?.to ?? '').replace(/\/+$/, '');
            if (!to.startsWith('/') || to.split('/').some((x) => x === '..' || x === '.') || to === '') throw new Error(`The folder "${key}" needs "to": where it is seen inside (like /media/films).`);
            slots.push({ key, kind, to, ask: String(v?.ask ?? key).slice(0, 60), make: !!v?.make });
        }
    }
    const raw = data['plan-only'];
    const planOnly = raw === undefined || raw === null ? null : (Array.isArray(raw) ? raw : [raw]).map((x) => String(x).trim()).filter(Boolean);
    return { slots, planOnly: planOnly?.length ? planOnly : null };
};
export type RecipeIndexEntry = { id: string, name: string, description: string, url: string, game?: string, app?: string, kind?: 'pool', base?: RecipeIndexEntry };

const REMOTE_INDEX = 'https://raw.githubusercontent.com/MightyX3N/gmAdmin/main/recipes/index.json';
const recipesDir = () => path.join(txEnv.txaPath, 'recipes');

/** The recipes gmAdmin knows: the ones it ships, then newer ones published in the gmAdmin repo */
export const listRecipeIndex = async (): Promise<RecipeIndexEntry[]> => {
    //the host's own first: one with the id of gmAdmin's recipe is the host's changed copy of it
    const list: RecipeIndexEntry[] = [];
    try {
        for (const r of all<{ id: string, yaml: string }>('SELECT id, yaml FROM recipes ORDER BY created_at')) {
            let name = r.id, description = '', kind: 'pool' | undefined;
            try {
                const d = yaml.load(r.yaml) as any;
                name = String(d?.name ?? r.id);
                description = String(d?.description ?? '');
                if (d?.kind === 'pool') kind = 'pool';
            } catch { }
            list.push({ id: r.id, name, description, url: `host:${r.id}`, ...(kind ? { kind } : {}) });
        }
    } catch { }
    const hostCount = list.length;
    const builtin: RecipeIndexEntry[] = [];
    try {
        builtin.push(...JSON.parse(fs.readFileSync(path.join(recipesDir(), 'index.json'), 'utf8')));
    } catch { }
    try {
        const remote = await got(REMOTE_INDEX, { timeout: { request: 3000 } }).json<any[]>();
        for (const entry of Array.isArray(remote) ? remote : []) {
            if (!entry?.id || typeof entry.url !== 'string' || entry.url.startsWith('builtin:')) continue;
            if (!/^https:\/\//.test(entry.url)) continue;
            builtin.push(entry);
        }
    } catch { }
    for (const entry of builtin) {
        const own = list.findIndex((l) => l.id === entry.id);
        if (own === -1) list.push(entry);
        else if (own < hostCount) list.splice(own, 1, { ...list[own], base: entry });
    }
    //gmAdmin's recipes in their usual order, changed or not, then the host's
    const isBase = (e: RecipeIndexEntry) => builtin.some((b) => b.id === e.id);
    return [...list.filter(isBase).sort((a, b) => builtin.findIndex((x) => x.id === a.id) - builtin.findIndex((x) => x.id === b.id)), ...list.filter((e) => !isBase(e))];
};

/** Recipes the host turned off (gmAdmin's own and the host's): not offered when adding a server */
export const recipesOff = (): string[] => {
    try { return JSON.parse(getSetting('recipes_off', '[]')); } catch { return []; }
};
export const forgetRecipe = (id: string) => recipeCache.delete(id);

const recipeCache = new Map<string, Recipe>();
export const loadRecipe = async (id: string): Promise<Recipe> => {
    const cached = recipeCache.get(id);
    if (cached) return cached;
    const entry = (await listRecipeIndex()).find((e) => e.id === id);
    if (!entry) throw new Error(`There is no recipe "${id}".`);
    const recipe = parseRecipe(id, await recipeText(entry));
    recipeCache.set(id, recipe);
    return recipe;
};

/** A recipe's YAML as written */
export const recipeText = async (entry: RecipeIndexEntry): Promise<string> => {
    let raw: string;
    if (entry.url.startsWith('host:')) {
        const row = one<{ yaml: string }>('SELECT yaml FROM recipes WHERE id = ?', entry.url.slice(5));
        if (!row) throw new Error(`There is no recipe "${entry.id}".`);
        raw = row.yaml;
    } else if (entry.url.startsWith('builtin:')) {
        const file = entry.url.slice('builtin:'.length);
        if (!/^[\w.-]+$/.test(file)) throw new Error('Invalid recipe file.');
        raw = fs.readFileSync(path.join(recipesDir(), file), 'utf8');
    } else {
        raw = await got(entry.url, { timeout: { request: 10000 } }).text();
    }
    return raw;
};

/** The library game a recipe is for */
export const recipeLibraryEntry = (recipe: Pick<Recipe, 'game'>) => getLibrary(hostingConfig.eggsDir).find((e) => e.file === recipe.game);
export const recipeFitsGame = (recipe: Pick<Recipe, 'game'>, game: GameRow) => recipeLibraryEntry(recipe)?.uuid === game.uuid;

export const parseRecipe = (id: string, raw: string): Recipe => {
    const data = yaml.load(raw) as any;
    if (!data || typeof data !== 'object') throw new Error('The recipe is not valid YAML.');
    if (data.$engine !== 4) throw new Error('The recipe is not for this version of gmAdmin ($engine: 4).');
    if (typeof data.app === 'string' && data.app) return parseAppRecipe(id, data);
    //a pool recipe (several servers set up together): poolRecipes.ts reads it; checked here so it can be saved
    if (data.kind === 'pool') {
        const p = parsePoolRecipe(id, data);
        return { id, name: p.name, description: p.description, author: String(data.author ?? ''), game: '', variables: {}, tasks: [], workshop: [], slots: [], planOnly: null, pool: p };
    }
    if (typeof data.game !== 'string' || !data.game) throw new Error('The recipe does not say which game or app it is for.');
    const variables: Record<string, string> = {};
    for (const [k, v] of Object.entries(data.variables ?? {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`Invalid variable name "${k}".`);
        variables[k] = String(v);
    }
    const allTasks: RecipeTask[] = Array.isArray(data.tasks) ? data.tasks : [];
    //Workshop items (Garry's Mod) aren't installed by the node: they go on the server's Workshop list
    const workshop: string[] = Array.isArray(data.workshop) ? data.workshop.map(String) : [];
    for (const t of allTasks.filter((x) => x?.action === 'workshop_add')) {
        if (!Array.isArray((t as any).ids)) throw new Error('workshop_add needs "ids".');
        workshop.push(...(t as any).ids.map(String));
    }
    const tasks = allTasks.filter((x) => x?.action !== 'workshop_add');
    //checks every task now, so a broken recipe is found before a server is made with it
    compileTasks(tasks, { serverName: 'x' });
    return {
        id,
        name: String(data.name ?? id),
        description: String(data.description ?? ''),
        author: String(data.author ?? ''),
        game: data.game,
        variables,
        tasks,
        workshop: workshop.map((w) => /^\d+$/.test(w) ? w : /[?&]id=(\d+)/.exec(w)?.[1] ?? '').filter(Boolean),
        ...parseSlots(data),
    };
};


/** An app recipe: a store app, the folders it gets, and its first-time setup */
const parseAppRecipe = (id: string, data: any): Recipe => {
    const appFolders: NonNullable<Recipe['appFolders']> = {};
    for (const [key, v] of Object.entries<any>(data.folders ?? {})) {
        const make = Array.isArray(v?.make) ? v.make.map(String) : [];
        for (const m of make) if (!/^[\w .-]{1,64}$/.test(m) || m.startsWith('.')) throw new Error(`"${m}" isn't a folder name.`);
        const inside = String(v?.inside ?? '');
        if (!inside.startsWith('/')) throw new Error(`The folder ${key} needs "inside": where the app sees it (like /media).`);
        appFolders[key] = { ask: String(v?.ask ?? 'A folder'), make, inside: inside.replace(/\/+$/, '') };
    }
    const setup: Recipe['setup'] = {};
    const settings = parseSettings(data);
    const steps = Array.isArray(data.setup) ? parseSteps(data.setup, settings) : undefined;
    if (!Array.isArray(data.setup) && data.setup?.jellyfin) {
        const libs = Array.isArray(data.setup.jellyfin.libraries) ? data.setup.jellyfin.libraries : [];
        setup.jellyfin = {
            libraries: libs.map((l: any) => ({ name: String(l?.name ?? ''), type: String(l?.type ?? 'mixed'), folder: String(l?.folder ?? ''), slot: l?.slot ? String(l.slot) : undefined }))
                .filter((l: any) => l.name && (l.folder || l.slot)),
        };
    }
    return {
        id, name: String(data.name ?? id), description: String(data.description ?? ''), author: String(data.author ?? ''),
        game: '', variables: {}, tasks: [], workshop: [], app: String(data.app), appFolders, setup, settings, steps, ...parseSlots(data),
    };
};

/**
 * MARK: Tasks as shell
 * The install container runs bash (most installers) or ash (Alpine ones), so this is plain POSIX sh
 * with curl, tar, unzip and awk, which every installer image has.
 */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A path in the server's folder: relative, no .. */
const serverPath = (p: unknown, field: string, allowRoot = false) => {
    if (typeof p !== 'string') throw new Error(`"${field}" must be a path.`);
    const clean = p.replace(/\\/g, '/').replace(/^\.\/?/, '').replace(/\/+$/, '');
    if (clean.startsWith('/') || clean.split('/').some((part) => part === '..')) throw new Error(`"${field}" must stay inside the server's folder.`);
    if (!clean && !allowRoot) throw new Error(`"${field}" can't be the server's folder itself.`);
    return clean ? `/mnt/server/${clean}` : '/mnt/server';
};
const replaceVars = (s: string, vars: Record<string, string>) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
const githubRepo = /^(?:https?:\/\/github\.com\/|@)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;

const heredoc = (content: string) => {
    let tag = 'GMADMIN_RECIPE_EOF';
    while (content.includes(tag)) tag += '_';
    return { tag, content };
};

/** A small SteamCMD inside the install container (eggs that use SteamCMD already have one, this one is the recipe's) */
const ensureSteamcmd = [
    'if [ ! -x /tmp/gmadmin-steamcmd/steamcmd.sh ]; then',
    '    mkdir -p /tmp/gmadmin-steamcmd',
    '    curl -fsSL https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz | tar -xz -C /tmp/gmadmin-steamcmd',
    'fi',
].join('\n');
const steamcmdAppUpdate = (appid: number, dir: string) => [
    ensureSteamcmd,
    `mkdir -p ${q(dir)}`,
    //a fresh SteamCMD often fails its first install of an app and works when run again
    'for __gm_try in 1 2 3; do',
    `    HOME=/tmp/gmadmin-steamcmd /tmp/gmadmin-steamcmd/steamcmd.sh +force_install_dir ${q(dir)} +login anonymous +app_update ${appid} validate +quit 2>&1 | tee /tmp/gmadmin-steamcmd.log`,
    '    grep -q "Success! App" /tmp/gmadmin-steamcmd.log && break',
    `    [ "$__gm_try" = 3 ] && { echo "[gmAdmin] SteamCMD could not install app ${appid}"; exit 1; }`,
    '    sleep 3',
    'done',
].join('\n');

const compileTask = (task: RecipeTask, vars: Record<string, string>): string => {
    const t = task as any;
    switch (t.action) {
        case 'download_file': {
            if (typeof t.url !== 'string' || !/^https?:\/\//.test(t.url)) throw new Error('download_file needs a "url".');
            const dest = serverPath(t.path, 'path');
            return `mkdir -p "$(dirname ${q(dest)})"\ncurl -fsSL -o ${q(dest)} ${q(replaceVars(t.url, vars))}`;
        }
        case 'download_github': {
            const m = typeof t.src === 'string' && githubRepo.exec(t.src.trim());
            if (!m) throw new Error('download_github needs "src" like owner/repo or a github.com link.');
            const ref = t.ref ? String(t.ref) : '';
            if (ref && !/^[\w./-]+$/.test(ref)) throw new Error('Invalid "ref".');
            const sub = t.subpath ? String(t.subpath).replace(/^\/+|\/+$/g, '') : '';
            if (sub.split('/').some((p) => p === '..')) throw new Error('Invalid "subpath".');
            const dest = serverPath(t.dest, 'dest');
            const repo = `${m[1]}/${m[2]}`;
            const from = `/tmp/gmadmin-gh/repo${sub ? `/${sub}` : ''}`;
            //git when the installer has it (most do), else GitHub's tarball
            return [
                'rm -rf /tmp/gmadmin-gh && mkdir -p /tmp/gmadmin-gh',
                'if command -v git >/dev/null 2>&1; then',
                `    git clone -q --depth 1 ${ref ? `--branch ${q(ref)} ` : ''}${q(`https://github.com/${repo}.git`)} /tmp/gmadmin-gh/repo`,
                'else',
                '    mkdir -p /tmp/gmadmin-gh/tar',
                `    curl -fsSL ${q(`https://api.github.com/repos/${repo}/tarball${ref ? `/${ref}` : ''}`)} | tar -xz -C /tmp/gmadmin-gh/tar`,
                '    mv /tmp/gmadmin-gh/tar/* /tmp/gmadmin-gh/repo',
                'fi',
                `[ -d ${q(from)} ] && [ -n "$(ls -A ${q(from)} 2>/dev/null)" ] || { echo "[gmAdmin] ${repo}${sub ? ` has no ${sub} folder` : ' is empty'}"; exit 1; }`,
                `mkdir -p ${q(dest)}`,
                `cp -R ${q(from)}/. ${q(dest)}/`,
                `rm -rf ${q(`${dest}/.git`)} /tmp/gmadmin-gh`,
            ].join('\n');
        }
        case 'unzip': {
            const src = serverPath(t.src, 'src');
            const dest = serverPath(t.dest, 'dest', true);
            return `mkdir -p ${q(dest)}\nunzip -o -q ${q(src)} -d ${q(dest)}`;
        }
        case 'write_file': {
            if (typeof t.data !== 'string') throw new Error('write_file needs "data".');
            const file = serverPath(t.file, 'file');
            const { tag, content } = heredoc(replaceVars(t.data, vars));
            return `mkdir -p "$(dirname ${q(file)})"\ncat ${t.append ? '>>' : '>'} ${q(file)} <<'${tag}'\n${content.replace(/\n$/, '')}\n${tag}`;
        }
        case 'replace_string': {
            const files = (Array.isArray(t.file) ? t.file : [t.file]).map((f: unknown) => serverPath(f, 'file'));
            if (typeof t.search !== 'string' || !t.search || t.search.includes('\n')) throw new Error('replace_string needs a one-line "search".');
            if (typeof t.replace !== 'string') throw new Error('replace_string needs "replace".');
            //plain text, not a pattern: awk with index(), the strings passed in the environment so nothing is escaped
            return files.map((f: string) => [
                `GM_S=${q(t.search)} GM_R=${q(replaceVars(t.replace, vars))} awk 'BEGIN{s=ENVIRON["GM_S"];r=ENVIRON["GM_R"]}{o="";while((i=index($0,s))>0){o=o substr($0,1,i-1) r;$0=substr($0,i+length(s))}print o $0}' ${q(f)} > ${q(f)}.gmtmp`,
                `mv ${q(f)}.gmtmp ${q(f)}`,
            ].join('\n')).join('\n');
        }
        case 'ensure_dir':
            return `mkdir -p ${q(serverPath(t.path, 'path'))}`;
        case 'remove_path':
            return `rm -rf ${q(serverPath(t.path, 'path'))}`;
        case 'move_path':
        case 'copy_path': {
            const src = serverPath(t.src, 'src');
            const dest = serverPath(t.dest, 'dest');
            const lines = [`mkdir -p "$(dirname ${q(dest)})"`];
            if (t.action === 'move_path') lines.push(`rm -rf ${q(dest)}`, `mv ${q(src)} ${q(dest)}`);
            else lines.push(`cp -R ${q(src)} ${q(dest)}`);
            return lines.join('\n');
        }
        case 'steamcmd_app_update': {
            if (!Number.isInteger(t.appid)) throw new Error('steamcmd_app_update needs an "appid".');
            return steamcmdAppUpdate(t.appid, serverPath(t.path, 'path', true));
        }
        case 'mount_game': {
            //Garry's Mod: another Source game's content (CS:S for most RP maps), listed in garrysmod/cfg/mount.cfg
            if (!Number.isInteger(t.appid)) throw new Error('mount_game needs an "appid".');
            if (typeof t.game !== 'string' || !/^[\w-]+$/.test(t.game)) throw new Error('mount_game needs "game" (the content folder, like cstrike).');
            const dir = serverPath(t.path, 'path');
            //the game container sees the server's folder as /home/container
            const inGame = `${dir.replace(/^\/mnt\/server/, '/home/container')}/${t.game}`;
            const cfg = '/mnt/server/garrysmod/cfg/mount.cfg';
            return [
                steamcmdAppUpdate(t.appid, dir),
                `[ -d ${q(`${dir}/${t.game}`)} ] || { echo "[gmAdmin] The installed app has no ${t.game} folder"; exit 1; }`,
                `mkdir -p /mnt/server/garrysmod/cfg; [ -f ${cfg} ] || printf '"mountcfg"\\n{\\n}\\n' > ${cfg}`,
                //drops an old line for this game, then adds it before the block's closing brace (comments may contain braces)
                `GM_G=${q(t.game)} GM_L=${q(`\t"${t.game}"\t"${inGame}"`)} awk 'BEGIN{g=ENVIRON["GM_G"];l=ENVIRON["GM_L"]}{c=$0;sub(/\\/\\/.*/,"",c);gsub(/^[ \\t]+|[ \\t]+$/,"",c);if(index(c,"\\"" g "\\"")==1)next;if(!done&&open&&substr(c,1,1)=="}"){print l;done=1}if(index(c,"{"))open=1;print}' ${cfg} > ${cfg}.gmtmp`,
                `mv ${cfg}.gmtmp ${cfg}`,
                `echo "[gmAdmin] Mounted ${t.game}"`,
            ].join('\n');
        }
        default: {
            //a step added by a plugin
            const fromPlugin = pluginRecipeTask(String(t.action));
            if (fromPlugin) {
                if (!fromPlugin.validate(t)) throw new Error('invalid options');
                return String(fromPlugin.script(t, vars));
            }
            throw new Error(`Recipes can't use "${t.action}".`);
        }
    }
};

const pluginRecipeTask = (action: string) => {
    const find = () => (globalThis as any).txCore?.pluginManager?.recipeTasks?.get(action);
    try {
        const main = serverContext.main();
        return find() ?? (main ? serverContext.run(main, find) : undefined);
    } catch {
        return undefined;
    }
};

export const compileTasks = (tasks: RecipeTask[], vars: Record<string, string>) => tasks.map((task, i) => {
    try {
        return `echo "[gmAdmin] Recipe step ${i + 1} of ${tasks.length}: ${String(task.action).replace(/[^\w]/g, '')}"\n${compileTask(task, vars)}`;
    } catch (error) {
        throw new Error(`Recipe step ${i + 1} (${task?.action}): ${(error as Error).message}`);
    }
}).join('\n');


/**
 * MARK: Install script
 * What Wings runs when a server is installed: the game's own install, then the recipe's tasks.
 * The game's script runs as it is (its own shell, its own exit code); the recipe only runs when it worked.
 */
export const extraCa = () => {
    //For networks that inspect TLS with their own certificate authority: installs trust it too
    const file = process.env.GMADMIN_EXTRA_CA_FILE;
    if (!file) return '';
    try {
        return fs.readFileSync(file, 'utf8').trim();
    } catch (error) {
        console.warn(`GMADMIN_EXTRA_CA_FILE: ${(error as Error).message}`);
        return '';
    }
};

export const buildInstallScript = (
    gameScript: string,
    entrypoint: string,
    recipe: { tasks: RecipeTask[], name: string } | null,
    vars: Record<string, string>,
    opts: { chownTo?: string } = {},
) => {
    const ca = extraCa();
    const chownTo = opts.chownTo && /^\d+:\d+$/.test(opts.chownTo) ? opts.chownTo : undefined;
    if (!recipe?.tasks.length && !ca && !chownTo) return gameScript;
    const shell = /^[\w/.-]+$/.test(entrypoint) ? entrypoint : 'bash';
    const game = heredoc(gameScript.replace(/\r\n/g, '\n'));
    const lines = ['#!/bin/sh'];
    if (chownTo) {
        //eggs often end with chown -R root:root, which leaves the files unreadable for gmAdmin (and for the game
        //until Wings fixes them at start): whatever happens, they go to the user the game runs as, like Wings itself does
        lines.push(`trap 'chown -R ${chownTo} /mnt/server' EXIT`);
    }
    if (ca) {
        const c = heredoc(ca);
        lines.push(
            '#gmAdmin: the extra certificate authority (GMADMIN_EXTRA_CA_FILE)',
            'cat /etc/ssl/certs/ca-certificates.crt > /tmp/gmadmin-ca.pem 2>/dev/null || true',
            `cat >> /tmp/gmadmin-ca.pem <<'${c.tag}'\n${c.content}\n${c.tag}`,
            'export CURL_CA_BUNDLE=/tmp/gmadmin-ca.pem SSL_CERT_FILE=/tmp/gmadmin-ca.pem GIT_SSL_CAINFO=/tmp/gmadmin-ca.pem',
        );
    }
    lines.push(
        `cat > /tmp/gmadmin-game-install.sh <<'${game.tag}'\n${game.content}\n${game.tag}`,
        `${shell} /tmp/gmadmin-game-install.sh || exit $?`,
    );
    if (recipe?.tasks.length) {
        lines.push(
            `echo "[gmAdmin] The game is installed, now the recipe: ${recipe.name.replace(/["$`\\]/g, '')}"`,
            'set -e',
            compileTasks(recipe.tasks, vars),
            'echo "[gmAdmin] Recipe done."',
        );
    }
    return lines.join('\n') + '\n';
};
