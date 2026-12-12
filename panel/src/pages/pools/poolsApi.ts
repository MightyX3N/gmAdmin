/** Pools (one per node): what the panel gets from /gmadmin/pools and friends */
export type PoolSize = { memory: number | null, disk: number | null, cpu: number | null, servers: number | null, ports: number | null };
export type Pool = {
    id: number;
    label: string;
    kind: string;
    status: 'active' | 'paused' | 'moving';
    node: { id: number, name: string, ip: string | null } | null;
    plan: string;
    size: PoolSize;
    sizeText: string;
    used: { memory: number, disk: number, cpu: number, items: number, ports: number, databases: number };
    portsGiven: number;
    ownIp: string | null;
    sql: boolean;
    sqlServer: { id: string, name: string } | null;
    runs: unknown;
    questions: number | null;
    endsAt: number | null;
    sub: { id: number, status: string, paidUntil: number | null, pay: string } | null;
};
export type PoolPort = {
    id: number; ip: string; port: number; notes: string | null;
    usedBy: { kind: 'server' | 'app', id: number, name: string } | null;
    primary: boolean; ownIp: boolean; private: boolean;
};

/** 5.2 GB, 512 MB */
export const gb = (mb: number | null | undefined) => {
    if (mb === null || mb === undefined) return '';
    if (mb >= 1024) return `${+(mb / 1024).toFixed(1)} GB`;
    return `${mb} MB`;
};
/** "5.2" of "8 GB": the used number in the unit of the total */
export const usedOf = (used: number, total: number | null) => {
    if (total === null) return gb(used);
    return total >= 1024 ? `${+(used / 1024).toFixed(1)}` : `${used}`;
};
/** The meters of a pool: memory, disk, servers and apps, ports (only what has a limit) */
export const poolMeters = (p: Pool) => {
    const out: { label: string, used: string, total: string, pct: number }[] = [];
    const add = (label: string, used: number, total: number | null, fmt: (n: number) => string, usedFmt: (n: number) => string) => {
        if (total === null) return;
        out.push({ label, used: usedFmt(used), total: fmt(total), pct: total ? Math.round(used / total * 100) : 100 });
    };
    add('Memory', p.used.memory, p.size.memory, gb, (n) => usedOf(n, p.size.memory));
    add('Disk', p.used.disk, p.size.disk, gb, (n) => usedOf(n, p.size.disk));
    add('Servers and apps', p.used.items, p.size.servers, String, String);
    add('Ports', p.used.ports, p.size.ports ?? (p.portsGiven || null), String, String);
    return out;
};
