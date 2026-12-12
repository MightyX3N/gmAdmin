import consoleFactory from '@lib/console';
import { all, one, run } from './db';
import { wingsRequest, type NodeRow, type ServerRow } from './wings';
const console = consoleFactory('Hosting:Usage');

/**
 * How much RAM and storage servers really use, measured from their nodes.
 * Most games don't state a minimum, so this is what the panel can show instead of a made-up number:
 * "servers of this game used up to ... here".
 */
const SAMPLE_EVERY_MS = 60_000;
const MB = 1024 * 1024;
/** What each server used at the last look (memory in MB), for Home's meters */
export const lastUsage = new Map<string, { memory: number, at: number }>();

export const sampleUsageOnce = async () => {
    const servers = all<ServerRow & { node_local: number }>(`SELECT s.*, n.local AS node_local FROM servers s
        JOIN nodes n ON n.id = s.node_id WHERE s.status IS NULL`);
    for (const s of servers) {
        const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', s.node_id);
        if (!node) continue;
        try {
            const data = await wingsRequest<any>(node, 'GET', `/api/servers/${s.uuid}`, undefined, 5000);
            const u = data?.utilization ?? {};
            const running = data?.state === 'running';
            const memMb = running ? Math.ceil((Number(u.memory_bytes) || 0) / MB) : 0;
            lastUsage.set(s.uuid, { memory: memMb, at: Date.now() });
            const diskMb = Math.ceil((Number(u.disk_bytes) || 0) / MB);
            if (!memMb && !diskMb) continue;
            run(`INSERT INTO server_usage (server_uuid, game_id, peak_memory, peak_disk, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(server_uuid) DO UPDATE SET game_id = excluded.game_id,
                    peak_memory = MAX(peak_memory, excluded.peak_memory), peak_disk = MAX(peak_disk, excluded.peak_disk),
                    updated_at = excluded.updated_at`, s.uuid, s.game_id, memMb, diskMb, Date.now());
        } catch { }
    }
};

/** Apps too: the most RAM each kind of app (its store app) used here, for the size a new one starts with */
export const sampleAppUsageOnce = async () => {
    const { agentRequest } = await import('./agent');
    for (const node of all<NodeRow>('SELECT * FROM nodes WHERE agent_url IS NOT NULL AND agent_url != \'\'')) {
        const apps = all<{ agent_id: string, store_id: string }>('SELECT agent_id, store_id FROM apps WHERE node_id = ? AND store_id != \'\'', node.id);
        if (!apps.length) continue;
        const stats = await agentRequest<Record<string, { mem: number }>>(node, 'GET', '/api/appstats', undefined, 10_000).catch(() => null);
        if (!stats) continue;
        for (const a of apps) {
            const memMb = Math.ceil((Number(stats[a.agent_id]?.mem) || 0) / MB);
            if (!memMb) continue;
            run(`INSERT INTO app_usage (store_id, peak_memory, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(store_id) DO UPDATE SET peak_memory = MAX(peak_memory, excluded.peak_memory), updated_at = excluded.updated_at`, a.store_id, memMb, Date.now());
        }
    }
};
/** The most RAM apps of a kind used here (null: none ran here yet) */
export const measuredAppMemory = (storeId: string) => one<{ peak_memory: number }>('SELECT peak_memory FROM app_usage WHERE store_id = ? AND peak_memory > 0', storeId)?.peak_memory ?? null;

let timer: NodeJS.Timeout | undefined;
export const startUsageSampling = () => {
    if (timer) return;
    timer = setInterval(() => {
        sampleUsageOnce().catch((error) => console.verbose.warn(`Usage sampling failed: ${(error as Error).message}`));
        sampleAppUsageOnce().catch((error) => console.verbose.warn(`App usage sampling failed: ${(error as Error).message}`));
    }, SAMPLE_EVERY_MS);
    timer.unref?.();
};

/** What servers of a game used at most here (the measurements stay after a server is removed) */
export const measuredUsage = (gameId: number) => {
    const row = one<any>(`SELECT MAX(peak_memory) AS memory, MAX(peak_disk) AS disk, COUNT(*) AS servers
        FROM server_usage WHERE game_id = ? AND (peak_memory > 0 OR peak_disk > 0)`, gameId);
    if (!row?.servers) return null;
    return { memory: (row.memory as number) || null, disk: (row.disk as number) || null, servers: row.servers as number };
};
