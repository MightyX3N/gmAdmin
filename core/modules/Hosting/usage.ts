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
            const diskMb = Math.ceil((Number(u.disk_bytes) || 0) / MB);
            if (!memMb && !diskMb) continue;
            run(`INSERT INTO server_usage (server_uuid, game_id, peak_memory, peak_disk, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(server_uuid) DO UPDATE SET game_id = excluded.game_id,
                    peak_memory = MAX(peak_memory, excluded.peak_memory), peak_disk = MAX(peak_disk, excluded.peak_disk),
                    updated_at = excluded.updated_at`, s.uuid, s.game_id, memMb, diskMb, Date.now());
        } catch { }
    }
};

let timer: NodeJS.Timeout | undefined;
export const startUsageSampling = () => {
    if (timer) return;
    timer = setInterval(() => {
        sampleUsageOnce().catch((error) => console.verbose.warn(`Usage sampling failed: ${(error as Error).message}`));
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
