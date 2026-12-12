import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostingConfig } from './config';
import { agentOf, agentRequest } from './agent';
import { extraCa, listRecipeIndex, loadRecipe, recipesOff, SETTING_LISTS, type Recipe, type RecipeSetting } from './recipes';
import { all, getSetting, one, run, setSetting } from './db';
import { logActivity } from './activity';
import { UserError } from './servers';
import type { NodeRow } from './wings';
import consoleFactory from '@lib/console';
const console = consoleFactory('Hosting:AppRecipes');

/**
 * Ready-made apps (Add server → Apps): app recipes (a store app with its folders and first-time setup, like
 * "Jellyfin with your media") and the host's own apps (pasted compose files kept in the Library).
 */

//MARK: Your own apps
export type OwnApp = { id: number, name: string, compose: string, page: string, for_accounts: number, created_at: number };
export const listOwnApps = () => all<OwnApp>('SELECT * FROM own_apps ORDER BY name COLLATE NOCASE');
export const getOwnApp = (id: number) => one<OwnApp>('SELECT * FROM own_apps WHERE id = ?', id);
export const keepOwnApp = (name: string, compose: string, page: unknown, forAccounts?: boolean) => {
    const prev = one<OwnApp>('SELECT * FROM own_apps WHERE name = ?', name);
    if (prev) {
        run('UPDATE own_apps SET compose = ?, page = ? WHERE id = ?', compose, JSON.stringify(page ?? {}), prev.id);
        if (forAccounts !== undefined) run('UPDATE own_apps SET for_accounts = ? WHERE id = ?', forAccounts ? 1 : 0, prev.id);
        return prev.id;
    }
    return Number(run('INSERT INTO own_apps (name, compose, page, for_accounts, created_at) VALUES (?, ?, ?, ?, ?)', name, compose, JSON.stringify(page ?? {}), forAccounts ? 1 : 0, Date.now()).lastInsertRowid);
};

//MARK: App recipes
export const listAppRecipes = async () => {
    const off = recipesOff();
    const out: Recipe[] = [];
    for (const entry of await listRecipeIndex()) {
        if (off.includes(entry.id)) continue;
        try {
            const r = await loadRecipe(entry.id);
            if (r.app) out.push(r);
        } catch (error) {
            console.verbose.warn(`Recipe ${entry.id}: ${(error as Error).message}`);
        }
    }
    return out;
};

export type RecipeInputs = {
    /** for each of the recipe's folders: the folder picked (a network folder, or one on this machine) */
    folders: Record<string, { root: string, path: string }>;
    /** Jellyfin's admin */
    admin?: { name: string, password: string };
    /** the recipe's settings (settings:): text, a value from its list, on/off, or an admin { name, email, password } */
    settings?: Record<string, unknown>;
};
/** What the recipe's settings came to (checked) */
type SettingValues = Record<string, string | boolean | { name: string, email: string, password: string }>;

/**
 * Checks the recipe's settings. Host-only settings are used only for a host server; an account (or the API for an
 * account) sending one is refused.
 */
export const checkRecipeSettings = (recipe: Recipe, given: Record<string, unknown> | undefined, hostServer: boolean): SettingValues => {
    const out: SettingValues = {};
    const g = given && typeof given === 'object' ? given : {};
    for (const key of Object.keys(g)) {
        const s = recipe.settings?.find((x) => x.key === key);
        if (!s) throw new UserError(`${recipe.name} has no setting "${key}".`);
        if (s.hostOnly && !hostServer) throw new UserError(`"${s.ask}" is only for host servers.`);
    }
    for (const s of recipe.settings ?? []) {
        if (s.hostOnly && !hostServer) continue;
        const v = g[s.key];
        out[s.key] = checkSetting(s, v);
    }
    return out;
};
const checkSetting = (s: RecipeSetting, v: unknown) => {
    if (s.kind === 'check') return v === undefined ? s.default as boolean : v === true || v === 'true' || v === 1 || v === '1';
    if (s.kind === 'admin') {
        const a = (v && typeof v === 'object' ? v : {}) as any;
        const name = String(a.name ?? '').trim();
        const email = String(a.email ?? '').trim();
        const password = String(a.password ?? '');
        if (!/^[\w.@-]{1,60}$/.test(name)) throw new UserError(`Give the ${s.ask.toLowerCase()} a name (letters, numbers and . _ - @).`);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError(`Give the ${s.ask.toLowerCase()} an email address.`);
        if (password.length < 8) throw new UserError(`Give the ${s.ask.toLowerCase()} a password of at least 8 characters.`);
        return { name, email, password };
    }
    const text = String(v ?? s.default ?? '').trim();
    if (s.kind === 'select') {
        const list = SETTING_LISTS[s.from!] ?? [];
        if (!list.some((x) => x.value === text)) throw new UserError(`Pick a ${s.ask.toLowerCase()}.`);
        return text;
    }
    if (!text) throw new UserError(`Give a ${s.ask.toLowerCase()}.`);
    if (text.length > 200 || /[\r\n]/.test(text)) throw new UserError(`The ${s.ask.toLowerCase()} is too long, or has more than one line.`);
    return text;
};

/** Checks what the person gave a recipe, and makes its folders in the picked ones; returns the app's folders */
export const prepareAppRecipe = async (node: NodeRow, recipe: Recipe, inputs: RecipeInputs, hostServer = false) => {
    checkRecipeSettings(recipe, inputs.settings, hostServer);
    const folders: Record<string, { root: string, path: string }> = {};
    for (const [key, f] of Object.entries(recipe.appFolders ?? {})) {
        const picked = inputs.folders?.[key];
        if (!picked?.root) throw new UserError(`Pick the ${f.ask.toLowerCase()}.`);
        for (const name of f.make) {
            //already there: used as it is
            await agentRequest(node, 'POST', '/api/folders', { root: picked.root, path: picked.path ?? '', name }, 30_000).catch((error) => {
                if (!/exists|already/i.test((error as Error).message)) throw error;
            });
        }
        folders[key] = { root: picked.root, path: picked.path ?? '' };
    }
    if (recipe.setup?.jellyfin) {
        const a = inputs.admin;
        if (!a?.name?.trim() || !/^[\w.@-]{1,40}$/.test(a.name.trim())) throw new UserError('Give Jellyfin\'s admin a name (letters, numbers and . _ - @).');
        if (!a.password || a.password.length < 4) throw new UserError('Give Jellyfin\'s admin a password of at least 4 characters.');
    }
    return folders;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The install job finished (or failed) */
const waitJob = async (node: NodeRow, jobId: string) => {
    for (let i = 0; i < 900; i++) {
        const j = await agentRequest<any>(node, 'GET', `/api/jobs/${encodeURIComponent(jobId)}`, undefined, 10_000).catch(() => null);
        if (j?.error) throw new Error(`it didn't install: ${j.error}`);
        if (j?.done) return;
        await sleep(2000);
    }
    throw new Error('it took too long to install');
};

//MARK: Setup steps
/** Downloads a file once a week into gmAdmin's data (tools and plugins recipes put into apps) */
const downloadKept = async (url: string) => {
    const dir = path.join(hostingConfig.dataDir, 'downloads');
    const file = path.join(dir, crypto.createHash('sha256').update(url).digest('hex').slice(0, 16) + path.extname(new URL(url).pathname));
    try {
        if (Date.now() - fs.statSync(file).mtimeMs < 7 * 86400_000) return fs.readFileSync(file);
    } catch { }
    const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`${url} answered ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, buf);
    return buf;
};
type ExecOut = { code: number, out: string };
/** Splits a step into words like a shell would (quotes kept together); {{key}} is filled in each word afterwards */
export const splitWords = (line: string) => {
    const out: string[] = [];
    let cur = '';
    let quote = '';
    let has = false;
    for (const ch of line) {
        if (quote) {
            if (ch === quote) quote = '';
            else cur += ch;
        } else if (ch === '"' || ch === '\'') {
            quote = ch;
            has = true;
        } else if (/\s/.test(ch)) {
            if (cur || has) out.push(cur);
            cur = '';
            has = false;
        } else cur += ch;
    }
    if (quote) throw new Error(`A quote isn't closed in "${line}".`);
    if (cur || has) out.push(cur);
    return out;
};
const fill = (word: string, values: SettingValues) => word.replace(/\{\{\s*([\w-]+)(?:\.(name|email))?\s*\}\}/g, (_m, key: string, part?: string) => {
    const v = values[key];
    if (v === undefined) throw new Error(`{{${key}}} isn't one of its settings.`);
    if (typeof v === 'object') {
        if (!part) throw new Error(`{{${key}}} is an account: use {{${key}.name}} or {{${key}.email}}.`);
        return v[part as 'name' | 'email'];
    }
    return String(v);
});

/** The site's addresses: where people go (home), and where gmAdmin reaches it (internal) */
export const appAddresses = async (node: NodeRow, agentAppId: string, knownPort?: number) => {
    const d = await agentRequest<any>(node, 'GET', `/api/apps/${encodeURIComponent(agentAppId)}`, undefined, 15_000);
    const port = Number(d?.port) || knownPort || 0;
    if (!port) throw new Error('it has no page on the machine');
    const agentUrl = agentOf(node)?.url;
    if (!agentUrl) throw new Error('its machine has no agent');
    const u = new URL(agentUrl);
    const host = u.hostname.includes(':') && !u.hostname.startsWith('[') ? `[${u.hostname}]` : u.hostname;
    const internal = `http://${host}:${port}`;
    const net = d?.net ?? {};
    const outside = typeof net.address?.url === 'string' && net.address.url.includes('://') && net.way !== 'home' ? net.address.url : '';
    const home = outside || net.address?.home || `http://${net.hostIp || node.public_ip || host}:${port}`;
    return { home: String(home).replace(/\/$/, ''), internal };
};

/**
 * How an app's recipe setup is going, shown on the app's page: running (with the step), done, or failed (with why).
 * What it was set up with stays only until it is done, for Try again.
 */
export type RecipeSetupState = { recipe: string, recipeId?: string, state: 'running' | 'done' | 'failed', step?: string, error?: string, at: number };
const setupKey = (appUuid: string) => `recipe_setup_${appUuid}`;
type SetupSaved = RecipeSetupState & { job?: string, inputs?: RecipeInputs, hostServer?: boolean };
const setupSaved = (appUuid: string): SetupSaved | null => {
    try { return JSON.parse(getSetting(setupKey(appUuid)) || 'null'); } catch { return null; }
};
const saveSetup = (appUuid: string | undefined, change: Partial<SetupSaved>) => {
    if (!appUuid) return;
    const now = setupSaved(appUuid) ?? { recipe: '', state: 'running', at: Date.now() };
    const next = { ...now, ...change, at: Date.now() };
    //what it was set up with (an admin password among them) only stays while it may be needed again
    if (next.state === 'done') { delete next.inputs; delete next.error; delete next.step; }
    setSetting(setupKey(appUuid), JSON.stringify(next));
};
/** For the app's page: how its setup is going (null: it has no recipe setup) */
export const recipeSetupOf = (appUuid: string): RecipeSetupState | null => {
    const s = setupSaved(appUuid);
    return s ? { recipe: s.recipe, state: s.state, step: s.step, error: s.error, at: s.at } : null;
};
export const forgetRecipeSetup = (appUuid: string) => setSetting(setupKey(appUuid), '');

/**
 * Runs an app recipe's setup steps after it installed: commands in the app (wp: WP-CLI, fetched into the app if
 * it doesn't have it, run as the web server's user), and gmAdmin's own steps (gmadmin-…), done last together.
 */
const runRecipeSteps = async (node: NodeRow, agentAppId: string, jobId: string, recipe: Recipe, inputs: RecipeInputs, who: { userId: number, appId: number, appUuid?: string, hostServer?: boolean }) => {
    const done: string[] = [];
    const step_ = (text: string) => saveSetup(who.appUuid, { step: text });
    saveSetup(who.appUuid, { recipe: recipe.name, recipeId: recipe.id, state: 'running', step: 'Waiting for it to install', error: '', job: jobId, inputs, hostServer: !!who.hostServer });
    try {
        const values = checkRecipeSettings(recipe, inputs.settings, !!who.hostServer);
        //(Try again: it installed long ago, and the agent may not remember the job any more)
        if (jobId) await waitJob(node, jobId);
        const exec = (cmd: string[], o: { user?: string, stdin?: string, file?: Buffer, env?: Record<string, string>, timeout?: number } = {}) =>
            agentRequest<ExecOut>(node, 'POST', `/api/apps/${encodeURIComponent(agentAppId)}/exec`, {
                cmd, user: o.user ?? '', stdin: o.stdin ?? '', stdinBase64: o.file ? o.file.toString('base64') : '', env: o.env ?? {}, timeout: o.timeout ?? 600,
            }, ((o.timeout ?? 600) + 30) * 1000).catch((error) => {
                //an agent from before gmAdmin could run commands in apps answers that it doesn't know the address
                if (/open gmAdmin instead/.test((error as Error).message)) throw new Error('The agent on this machine is older than this gmAdmin, so it can\'t run the setup. Restart gmAdmin: it updates the agent when it starts. Then press Try again.');
                throw error;
            });
        //a file gmAdmin downloads (and keeps a week) and gives to the app: the app itself may not reach the internet
        const putFile = async (url: string, to: string, user: string) => {
            const file = await downloadKept(url);
            const r = await exec(['sh', '-c', `cat > ${to}`], { user, file, timeout: 120 });
            if (r.code !== 0) throw new Error(`${path.basename(to)} couldn't be put in the app: ${r.out.trim().slice(-300)}`);
        };
        //the main website: the machine's own address (port 80) goes to it, before WordPress learns its address
        if (who.hostServer && values.main === true) {
            step_('Making it the main website');
            await agentRequest(node, 'PUT', `/api/apps/${encodeURIComponent(agentAppId)}/main`, { on: true }, 120_000);
        }
        const addr = await appAddresses(node, agentAppId);
        const wpEnv = { WP_CLI_CACHE_DIR: '/tmp/wp-cli-cache', HOME: '/tmp' };
        let wpReady = false;
        const wp = async (args: string[], stdin = '') => {
            if (!wpReady) {
                //WP-CLI (wp-cli.org, MIT) into the app, if its image doesn't have it
                const has = await exec(['sh', '-c', 'command -v wp'], { user: 'root', timeout: 60 });
                if (has.code !== 0) {
                    await putFile('https://raw.githubusercontent.com/wp-cli/builds/gh-pages/phar/wp-cli.phar', '/usr/local/bin/wp', 'root');
                    const x = await exec(['chmod', '755', '/usr/local/bin/wp'], { user: 'root', timeout: 60 });
                    if (x.code !== 0) throw new Error(`WP-CLI couldn't be set up: ${x.out.trim().slice(-300)}`);
                }
                //WordPress's files and database are ready (the image copies WordPress in when it first starts)
                let last = '';
                for (let i = 0; i < 90 && !wpReady; i++) {
                    const r = await exec(['wp', 'core', 'is-installed'], { user: 'www-data', env: wpEnv, timeout: 60 }).catch((e) => ({ code: -1, out: (e as Error).message }));
                    //not installed yet answers 1 with no error (PHP notices aside); no database or no files yet answer an Error
                    if (r.code === 0 || (r.code === 1 && !/^Error:/m.test(r.out))) wpReady = true;
                    else {
                        last = r.out.trim();
                        await sleep(3000);
                    }
                }
                if (!wpReady) throw new Error(`WordPress didn't get ready: ${last.slice(-300)}`);
                //a network that inspects TLS with its own certificate authority (GMADMIN_EXTRA_CA_FILE): WordPress
                //trusts it too, so it can download languages and plugins
                const ca = extraCa();
                if (ca) await exec(['sh', '-c', 'f=wp-includes/certificates/ca-bundle.crt; grep -q "gmAdmin extra CA" $f || { printf "\\n# gmAdmin extra CA\\n" >> $f; cat >> $f; }'], { user: 'root', stdin: `${ca}\n`, timeout: 60 });
            }
            const r = await exec(['wp', ...args], { user: 'www-data', env: wpEnv, stdin, timeout: 600 });
            if (r.code !== 0) throw new Error(`"wp ${args.slice(0, 3).join(' ')}" failed: ${r.out.trim().slice(-400)}`);
            return r.out;
        };
        const own = new Set<string>();
        for (const step of recipe.steps ?? []) {
            if (step.hostOnly && !who.hostServer) continue;
            if (step.if && values[step.if] !== true) continue;
            if (step.run.startsWith('gmadmin-')) {
                own.add(step.run);
                continue;
            }
            const words = splitWords(step.run).map((w) => fill(w, values));
            step_(words.slice(0, 3).join(' '));
            if (words[0] === 'wp') {
                const args = words.slice(1);
                let stdin = '';
                //wp core install: gmAdmin adds the address, title and admin (the password goes in on its own, not as a word)
                if (args[0] === 'core' && args[1] === 'install') {
                    const has = (k: string) => args.some((a) => a.startsWith(`--${k}=`) || a === `--${k}`);
                    const admin = Object.values(values).find((v) => typeof v === 'object') as { name: string, email: string, password: string } | undefined;
                    if (!has('url')) args.push(`--url=${addr.home}`);
                    if (!has('title') && typeof values.title === 'string') args.push(`--title=${values.title}`);
                    if (admin) {
                        if (!has('admin_user')) args.push(`--admin_user=${admin.name}`);
                        if (!has('admin_email')) args.push(`--admin_email=${admin.email}`);
                        if (!has('admin_password')) {
                            args.push('--prompt=admin_password');
                            stdin = `${admin.password}\n`;
                        }
                    }
                    if (!has('skip-email')) args.push('--skip-email');
                }
                await wp(args, stdin);
            } else {
                const r = await exec(words);
                if (r.code !== 0) throw new Error(`"${words.slice(0, 3).join(' ')}" failed: ${r.out.trim().slice(-400)}`);
            }
            done.push(step.run);
        }
        if (own.size) {
            step_('Sign in with gmAdmin and roles');
            const unknown = [...own].filter((x) => !['gmadmin-signin', 'gmadmin-roles', 'gmadmin-accounts'].includes(x));
            if (unknown.length) throw new Error(`gmAdmin has no step ${unknown.join(', ')}.`);
            if (!who.hostServer || !who.appUuid) throw new Error('gmAdmin\'s own steps are only for host servers.');
            const { wpSiteSettings, writeWpPlugin, wpConnected } = await import('./wordpress');
            const app = one<{ name: string }>('SELECT name FROM apps WHERE uuid = ?', who.appUuid);
            const steps = { signin: own.has('gmadmin-signin'), roles: own.has('gmadmin-roles'), accounts: own.has('gmadmin-accounts') };
            //the site reaches gmAdmin on its own machine through gmadmin.host, else at gmAdmin's address
            const gmadminInternal = node.local ? `http://gmadmin.host:${hostingConfig.panelPort()}` : hostingConfig.peopleUrl();
            const { settings, site } = await wpSiteSettings({ appId: who.appUuid, name: app?.name ?? recipe.name, home: addr.home, internal: addr.internal, gmadminInternal, steps });
            if (steps.signin) {
                //OpenID Connect Generic Client, from wordpress.org
                await putFile('https://downloads.wordpress.org/plugin/daggerhart-openid-connect-generic.zip', '/tmp/openid-connect-generic.zip', 'www-data');
                await wp(['plugin', 'install', '/tmp/openid-connect-generic.zip', '--activate', '--force']);
                //WordPress keeps it up to date (gmAdmin's plugin keeps it on)
                await wp(['plugin', 'auto-updates', 'enable', 'daggerhart-openid-connect-generic']);
            }
            await wp(['option', 'update', 'gmadmin_settings', '--format=json', '--autoload=yes'], JSON.stringify(settings));
            //gmAdmin's plugin is a must-use plugin: it can't be turned off or deleted, and gmAdmin keeps it up to date
            await writeWpPlugin(exec);
            await wpConnected(site, steps.roles);
            done.push(...own);
        }
        logActivity({ userId: who.userId, event: 'app.recipe', details: `${recipe.name}: set up (${done.join(' · ')})` });
        saveSetup(who.appUuid, { state: 'done' });
    } catch (error) {
        console.warn(`${recipe.name}: ${(error as Error).message}`);
        saveSetup(who.appUuid, { state: 'failed', error: (error as Error).message });
        logActivity({ userId: who.userId, event: 'app.recipe', details: `${recipe.name}: the setup didn't finish: ${(error as Error).message}` });
    }
};

/** Try again: the setup steps once more, with what it was set up with (the steps can run twice) */
export const retryAppRecipe = async (node: NodeRow, agentAppId: string, who: { userId: number, appId: number, appUuid: string }) => {
    const saved = setupSaved(who.appUuid);
    if (!saved || saved.state !== 'failed' || !saved.inputs) throw new UserError('There is nothing to try again.');
    //the app's page shows it is being set up right away
    saveSetup(who.appUuid, { state: 'running', step: 'Starting', error: '' });
    const recipe = (await listAppRecipes()).find((r) => r.id === saved.recipeId);
    if (!recipe) {
        saveSetup(who.appUuid, { state: 'failed', error: `The recipe ${saved.recipe} isn't here any more.` });
        throw new UserError(`The recipe ${saved.recipe} isn't here any more.`);
    }
    void runRecipeSteps(node, agentAppId, '', recipe, saved.inputs, { ...who, hostServer: !!saved.hostServer });
};

/**
 * After the app installed: its first-time setup (in the background; the app page is there already).
 * appUuid: gmAdmin's app, for its activity log.
 */
export const finishAppRecipe = async (node: NodeRow, agentAppId: string, jobId: string, recipe: Recipe, inputs: RecipeInputs, who: { userId: number, appId: number, appUuid?: string, hostServer?: boolean }) => {
    if (recipe.steps?.length) return runRecipeSteps(node, agentAppId, jobId, recipe, inputs, who);
    if (!recipe.setup?.jellyfin) return;
    try {
        //the install first
        for (let i = 0; i < 900; i++) {
            const j = await agentRequest<any>(node, 'GET', `/api/jobs/${encodeURIComponent(jobId)}`, undefined, 10_000).catch(() => null);
            if (j?.error) throw new Error(`it didn't install: ${j.error}`);
            if (j?.done) break;
            await sleep(2000);
        }
        const app = await agentRequest<any>(node, 'GET', `/api/apps/${encodeURIComponent(agentAppId)}`, undefined, 15_000);
        const port = Number(app?.port) || 0;
        if (!port) throw new Error('it has no page on the machine');
        //the app is on the same machine as its agent
        const agentUrl = agentOf(node)?.url;
        if (!agentUrl) throw new Error('its machine has no agent');
        const u = new URL(agentUrl);
        const base = `http://${u.hostname.includes(':') && !u.hostname.startsWith('[') ? `[${u.hostname}]` : u.hostname}:${port}`;
        await jellyfinSetup(base, inputs.admin!, recipe.setup.jellyfin.libraries.map((l) => {
            //a library on one of the recipe's folders (readonly-folders...), or a folder in its picked folder
            const slot = l.slot ? recipe.slots.find((s) => s.key === l.slot) : undefined;
            if (slot) return { ...l, path: slot.to };
            const [key, f] = Object.entries(recipe.appFolders ?? {})[0] ?? [];
            return { ...l, path: key ? `${f.inside}/${l.folder}` : `/media/${l.folder}` };
        }));
        logActivity({ userId: who.userId, event: 'app.recipe', details: `${recipe.name}: Jellyfin is set up (admin ${inputs.admin!.name}, ${recipe.setup.jellyfin.libraries.map((l) => l.name).join(', ')})` });
    } catch (error) {
        console.warn(`${recipe.name}: ${(error as Error).message}`);
        logActivity({ userId: who.userId, event: 'app.recipe', details: `${recipe.name}: the setup didn't finish: ${(error as Error).message}` });
    }
};

/** Jellyfin's first-time setup through its own API: language, the admin, then the libraries */
export const jellyfinSetup = async (base: string, admin: { name: string, password: string }, libraries: { name: string, type: string, path: string }[]) => {
    const call = async (method: string, p: string, body?: unknown, token?: string) => {
        const auth = `MediaBrowser Client="gmAdmin", Device="gmAdmin", DeviceId="gmadmin-setup", Version="1.0"${token ? `, Token="${token}"` : ''}`;
        const r = await fetch(`${base}${p}`, {
            method, headers: { 'Content-Type': 'application/json', Authorization: auth, 'X-Emby-Authorization': auth },
            body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
        });
        if (!r.ok) throw new Error(`Jellyfin answered ${r.status} to ${p}`);
        const t = await r.text();
        return t ? JSON.parse(t) : null;
    };
    //it starts slowly the first time
    let info: any = null;
    for (let i = 0; i < 120 && !info; i++) {
        info = await call('GET', '/System/Info/Public').catch(() => null);
        if (!info) await sleep(3000);
    }
    if (!info) throw new Error('Jellyfin didn\'t answer');
    if (!info.StartupWizardCompleted) {
        await call('POST', '/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' });
        await call('GET', '/Startup/User');
        await call('POST', '/Startup/User', { Name: admin.name, Password: admin.password });
        await call('POST', '/Startup/RemoteAccess', { EnableRemoteAccess: true, EnableAutomaticPortMapping: false });
        await call('POST', '/Startup/Complete');
    }
    const login = await call('POST', '/Users/AuthenticateByName', { Username: admin.name, Pw: admin.password });
    const token = login?.AccessToken;
    if (!token) throw new Error('Jellyfin didn\'t let the admin log in');
    const have = (await call('GET', '/Library/VirtualFolders', undefined, token) ?? []).map((f: any) => f.Name);
    for (const l of libraries) {
        if (have.includes(l.name)) continue;
        const q = new URLSearchParams({ name: l.name, collectionType: l.type, refreshLibrary: 'true' });
        q.append('paths', l.path);
        await call('POST', `/Library/VirtualFolders?${q}`, { LibraryOptions: {} }, token);
    }
};
