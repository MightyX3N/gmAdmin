/**
 * Apps: Docker Compose apps (from the Runtipi and CasaOS app stores, or a compose file of your own) that gmAdmin's
 * agent runs on a node, as written. gmAdmin keeps who owns an app, its plan and who may do what with it; everything
 * about running it (its compose file, address, backups, updates) is the agent's.
 *
 * An app has no gmAdmin server behind it (no console, players or restarts by gmAdmin): Docker keeps it running by
 * its own restart rules, the way `docker compose up -d` does.
 */
import crypto from 'node:crypto';
import { all, one, run } from './db';
import { agentRequest } from './agent';
import { UserError, type UserRow } from './servers';
import type { NodeRow } from './wings';
import { agentOf } from './agent';
import { logActivity } from './activity';

export type AppRow = {
    id: number;
    uuid: string;
    name: string;
    owner_id: number;
    node_id: number;
    agent_id: string;
    store_id: string;
    kind_name: string;
    subscription_id: number | null;
    memory: number;
    disk: number;
    cpu: number;
    created_at: number;
};

/** What can be done with an app, one by one (given to app admins; owners and hosts have them all) */
export const APP_PERMS = [
    { id: 'app.open', label: 'Open it' },
    { id: 'app.power', label: 'Start, stop and restart' },
    { id: 'app.logs', label: 'See its logs' },
    { id: 'app.files', label: 'See and change its files' },
    { id: 'app.settings', label: 'Change its settings, address and folders' },
    { id: 'app.backups', label: 'Backups and updates' },
] as const;
export type AppPerm = typeof APP_PERMS[number]['id'];
/** What the owner of an app on a locked plan can do */
const LOCKED_APP_PERMS: AppPerm[] = ['app.open', 'app.power'];

export const getApp = (uuid: string) => one<AppRow>('SELECT * FROM apps WHERE uuid = ?', uuid);
export const appNode = (app: AppRow) => {
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', app.node_id);
    if (!node) throw new UserError('The machine this app is on was removed.');
    return node;
};
export const newAppUuid = () => {
    for (; ;) {
        const id = 'a' + crypto.randomBytes(4).toString('hex').slice(0, 6);
        if (!getApp(id)) return id;
    }
};

/** Everything an admin may do with an app (empty: nothing, not even see it) */
export const appPermsFor = async (app: AppRow, admin: { name: string, isFullAdmin: boolean }): Promise<AppPerm[]> => {
    const everything = APP_PERMS.map((p) => p.id);
    if (admin.isFullAdmin) return everything;
    const me = one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', admin.name);
    const { isLockedSub } = await import('./billing');
    const locked = app.subscription_id ? isLockedSub(app.subscription_id) : false;
    const ownerPerms = locked ? LOCKED_APP_PERMS : everything;
    if (me && me.id === app.owner_id) return ownerPerms;
    //shared by the owner ("use and manage" these servers and apps)
    if (me) {
        const { shareAllowsServer } = await import('./shares');
        if (shareAllowsServer(app.owner_id, me.id, `app-${app.uuid}`)) return ownerPerms;
    }
    const row = one<{ perms: string }>('SELECT perms FROM app_admins WHERE app_id = ? AND username = ? COLLATE NOCASE', app.id, admin.name);
    if (!row) return [];
    try {
        return (JSON.parse(row.perms) as AppPerm[]).filter((p) => ownerPerms.includes(p));
    } catch {
        return [];
    }
};

/** Apps an admin can see */
export const appsVisibleTo = async (admin: { name: string, isFullAdmin: boolean }) => {
    const out: { app: AppRow, perms: AppPerm[] }[] = [];
    for (const app of all<AppRow>('SELECT * FROM apps ORDER BY name COLLATE NOCASE')) {
        const perms = await appPermsFor(app, admin);
        if (perms.length) out.push({ app, perms });
    }
    return out;
};

/** The live state of a node's apps, from its agent (one call per node) */
export const agentAppsOf = async (node: NodeRow) => {
    try {
        const d = await agentRequest<{ apps: any[] }>(node, 'GET', '/api/desktop', undefined, 8000);
        return new Map((d.apps ?? []).map((a: any) => [a.id as string, a]));
    } catch {
        return null;
    }
};

/** One app for lists (Home, the server switcher): its state as the agent says */
export const appSummary = (app: AppRow, live: any | undefined, node: NodeRow | undefined) => ({
    id: `app-${app.uuid}`,
    appId: app.uuid,
    kind: 'app' as const,
    name: app.name,
    runner: 'app' as const,
    game: `${app.kind_name || app.store_id || 'App'} (app)`,
    kindName: app.kind_name || app.store_id || 'App',
    configured: true,
    running: ['running', 'starting'].includes(live?.state),
    health: live?.state === 'running' ? 'ONLINE' : 'OFFLINE',
    players: 0,
    install: live ? (live.state === 'installing' ? 'installing' : live.state === 'failed' ? 'install_failed' : null) : null,
    appState: live?.state ?? 'unknown',
    node: node?.name ?? null,
    address: (live?.address as string | undefined) || null,
    resources: { memory: app.memory, disk: app.disk, cpu: app.cpu },
    owner: one<{ username: string }>('SELECT username FROM users WHERE id = ?', app.owner_id)?.username ?? null,
    //what it uses now (CPU: percent of one core; RAM: MB)
    live: live ? { cpu: Number(live.cpu) || 0, memoryUsed: Math.round((Number(live.mem) || 0) / 1024 ** 2) } : null,
});

/** The node a new app goes on: the asked one (it must have an agent), or gmAdmin's own machine */
export const pickAppNode = (nodeId: number | undefined, opts: { groupId?: number | null, wholeNodeId?: number | null, ownerId?: number }) => {
    if (opts.wholeNodeId) return one<NodeRow>('SELECT * FROM nodes WHERE id = ?', opts.wholeNodeId)!;
    let nodes = all<NodeRow>('SELECT * FROM nodes WHERE accepts_new = 1 ORDER BY local DESC, id');
    nodes = nodes.filter((n) => !n.whole_user_id || n.whole_user_id === opts.ownerId);
    if (opts.groupId) nodes = nodes.filter((n) => n.group_id === opts.groupId);
    if (nodeId) {
        const n = nodes.find((x) => x.id === nodeId);
        if (!n) throw new UserError('That machine can\'t take this app.');
        return n;
    }
    if (!nodes.length) throw new UserError('There is no machine for apps. Ask the host.');
    return nodes[0];
};

export const saveApp = (input: Omit<AppRow, 'id' | 'created_at' | 'kind_name'> & { kind_name?: string }) => {
    const res = run(`INSERT INTO apps (uuid, name, owner_id, node_id, agent_id, store_id, kind_name, subscription_id, memory, disk, cpu, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, input.uuid, input.name, input.owner_id, input.node_id, input.agent_id, input.store_id,
    input.kind_name ?? '', input.subscription_id, input.memory, input.disk, input.cpu, Date.now());
    return one<AppRow>('SELECT * FROM apps WHERE id = ?', Number(res.lastInsertRowid))!;
};

/** Removes an app: on its node (its own data too when asked; NAS folders are never touched), then here */
export const removeApp = async (app: AppRow, deleteData: boolean, actor: { userId?: number, ip?: string }) => {
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', app.node_id);
    if (node) {
        try {
            await agentRequest(node, 'DELETE', `/api/apps/${encodeURIComponent(app.agent_id)}?data=${deleteData ? '1' : '0'}`, undefined, 180_000);
        } catch (error) {
            if (!(error instanceof UserError && /not found/i.test(error.message))) throw error;
        }
    }
    run('DELETE FROM apps WHERE id = ?', app.id);
    logActivity({ userId: actor.userId, event: 'app:remove', details: app.name, ip: actor.ip });
};

/** An app's limits follow its plan: after a plan change, each app gets what the new plan gives one server */
export const syncAppLimits = async (subId: number) => {
    const { getSub, getPlan } = await import('./billing');
    const sub = getSub(subId);
    const plan = sub ? getPlan(sub.plan_id) : undefined;
    if (!plan) return;
    for (const app of all<AppRow>('SELECT * FROM apps WHERE subscription_id = ?', subId)) {
        //a plan for one: the app gets all of it; for more: what it had, up to what the plan gives
        const one_ = (plan.servers ?? 1) <= 1;
        const fit = (had: number, max: number | null) => !max ? (one_ ? 0 : had) : one_ || !had ? max : Math.min(had, max);
        const size = { memory: fit(app.memory, plan.memory), disk: fit(app.disk, plan.disk), cpu: fit(app.cpu, plan.cpu) };
        run('UPDATE apps SET memory = ?, disk = ?, cpu = ? WHERE id = ?', size.memory, size.disk, size.cpu, app.id);
        try {
            await agentRequest(appNode(app), 'PUT', `/api/apps/${encodeURIComponent(app.agent_id)}/limits`, { memoryMb: size.memory, cpuPercent: size.cpu }, 180_000);
        } catch (error) {
            console.warn(`Could not change the limits of ${app.name}: ${(error as Error).message}`);
        }
    }
};

/** Apps on a machine's agent that gmAdmin doesn't list (made outside gmAdmin): the host's. Run on start. */
export const adoptStrays = async () => {
    for (const node of all<NodeRow>('SELECT * FROM nodes').filter((n) => agentOf(n))) {
        try {
            const d = await agentRequest<{ apps: any[] }>(node, 'GET', '/api/desktop', undefined, 8000);
            const owner = one<{ id: number }>('SELECT id FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1');
            if (!owner) return;
            for (const a of d.apps ?? []) {
                if (one('SELECT 1 FROM apps WHERE node_id = ? AND agent_id = ?', node.id, a.id)) continue;
                saveApp({ uuid: newAppUuid(), name: a.name, owner_id: owner.id, node_id: node.id, agent_id: a.id, store_id: a.storeId ?? '', kind_name: await fetchKindName(node, a.id), subscription_id: null, memory: 0, disk: 0, cpu: 0 });
            }
            //apps removed on the agent (by its command line) go here too
            const ids = new Set((d.apps ?? []).map((a: any) => a.id));
            for (const row of all<{ id: number, agent_id: string }>('SELECT id, agent_id FROM apps WHERE node_id = ?', node.id)) {
                if (!ids.has(row.agent_id)) run('DELETE FROM apps WHERE id = ?', row.id);
            }
        } catch {
            //the agent isn't reachable now: nothing changes
        }
    }
};

/** Keeps gmAdmin's list of apps in step with the agents (apps made or removed from the command line) */
export const startAppSync = () => {
    setTimeout(() => void adoptStrays(), 15_000);
    setInterval(() => void adoptStrays(), 5 * 60_000);
};

/** What an app is, from its detail on the agent: the store app's name, or "Your own compose file" */
export const kindNameOf = (detail: any) => detail?.custom ? 'Your own compose file' : (detail?.store?.name ?? detail?.app?.name ?? '');
/** An app's kind name, asked from its agent */
export const fetchKindName = async (node: NodeRow, agentId: string) => {
    try {
        return kindNameOf(await agentRequest(node, 'GET', `/api/apps/${encodeURIComponent(agentId)}`, undefined, 10_000));
    } catch {
        return '';
    }
};
