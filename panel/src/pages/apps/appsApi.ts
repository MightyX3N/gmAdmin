import { useApi } from '@/pages/hosting/api';
import { useParams } from 'wouter';

/**
 * Apps: Docker Compose apps that gmAdmin's agent runs on a machine. Their pages are at /app/:appId/...
 * (an app isn't a game server, so the server switcher's "current server" isn't used for them).
 */
export type AppPort = {
    service: string; container: number; host: number; proto: 'tcp' | 'udp'; page: boolean; own: boolean; off: boolean;
    home: string; outside: string; hostNet: boolean; homeOnly: boolean;
};
export type AppDetail = {
    app: {
        id: string; storeId: string; catalog: string; name: string; state: string; problem?: string; noGui: boolean;
        settings: { gpu: boolean; net?: string; domain?: string; noBackup?: boolean; noLan?: boolean; version?: string; outside?: string[] };
    };
    folders: { key: string; label: string; root: string; rootLabel: string; path: string; connected: boolean }[];
    tunnel: { id: number; address: string; ready: boolean } | null;
    gpuAvailable: boolean;
    playitLinked: boolean;
    port: number;
    version: string;
    update: { from: string; to: string; build: boolean } | null;
    undo: { version: string; at: number; size: number; build: boolean; edit: boolean; restore: boolean } | null;
    undoDays: number;
    custom: boolean;
    lan: { system: boolean; ready: boolean; why: string; can: boolean; on: boolean; ip: string };
    net: {
        hostIp: string; ownIp: string; hostNet: boolean; way: 'home' | 'playit' | 'forward' | 'domain' | 'tunnel'; ports: AppPort[];
        address: { url: string; host: string; port: number; home: string };
        forward?: { way: string; public: string; problem?: string; ports?: { ext: number; int: number; proto: string; ok: boolean }[] };
        main?: boolean;
    };
    parts: { service: string; image: string; state: string; status: string }[];
    dataSize: number;
    usage: { cpu: number; mem: number };
    store?: { name: string; shortDesc: string; version: string; website: string; verified: boolean };
    gm: {
        id: string; name: string; owner: string | null; node: { id: number; name: string; ip: string };
        plan: { name: string; locked: boolean; free: boolean } | null;
        move: { state: { status: string, error?: string } | null } | null;
        pool: import('@/pages/pools/poolsApi').Pool | null;
        playersOn: boolean;
        extWays: { way: string, name: string, from: string }[];
        tunnel: { way: string, address: string, hostname: string | null } | null;
        perms: string[]; isHost: boolean; isOwner: boolean;
        limits: { memory: number; disk: number; cpu: number };
        hostOwned: boolean;
        /** its recipe's setup after it installed (WordPress): running, done or failed */
        setup?: { recipe: string; state: 'running' | 'done' | 'failed'; step?: string; error?: string; at: number } | null;
        usedBy: string | null;
        mine: boolean;
        ways: import('@/pages/address/bits').Ways;
        dnsName: import('@/pages/address/bits').DnsName;
        domains: import('@/pages/address/bits').DomainOption[];
    };
};

/** The app of the page (from the address) */
export const useAppId = () => useParams<{ id: string }>().id ?? '';
export const useApp = (id: string, refresh = 5000) => useApi<AppDetail>(id ? `/gmadmin/apps/${id}` : null, { refreshInterval: refresh });

export const can = (d: AppDetail | undefined, perm: string) => !!d?.gm.perms.includes(perm);

/** "Jellyfin 10.10.3" */
export const appKind = (d: AppDetail) => d.custom ? 'Your own compose file' : `${d.store?.name ?? d.app.name}${d.version ? ` ${d.version}` : ''}`;

/** Where people reach the app, in a few words */
export const reachText = (way: string) => ({
    home: 'on the local network', playit: 'through playit.gg', forward: 'with port forwarding', domain: 'at its web address',
} as Record<string, string>)[way] ?? 'on the local network';

export const bytesText = (b: number) => {
    if (!b) return '0 MB';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let n = b;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n >= 10 || i < 2 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
};

export const dateText = (unix: number) => {
    if (!unix) return '—';
    const d = new Date(unix * 1000);
    const today = new Date();
    const yest = new Date(Date.now() - 86_400_000);
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return `Today ${time}`;
    if (d.toDateString() === yest.toDateString()) return `Yesterday ${time}`;
    return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`;
};

export type BackupPlan = {
    root: string; path: string; label: string; set: boolean; connected: boolean; onSsd: boolean;
    when: 'off' | 'daily' | 'weekly'; hour: number; keep: number; last: number; problem: string; running: boolean; newApps: boolean;
};
export type Backup = { file: string; appId: string; name: string; version: string; at: number; size: number; dataSize: number; auto: boolean };

/** "Every night at 03:00 · 7 kept" */
export const planText = (p: BackupPlan) => {
    if (!p.set) return 'Not set up';
    const hh = `${String(p.hour).padStart(2, '0')}:00`;
    if (p.when === 'off') return 'Only by hand';
    return `${p.when === 'weekly' ? 'Every week, Sunday' : 'Every night'} at ${hh}`;
};

/** A job on the agent (installing, updating, putting a backup back): waits until it is done */
export type Job = { id: string; appId: string; lines: string[]; step: string; done: boolean; error?: string };
