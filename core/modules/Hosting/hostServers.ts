/**
 * The host's own servers and apps (Host area → Host servers): game servers and apps the host runs for itself,
 * like Paymenter (billing), Ollama (the assistant) or the main website. They are in no account's pool, and only
 * admins with the Host Servers permission see them (and people given access to one of them).
 * The ones gmAdmin uses can't be deleted while they are in use; the others are deleted by typing their name.
 */
import { all, getSetting, one, run } from './db';
import { UserError, type UserRow } from './servers';
import type { NodeRow, ServerRow } from './wings';
import type { AppRow } from './apps';
import { logActivity } from './activity';

export type HostItemKind = 'server' | 'app';

/** What in gmAdmin uses a host server (null: nothing; it can be deleted) */
export const usedBy = (kind: HostItemKind, row: ServerRow | AppRow): string | null => {
    if (kind !== 'app') return null;
    const app = row as AppRow;
    //Billing: the Paymenter app it is connected to
    if (getSetting('billing_app') === app.uuid && getSetting('billing_on') === '1') return 'Billing';
    //the Assistant: the Ollama app it uses
    if (app.store_id.startsWith('ollama')) {
        try {
            const s = JSON.parse(getSetting('assistant_settings', '{}'));
            const newest = one<{ id: number }>('SELECT id FROM apps WHERE store_id LIKE \'ollama%\' ORDER BY id DESC');
            if (s.provider === 'ollama' && newest?.id === app.id) return 'the Assistant';
        } catch { }
    }
    return null;
};

/** Refuses deleting a server or app gmAdmin uses, and a host server without its name typed */
export const checkDelete = (kind: HostItemKind, row: ServerRow | AppRow, typedName: unknown) => {
    const by = usedBy(kind, row);
    if (by) throw new UserError(`${by === 'the Assistant' ? 'The Assistant' : by} uses it, so it can't be deleted. Turn ${by === 'the Assistant' ? 'the Assistant' : by} off first.`);
    if (row.host_owned && String(typedName ?? '').trim() !== row.name) throw new UserError('Type its name to delete it.');
};

/** The host's servers and apps for Host area → Host servers */
export const listHostServers = async () => {
    const { agentAppsOf, appSummary } = await import('./apps');
    const { serverPublic } = await import('./servers');
    const nodes = new Map(all<NodeRow>('SELECT * FROM nodes').map((n) => [n.id, n]));
    const nodeName = (id: number) => { const n = nodes.get(id); return n ? (n.local ? 'This machine' : n.name) : '?'; };
    const servers = all<ServerRow>('SELECT * FROM servers WHERE host_owned = 1 ORDER BY name COLLATE NOCASE').map((s) => {
        const pub = serverPublic(s.id) as any;
        return {
            kind: 'server' as const, id: s.gm_server_id ?? s.uuid, name: s.name, game: pub?.game?.name ?? 'Game', node: nodeName(s.node_id),
            state: s.status ?? s.state, memory: s.memory, usedBy: usedBy('server', s),
        };
    });
    const apps = all<AppRow>('SELECT * FROM apps WHERE host_owned = 1 ORDER BY name COLLATE NOCASE');
    const live = new Map<number, Map<string, any> | null>();
    for (const a of apps) if (!live.has(a.node_id)) live.set(a.node_id, nodes.get(a.node_id) ? await agentAppsOf(nodes.get(a.node_id)!) : null);
    const appRows = apps.map((a) => {
        const l = live.get(a.node_id)?.get(a.agent_id);
        const sum = appSummary(a, l, nodes.get(a.node_id));
        return {
            kind: 'app' as const, id: a.uuid, name: a.name, game: `${sum.kindName} (app)`, node: nodeName(a.node_id),
            state: sum.appState, memory: a.memory, usedBy: usedBy('app', a), address: sum.address,
            stats: null as null | { mem: number },
        };
    });
    //what apps use now (RAM)
    for (const node of nodes.values()) {
        if (!apps.some((a) => a.node_id === node.id)) continue;
        const { agentRequest } = await import('./agent');
        const st = await agentRequest<Record<string, { mem: number }>>(node, 'GET', '/api/appstats', undefined, 8000).catch(() => null);
        for (const r of appRows) {
            const a = apps.find((x) => x.uuid === r.id)!;
            if (a.node_id === node.id && st?.[a.agent_id]) r.stats = { mem: st[a.agent_id].mem };
        }
    }
    return { servers, apps: appRows, found: helpersUnderAccounts() };
};

/** Apps gmAdmin uses that are under an account (made before host servers): offered to move into Host servers */
export const helpersUnderAccounts = () => all<AppRow & { username: string }>(`SELECT a.*, u.username FROM apps a JOIN users u ON u.id = a.owner_id WHERE a.host_owned = 0`)
    .filter((a) => usedBy('app', a))
    .map((a) => ({ kind: 'app' as const, id: a.uuid, name: a.name, account: a.username, usedBy: usedBy('app', a) }));

/** Moves a server or app into Host servers: the host's, in no pool. Nothing is reinstalled. */
export const makeHostOwned = async (kind: HostItemKind, id: string, host: UserRow) => {
    if (kind === 'server') {
        const s = one<ServerRow>('SELECT * FROM servers WHERE gm_server_id = ? OR uuid = ?', id, id);
        if (!s) throw new UserError('No such server.');
        run('UPDATE servers SET host_owned = 1, owner_id = ?, pool_id = NULL, main_memory = NULL, main_disk = NULL, main_cpu = NULL WHERE id = ?', host.id, s.id);
        logActivity({ userId: host.id, event: 'server:host', details: `${s.name} is a host server now` });
        return;
    }
    const a = one<AppRow>('SELECT * FROM apps WHERE uuid = ?', id);
    if (!a) throw new UserError('No such app.');
    run('UPDATE apps SET host_owned = 1, owner_id = ?, pool_id = NULL, main_memory = NULL, main_disk = NULL, main_cpu = NULL WHERE id = ?', host.id, a.id);
    //its own folders on the machine: the host's (they stay where they are when it was the host's already)
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', a.node_id);
    if (node) {
        const { agentRequest } = await import('./agent');
        await agentRequest(node, 'PUT', `/api/apps/${encodeURIComponent(a.agent_id)}/account`, { account: '' }, 120_000).catch(() => { });
    }
    logActivity({ userId: host.id, event: 'app:host', details: `${a.name} is a host server now` });
};

/** Whether an admin sees Host servers (Host Servers permission; full admins have every permission) */
export const canHostServers = (admin: { isFullAdmin: boolean, hasPermission: (p: string) => boolean }) => admin.isFullAdmin || admin.hasPermission('host.servers');

/** "Who else can manage it": what each level gives on a host server or app */
const LEVELS = {
    all: { server: null as string[] | null, app: ['app.open', 'app.power', 'app.logs', 'app.files', 'app.settings', 'app.backups'] },
    consoleFiles: { server: ['console.view', 'console.write', 'server.files.view', 'server.files.write', 'server.log.view', 'control.server'], app: ['app.open', 'app.power', 'app.logs', 'app.files'] },
    look: { server: ['console.view', 'server.files.view', 'server.log.view'], app: ['app.open', 'app.logs'] },
};
/** Gives people access to one host server or app (they must have an account) */
export const giveHelpers = async (kind: HostItemKind, id: string, helpers: unknown) => {
    if (!Array.isArray(helpers)) return;
    for (const h of helpers as { name?: string, level?: string }[]) {
        const who = one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE', String(h.name ?? '').trim(), String(h.name ?? '').trim());
        if (!who) throw new UserError(`No account "${h.name}".`);
        const level = LEVELS[(h.level as keyof typeof LEVELS) ?? 'all'] ?? LEVELS.all;
        if (kind === 'server') {
            const { ownerPermissions } = await import('./accounts');
            const admin = txCore.adminStore.getAdminByName(who.username) as any;
            if (admin?.servers) await txCore.adminStore.setAdminServerPerms(who.username, id, level.server ?? ownerPermissions());
        } else {
            const app = one<AppRow>('SELECT * FROM apps WHERE uuid = ?', id);
            if (app) run('INSERT OR REPLACE INTO app_admins (app_id, username, perms) VALUES (?, ?, ?)', app.id, who.username, JSON.stringify(level.app));
        }
    }
};
