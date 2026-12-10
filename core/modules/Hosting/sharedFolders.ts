/**
 * The host's shared folders, and the folders recipes give apps and game servers.
 *
 * A shared folder is a folder on one machine (one of its own folders, or one of its network folders), shared
 * read-only (the default) or read and write. Recipes say which folders an app or a server gets:
 *   readonly-folders:  { films: { to: /media/films, ask: Films } }
 *   readwrite-folders: { uploads: { to: /data/uploads } }
 *   temp-folders:      { cache: { to: /cache } }          (emptied every time it starts, not backed up)
 * Each read-only or read-and-write folder is filled with a shared folder, or a new folder of its own. Apps and
 * servers that get a shared folder go on its machine: Docker and Wings only give a container folders on their
 * own machine.
 *
 * Apps: the machine's agent mounts the folders (see agent/internal/apps/mounts.go).
 * Game servers: Wings mounts them; the agent puts each shared folder at /var/lib/pelican/shared/sf-<id>
 * (bound, read-only when shared read-only) and makes the temporary ones under /var/lib/pelican/temp.
 */
import { all, getSetting, one, run, setSetting } from './db';
import { agentOf, agentRequest } from './agent';
import { UserError } from './servers';
import type { NodeRow } from './wings';
import type { FolderSlot, Recipe } from './recipes';
import consoleFactory from '@lib/console';
const console = consoleFactory('Hosting:SharedFolders');

export type SharedFolder = { id: number, name: string, node_id: number, root: string, path: string, mode: 'ro' | 'rw', created_at: number };
/** A folder an app or server got from its recipe */
export type GivenFolder = { key: string, label: string, kind: FolderSlot['kind'], to: string, shared?: number, own?: boolean, root?: string, path?: string, readOnly: boolean };

export const WINGS_SHARED = '/var/lib/pelican/shared';
export const WINGS_TEMP = '/var/lib/pelican/temp';
export const wingsSharedName = (id: number) => `sf-${id}`;
/** a recipe's folder name as a folder name on the machine */
export const tempName = (key: string) => key.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '').slice(0, 60) || 'temp';

export const listShared = () => all<SharedFolder>('SELECT * FROM shared_folders ORDER BY name COLLATE NOCASE');
export const getShared = (id: number) => one<SharedFolder>('SELECT * FROM shared_folders WHERE id = ?', id);

const nodeName = (n: NodeRow | undefined) => !n ? '?' : n.local ? 'This machine' : n.name;
const givenOf = (raw: string | null | undefined): GivenFolder[] => { try { return JSON.parse(raw || '[]'); } catch { return []; } };

/** What uses a shared folder: servers and apps */
export const sharedUse = (id: number) => {
    const servers = all<{ folders: string, name: string }>('SELECT folders, name FROM servers').filter((s) => givenOf(s.folders).some((g) => g.shared === id));
    const apps = all<{ folders: string, name: string }>('SELECT folders, name FROM apps').filter((s) => givenOf(s.folders).some((g) => g.shared === id));
    return { servers: servers.length, apps: apps.length };
};

/** "UGREEN-NAS / Media / Films": a folder as the folder picker names it */
const whereText = async (node: NodeRow, root: string, path: string) => {
    let label = root === 'local' ? 'This machine\'s folders' : root;
    try {
        const roots = await agentRequest<{ id: string, label: string }[]>(node, 'GET', '/api/folders/roots', undefined, 10_000);
        label = root === 'local' ? 'This machine\'s folders' : roots.find((r) => r.id === root)?.label?.replace(/ \(network folder\)$/, '') ?? label;
    } catch { }
    return [label, ...path.split('/').filter(Boolean)].join(' / ');
};

export const sharedPublic = async (f: SharedFolder) => {
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', f.node_id);
    return {
        id: f.id, name: f.name, nodeId: f.node_id, node: nodeName(node), root: f.root, path: f.path, mode: f.mode,
        where: `${nodeName(node)} · ${node ? await whereText(node, f.root, f.path) : f.path}`,
        usedBy: sharedUse(f.id),
    };
};
/** What anyone adding an app or server sees of the shared folders (never where they are) */
export const sharedForPicking = () => listShared().map((f) => ({ id: f.id, name: f.name, mode: f.mode, nodeId: f.node_id }));

const cleanName = (raw: unknown) => {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 60) throw new UserError('Give the shared folder a name (up to 60 characters).');
    return name;
};
const cleanMode = (raw: unknown): 'ro' | 'rw' => raw === 'rw' ? 'rw' : 'ro';

/** Puts the folder where game servers on its machine can get it (and checks the folder is there) */
const bindForWings = async (node: NodeRow, f: Pick<SharedFolder, 'id' | 'root' | 'path' | 'mode'>) => {
    if (!agentOf(node)) throw new UserError(`${nodeName(node)} has no agent: shared folders need gmAdmin's agent on the machine.`);
    await agentRequest(node, 'PUT', `/api/wings/shared/${wingsSharedName(f.id)}`, { root: f.root, path: f.path, readOnly: f.mode === 'ro' }, 30_000);
};

export const addShared = async (b: any) => {
    const name = cleanName(b?.name);
    if (one('SELECT id FROM shared_folders WHERE name = ? COLLATE NOCASE', name)) throw new UserError('There is a shared folder with that name already.');
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', Number(b?.nodeId));
    if (!node) throw new UserError('Pick the machine the folder is on.');
    const root = String(b?.root ?? '');
    const path = String(b?.path ?? '').replace(/\/+$/, '');
    if (!root) throw new UserError('Pick the folder.');
    const mode = cleanMode(b?.mode);
    const id = Number(run('INSERT INTO shared_folders (name, node_id, root, path, mode, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        name, node.id, root, path, mode, Date.now()).lastInsertRowid);
    try {
        await bindForWings(node, { id, root, path, mode });
    } catch (error) {
        run('DELETE FROM shared_folders WHERE id = ?', id);
        throw error instanceof UserError ? error : new UserError((error as Error).message);
    }
    return getShared(id)!;
};

export const editShared = async (id: number, b: any) => {
    const f = getShared(id);
    if (!f) throw new UserError('No such shared folder.');
    const name = b?.name !== undefined ? cleanName(b.name) : f.name;
    if (one('SELECT id FROM shared_folders WHERE name = ? COLLATE NOCASE AND id != ?', name, id)) throw new UserError('There is a shared folder with that name already.');
    const mode = b?.mode !== undefined ? cleanMode(b.mode) : f.mode;
    if (mode !== f.mode) {
        const use = sharedUse(id);
        //apps keep the folder as they got it; servers get the change when they start next
        if (use.apps) throw new UserError(`${use.apps} app${use.apps === 1 ? ' has' : 's have'} it: its access can't change while apps use it.`);
        if (mode === 'ro' && givenOfAll().some((g) => g.shared === id && g.kind === 'rw')) {
            throw new UserError('A server uses it as a folder it writes to: it has to stay read and write.');
        }
        const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', f.node_id)!;
        await bindForWings(node, { ...f, mode });
    }
    run('UPDATE shared_folders SET name = ?, mode = ? WHERE id = ?', name, mode, id);
    return getShared(id)!;
};
const givenOfAll = () => all<{ folders: string }>('SELECT folders FROM servers').flatMap((s) => givenOf(s.folders));

export const removeShared = async (id: number) => {
    const f = getShared(id);
    if (!f) return;
    const use = sharedUse(id);
    if (use.servers || use.apps) {
        throw new UserError(`It's used by ${[use.servers && `${use.servers} server${use.servers === 1 ? '' : 's'}`, use.apps && `${use.apps} app${use.apps === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}: remove ${use.servers + use.apps === 1 ? 'it' : 'them'} first.`);
    }
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', f.node_id);
    if (node && agentOf(node)) await agentRequest(node, 'DELETE', `/api/wings/shared/${wingsSharedName(id)}`, undefined, 30_000).catch((e) => console.warn(`unbind ${f.name}: ${(e as Error).message}`));
    run('DELETE FROM shared_folders WHERE id = ?', id);
};

//MARK: Recipes: who may use one, and what each folder is filled with by default
type RecipeSettings = { plans?: number[] | null, folders?: Record<string, 'ask' | 'own' | number> };
const allRecipeSettings = (): Record<string, RecipeSettings> => { try { return JSON.parse(getSetting('recipe_settings') || '{}'); } catch { return {}; } };
export const recipeSettings = (id: string): RecipeSettings => allRecipeSettings()[id] ?? {};
export const saveRecipeSettings = (id: string, b: any, recipe: Recipe) => {
    const all_ = allRecipeSettings();
    const plans = b?.plans === null || b?.plans === undefined ? null : (Array.isArray(b.plans) ? b.plans.map(Number).filter((n: number) => Number.isInteger(n)) : null);
    const folders: RecipeSettings['folders'] = {};
    for (const slot of recipe.slots.filter((s) => s.kind !== 'temp')) {
        const v = b?.folders?.[slot.key];
        if (v === 'own' || v === 'ask') folders[slot.key] = v;
        else if (Number.isInteger(Number(v)) && getShared(Number(v))) {
            const f = getShared(Number(v))!;
            if (slot.kind === 'rw' && f.mode !== 'rw') throw new UserError(`${f.name} is shared read-only: ${slot.ask} is a folder it writes to.`);
            folders[slot.key] = f.id;
        }
    }
    all_[id] = { plans, folders };
    setSetting('recipe_settings', JSON.stringify(all_));
};

/** The plans that may use a recipe (null: everyone): the host's choice, else the recipe's plan-only by name */
export const recipePlans = (recipe: Recipe): number[] | null => {
    const set = recipeSettings(recipe.id);
    if (set.plans !== undefined) return set.plans;
    if (!recipe.planOnly) return null;
    const names = recipe.planOnly.map((n) => n.toLowerCase());
    return all<{ id: number, name: string }>('SELECT id, name FROM plans').filter((p) => names.includes(p.name.toLowerCase())).map((p) => p.id);
};
/** Refuses a recipe the account's plan may not use (the host can always use it) */
export const checkRecipePlan = (recipe: Recipe, isHost: boolean, planId: number | null) => {
    if (isHost) return;
    const plans = recipePlans(recipe);
    if (plans === null) return;
    if (planId === null || !plans.includes(planId)) {
        const names = all<{ name: string }>(`SELECT name FROM plans WHERE id IN (${plans.map(Number).join(',') || '0'})`).map((p) => p.name);
        throw new UserError(`${recipe.name} is only for ${names.length ? names.join(' or ') : 'some plans'}.`);
    }
};

/**
 * What each of a recipe's folders is filled with: the picks given (shared folder id, own, or for the host on an
 * app a folder picked anywhere on the machine), else the host's default for the recipe. Also says the machine
 * the shared folders are on (they must all be on one).
 */
export const fillSlots = (recipe: Recipe, picks: Record<string, any> | undefined, opts: { isHost: boolean, forApp: boolean }) => {
    const defaults = recipeSettings(recipe.id).folders ?? {};
    const out: GivenFolder[] = [];
    let nodeId: number | null = null;
    for (const slot of recipe.slots) {
        if (slot.kind === 'temp') {
            out.push({ key: slot.key, label: slot.ask, kind: 'temp', to: slot.to, readOnly: false });
            continue;
        }
        const def = defaults[slot.key];
        let pick = picks?.[slot.key];
        //the host fixed it: accounts can't change it
        if (typeof def === 'number' && !opts.isHost) pick = { shared: def };
        if (!pick) pick = typeof def === 'number' ? { shared: def } : { own: true };
        if (pick.shared !== undefined) {
            const f = getShared(Number(pick.shared));
            if (!f) throw new UserError(`The shared folder for ${slot.ask} isn't there any more.`);
            if (slot.kind === 'rw' && f.mode !== 'rw') throw new UserError(`${f.name} is shared read-only, and ${slot.ask} is a folder it writes to.`);
            if (nodeId !== null && nodeId !== f.node_id) throw new UserError('The shared folders picked are on different machines: they have to be on one.');
            nodeId = f.node_id;
            out.push({ key: slot.key, label: f.name, kind: slot.kind, to: slot.to, shared: f.id, root: f.root, path: f.path, readOnly: slot.kind === 'ro' || f.mode === 'ro' });
        } else if (pick.root && opts.isHost && opts.forApp) {
            //the host's own pick: any folder on the machine (like the folder picker on other recipes)
            out.push({ key: slot.key, label: slot.ask, kind: slot.kind, to: slot.to, root: String(pick.root), path: String(pick.path ?? ''), readOnly: slot.kind === 'ro' });
        } else {
            if (!opts.forApp && !slot.to.startsWith('/home/container/')) {
                throw new UserError(`${slot.ask} is outside the server's own folder (${slot.to}): it can only be a shared folder.`);
            }
            out.push({ key: slot.key, label: slot.ask, kind: slot.kind, to: slot.to, own: true, readOnly: slot.kind === 'ro' && opts.forApp });
        }
    }
    return { folders: out, nodeId };
};

/** The folders as the agent mounts them in an app */
export const appMounts = (folders: GivenFolder[]) => folders.map((g) => ({
    key: g.key, label: g.label, kind: g.kind, to: g.to, root: g.root ?? '', path: g.path ?? '', readOnly: g.readOnly,
    shared: g.shared ? getShared(g.shared)?.name ?? '' : '',
}));

//MARK: Game servers
export const serverFolders = (raw: string | null | undefined) => givenOf(raw);

/** Wings' mounts for a server: its shared and temporary folders (its own are in its own folder already) */
export const wingsMounts = (server: { uuid: string, folders?: string | null }) => givenOf(server.folders).flatMap((g) => {
    if (g.kind === 'temp') return [{ source: `${WINGS_TEMP}/${server.uuid}/${tempName(g.key)}`, target: g.to, read_only: false }];
    if (g.shared) return [{ source: `${WINGS_SHARED}/${wingsSharedName(g.shared)}`, target: g.to, read_only: g.readOnly }];
    return [];
});

/**
 * Before a server starts: its temporary folders made empty, its own folders made (in its own folder).
 * uid/gid: the user its container runs as.
 */
export const prepareServerFolders = async (node: NodeRow, server: { uuid: string, folders?: string | null }, clear: boolean) => {
    const given = givenOf(server.folders);
    if (!given.length) return;
    const temp = given.filter((g) => g.kind === 'temp').map((g) => tempName(g.key));
    if (temp.length) {
        if (!agentOf(node)) throw new UserError(`${nodeName(node)} has no agent: the server's temporary folders need it.`);
        const uid = typeof process.getuid === 'function' && node.local ? process.getuid() : 1000;
        const gid = typeof process.getgid === 'function' && node.local ? process.getgid() : 1000;
        await agentRequest(node, 'POST', '/api/wings/temp', { uuid: server.uuid, keys: temp, uid, gid, clear }, 30_000);
    }
};
export const dropServerFolders = async (node: NodeRow | undefined, server: { uuid: string, folders?: string | null }) => {
    if (!node || !givenOf(server.folders).some((g) => g.kind === 'temp') || !agentOf(node)) return;
    await agentRequest(node, 'DELETE', `/api/wings/temp/${server.uuid}`, undefined, 30_000).catch(() => { });
};

/** Its own folders (a recipe's folder filled with one of its own): made in the server's folder */
export const makeOwnFolders = async (node: NodeRow, server: { uuid: string, folders?: string | null }) => {
    const { wingsRequest } = await import('./wings');
    for (const g of givenOf(server.folders).filter((x) => x.own && x.to.startsWith('/home/container/'))) {
        const rel = g.to.slice('/home/container/'.length);
        const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        const name = rel.slice(rel.lastIndexOf('/') + 1);
        await wingsRequest(node, 'POST', `/api/servers/${server.uuid}/files/create-directory`, { name, path: `/${parent}` }, 15_000).catch(() => { });
    }
};
