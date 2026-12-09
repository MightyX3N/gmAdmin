/**
 * What each node (machine) has and uses, measured from its Wings every minute, and what it keeps free for itself.
 *
 * "Kept free" (headroom) comes from what the machine uses on its own: everything the machine uses
 * (the system, Docker, Wings, gmAdmin on the first machine...) minus what its game servers use, at its highest seen,
 * plus a quarter on top. Storage also keeps a tenth of the disk free for images and updates.
 * Nodes that follow the machine (auto_size) get RAM, storage and CPU = what the machine has minus that.
 */
import consoleFactory from '@lib/console';
import { all, one, run } from './db';
import { wingsRequest, type NodeRow } from './wings';
const console = consoleFactory('Hosting:Nodes');

export type NodeMeasured = {
    at: number;
    /** what the machine has */
    memoryTotal: number;
    diskTotal: number;
    cpuThreads: number;
    /** what it uses now, all of it (MB, MB, % of one thread * threads) */
    memoryUsed: number;
    diskUsed: number;
    cpuUsed: number;
    /** what it uses on its own (without its game servers), the highest seen */
    ownMemoryPeak: number;
    /** CPU: a moving average (about 5 minutes), so one busy moment (like starting up) doesn't count as its need */
    ownCpuAvg?: number;
    ownCpuPeak: number;
    ownDisk: number;
    os?: string;
    online: boolean;
    error?: string;
};
export type Headroom = { memory: number, disk: number, cpu: number };

const MB = 1024 ** 2;
const roundUp = (v: number, step: number) => Math.ceil(v / step) * step;

export const measuredOf = (node: NodeRow): NodeMeasured | null => {
    try { return node.measured ? JSON.parse(node.measured) : null; } catch { return null; }
};

/** What the machine keeps free: RAM and storage in MB, CPU in % of a thread (100 = one thread) */
export const headroomOf = (node: NodeRow): Headroom | null => {
    const m = measuredOf(node);
    if (!m) return null;
    if (node.headroom_off) return { memory: 0, disk: 0, cpu: 0 };
    return {
        memory: roundUp(m.ownMemoryPeak * 1.25, 256),
        disk: m.diskTotal ? roundUp(m.ownDisk + m.diskTotal * 0.1, 1024) : 0,
        //half a thread at a time
        cpu: roundUp(m.ownCpuPeak * 1.25, 50),
    };
};

/** RAM, storage and CPU servers can get on this node */
export const capacityOf = (node: NodeRow) => {
    const m = measuredOf(node);
    const h = headroomOf(node);
    if (!m || !h || !node.auto_size) return { memory: node.memory, disk: node.disk, cpu: node.cpu };
    return {
        memory: Math.max(0, m.memoryTotal - h.memory),
        //some machines don't report their disk to Wings: then the host sets it on the node's page
        disk: m.diskTotal ? Math.max(0, m.diskTotal - h.disk) : node.disk,
        cpu: Math.max(0, m.cpuThreads * 100 - h.cpu),
    };
};

/** Asks the node's Wings what the machine has and uses, and keeps the node's size in step */
export const measureNode = async (node: NodeRow): Promise<NodeMeasured> => {
    const prev = measuredOf(node);
    try {
        const [sys, util, servers] = await Promise.all([
            wingsRequest<any>(node, 'GET', '/api/system?v=2', undefined, 8000),
            wingsRequest<any>(node, 'GET', '/api/system/utilization', undefined, 8000),
            wingsRequest<any[]>(node, 'GET', '/api/servers', undefined, 8000),
        ]);
        const threads = Number(sys?.system?.cpu_threads) || Number(prev?.cpuThreads) || 1;
        const dataDisk = Array.isArray(util?.disk_details) ? util.disk_details.find((d: any) => d.tags?.includes('Data')) : null;
        const memoryTotal = Math.floor(Number(util?.memory_total ?? sys?.system?.memory_bytes ?? 0) / MB);
        const memoryUsed = Math.floor(Number(util?.memory_used ?? 0) / MB);
        const diskTotal = Math.floor(Number(dataDisk?.total_space ?? util?.disk_total ?? 0) / MB);
        const diskUsed = Math.floor(Number(dataDisk?.used_space ?? util?.disk_used ?? 0) / MB);
        const cpuUsed = Number(util?.cpu_percent ?? 0) * threads;
        //what its game servers use
        let srvMem = 0, srvDisk = 0, srvCpu = 0;
        for (const s of Array.isArray(servers) ? servers : []) {
            const u = s?.utilization ?? {};
            srvMem += Number(u.memory_bytes ?? 0) / MB;
            srvDisk += Number(u.disk_bytes ?? 0) / MB;
            srvCpu += Number(u.cpu_absolute ?? 0);
        }
        const ownMemory = Math.max(0, memoryUsed - srvMem);
        const ownCpu = Math.max(0, cpuUsed - srvCpu);
        const measured: NodeMeasured = {
            at: Date.now(),
            memoryTotal, diskTotal, cpuThreads: threads, memoryUsed, diskUsed, cpuUsed,
            ownMemoryPeak: Math.round(Math.max(ownMemory, prev?.ownMemoryPeak ?? 0)),
            ownCpuAvg: Math.round(((prev?.ownCpuAvg ?? 0) * 0.8 + ownCpu * 0.2) * 10) / 10,
            ownCpuPeak: Math.round(Math.max(((prev?.ownCpuAvg ?? 0) * 0.8 + ownCpu * 0.2), prev?.ownCpuAvg === undefined ? 0 : prev.ownCpuPeak) * 10) / 10,
            //storage: what it uses now (it can shrink when files are deleted)
            ownDisk: Math.round(Math.max(0, diskUsed - srvDisk)),
            os: sys?.system?.os,
            online: true,
        };
        saveMeasured(node, measured);
        return measured;
    } catch (error) {
        const offline: NodeMeasured = {
            ...(prev ?? { memoryTotal: 0, diskTotal: 0, cpuThreads: 0, memoryUsed: 0, diskUsed: 0, cpuUsed: 0, ownMemoryPeak: 0, ownCpuPeak: 0, ownDisk: 0 }),
            at: prev?.at ?? Date.now(),
            online: false,
            error: (error as Error).message,
        };
        run('UPDATE nodes SET measured = ? WHERE id = ?', JSON.stringify(offline), node.id);
        return offline;
    }
};

const saveMeasured = (node: NodeRow, m: NodeMeasured) => {
    run('UPDATE nodes SET measured = ? WHERE id = ?', JSON.stringify(m), node.id);
    if (!node.auto_size || !m.memoryTotal) return;
    //its size follows the machine
    const cap = capacityOf({ ...node, measured: JSON.stringify(m) });
    if (cap.memory !== node.memory || cap.disk !== node.disk || cap.cpu !== node.cpu) {
        run('UPDATE nodes SET memory = ?, disk = ?, cpu = ? WHERE id = ?', cap.memory, cap.disk, cap.cpu, node.id);
    }
};

/** The group new nodes go in when none is picked: the first one (made if there is none) */
export const defaultGroupId = () => {
    const id = one<{ id: number }>('SELECT id FROM node_groups ORDER BY id LIMIT 1')?.id;
    if (id) return id;
    return Number(run(`INSERT INTO node_groups (name, created_at) VALUES ('Standard', ?)`, Date.now()).lastInsertRowid);
};

/** Every minute, every node */
export const startNodeHealth = () => {
    const tick = async () => {
        //nodes added another way (this machine, by hand) are in the first group
        run('UPDATE nodes SET group_id = ? WHERE group_id IS NULL', defaultGroupId());
        for (const node of all<NodeRow>('SELECT * FROM nodes')) {
            await measureNode(node).catch((error) => console.verbose.warn(`Measuring ${node.name}: ${(error as Error).message}`));
        }
    };
    setTimeout(() => void tick(), 5_000).unref?.();
    setInterval(() => void tick(), 60_000).unref?.();
};

/** Measures one node now (after it joined, or when the host opens its page) */
export const measureNodeNow = async (id: number) => {
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', id);
    return node ? measureNode(node) : null;
};
