/**
 * A server's or app's ports follow its allocations (its pool's IP:port list): after a port was given to another server
 * or app in the pool, both are told and restarted. A server through Wings (and gmAdmin's own settings of it), an app
 * through its agent (its published ports get the new numbers).
 */
import consoleFactory from '@lib/console';
import { all, one, run } from './db';
import type { ServerRow } from './wings';
import type { AppRow } from './apps';
import type { ItemKind } from './nodePools';
const console = consoleFactory('Hosting:Ports');

const allocsOf = (kind: ItemKind, id: number) => all<{ id: number, ip: string, port: number }>(
    `SELECT id, ip, port FROM allocations WHERE ${kind === 'server' ? 'server_id' : 'app_id'} = ? ORDER BY id`, id);

export const applyPorts = async (kind: ItemKind, id: number) => {
    if (kind === 'server') {
        const s = one<ServerRow>('SELECT * FROM servers WHERE id = ?', id);
        if (!s) return;
        const { getNode } = await import('./servers');
        const { wingsRequest } = await import('./wings');
        const { syncGmPort, powerHosted } = await import('./hostedServers');
        const node = getNode(s.node_id);
        const ports = allocsOf('server', id);
        if (!node || !ports.length) return;
        syncGmPort(s.gm_server_id, ports[0].port);
        await wingsRequest(node, 'POST', `/api/servers/${s.uuid}/sync`, {}).catch(() => { });
        if (s.gm_server_id && ['starting', 'running'].includes(s.state)) await powerHosted(s.gm_server_id, 'restart', 'Its ports changed').catch((e: Error) => console.warn(e.message));
        return;
    }
    const a = one<AppRow>('SELECT * FROM apps WHERE id = ?', id);
    if (!a) return;
    const { appNode } = await import('./apps');
    const { agentRequest } = await import('./agent');
    const node = appNode(a);
    if (!node) return;
    const d = await agentRequest<any>(node, 'GET', `/api/apps/${encodeURIComponent(a.agent_id)}`, undefined, 15_000);
    const published: { host: number, proto: string, page: boolean }[] = (d?.net?.ports ?? []).filter((p: any) => p.host > 0 && !p.hostNet);
    published.sort((x, y) => Number(y.page) - Number(x.page));
    const want = allocsOf('app', id).map((x) => x.port);
    const changes: Record<string, number> = {};
    published.forEach((p, i) => {
        if (want[i] && want[i] !== p.host) changes[`${p.host}/${p.proto}`] = want[i];
    });
    if (Object.keys(changes).length) await agentRequest(node, 'PUT', `/api/apps/${encodeURIComponent(a.agent_id)}/ports`, { changes }, 180_000);
};

/**
 * After an app is installed: each port it publishes gets one of its pool's allocations (its page already has one).
 * Ports it publishes beyond what the pool has free stay as they are, and Needs attention says so.
 */
export const claimAppPorts = async (appId: number) => {
    const a = one<AppRow>('SELECT * FROM apps WHERE id = ?', appId);
    if (!a?.pool_id) return;
    const { appNode } = await import('./apps');
    const { agentRequest } = await import('./agent');
    const node = appNode(a);
    if (!node) return;
    const d = await agentRequest<any>(node, 'GET', `/api/apps/${encodeURIComponent(a.agent_id)}`, undefined, 15_000);
    const published = (d?.net?.ports ?? []).filter((p: any) => p.host > 0 && !p.hostNet);
    const have = allocsOf('app', appId).length;
    const need = published.length - have;
    if (need > 0) {
        const free = all<{ id: number }>('SELECT id FROM allocations WHERE pool_id = ? AND server_id IS NULL AND app_id IS NULL ORDER BY port LIMIT ?', a.pool_id, need);
        for (const f of free) run('UPDATE allocations SET app_id = ? WHERE id = ?', appId, f.id);
        if (free.length < need) console.warn(`${a.name}: its pool has ${free.length} free ports for its ${need} other ports.`);
    }
    await applyPorts('app', appId);
};

//MARK: A server's port taken by something outside gmAdmin (Home, its Dashboard and Host area → Overview say so)
const portProblems = new Map<string, { port: number, by: string, node: string }>();
export const portProblemOf = (serverUuid: string) => portProblems.get(serverUuid) ?? null;
export const allPortProblems = () => [...portProblems.entries()].map(([uuid, p]) => ({ uuid, ...p }));
/** Once a minute: stopped servers whose game port something else on the machine has (its port isn't changed by itself) */
export const checkPortProblems = async () => {
    const { agentOf, agentRequest } = await import('./agent');
    const { serverContext } = await import('@lib/serverContext');
    //stopped right now, as gmAdmin runs it (not what was last written down)
    const stopped = new Set(serverContext.list().filter((x) => x.id !== 'main' && serverContext.run(x, () => txCore.fxRunner.isIdle)).map((x) => x.id));
    const rows = all<{ uuid: string, node_id: number, port: number, gm_server_id: string }>(`SELECT s.uuid, s.node_id, s.gm_server_id, (SELECT port FROM allocations a WHERE a.server_id = s.id
        AND (a.notes IS NULL OR a.notes != 'private') ORDER BY a.id LIMIT 1) AS port FROM servers s WHERE s.status NOT IN ('installing', 'install_failed')`)
        .filter((r) => r.gm_server_id && stopped.has(r.gm_server_id));
    const seen = new Set<string>();
    for (const nodeId of [...new Set(rows.map((r) => r.node_id))]) {
        const node = one<any>('SELECT * FROM nodes WHERE id = ?', nodeId);
        if (!node || !agentOf(node)) continue;
        const mine = rows.filter((r) => r.node_id === nodeId && r.port);
        if (!mine.length) continue;
        const out = await agentRequest<{ taken: Record<number, string> }>(node, 'POST', '/api/ports/taken', { ports: mine.map((r) => r.port) }, 30_000).catch(() => null);
        if (!out) continue;
        for (const r of mine) {
            const by = out.taken[r.port];
            if (!by) continue;
            portProblems.set(r.uuid, { port: r.port, by, node: node.local ? 'this machine' : node.name });
            seen.add(r.uuid);
        }
    }
    for (const k of [...portProblems.keys()]) if (!seen.has(k)) portProblems.delete(k);
};
