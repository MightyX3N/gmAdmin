import { agentOf, agentRequest } from './agent';
import { listRecipeIndex, loadRecipe, recipesOff, type Recipe } from './recipes';
import { all, one, run } from './db';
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
export const keepOwnApp = (name: string, compose: string, page: unknown) => {
    const prev = one<OwnApp>('SELECT * FROM own_apps WHERE name = ?', name);
    if (prev) run('UPDATE own_apps SET compose = ?, page = ? WHERE id = ?', compose, JSON.stringify(page ?? {}), prev.id);
    else run('INSERT INTO own_apps (name, compose, page, for_accounts, created_at) VALUES (?, ?, ?, 0, ?)', name, compose, JSON.stringify(page ?? {}), Date.now());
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
};

/** Checks what the person gave a recipe, and makes its folders in the picked ones; returns the app's folders */
export const prepareAppRecipe = async (node: NodeRow, recipe: Recipe, inputs: RecipeInputs) => {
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

/**
 * After the app installed: its first-time setup (in the background; the app page is there already).
 * appUuid: gmAdmin's app, for its activity log.
 */
export const finishAppRecipe = async (node: NodeRow, agentAppId: string, jobId: string, recipe: Recipe, inputs: RecipeInputs, who: { userId: number, appId: number }) => {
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
