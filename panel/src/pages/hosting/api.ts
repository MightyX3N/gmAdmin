import useSWR, { type SWRConfiguration } from "swr";
import { getDefaultStore } from "jotai";
import { txToast } from "@/components/TxToaster";
import { csrfTokenAtom } from "@/hooks/auth";

/**
 * Talking to gmAdmin's hosting API (nodes, games, servers on nodes), with the panel's login.
 */
const toast = {
    success: (msg: string) => txToast.success(msg),
    error: (msg: string, _opts?: unknown) => txToast.error({ title: 'Error', msg }),
};

export class ApiError extends Error {
    constructor(message: string, public status: number) {
        super(message);
    }
}

let onLoggedOut: (() => void) | null = null;
export const setLoggedOutHandler = (fn: () => void) => { onLoggedOut = fn; };

export const api = async <T = any>(method: string, path: string, body?: unknown, opts: { server?: string, raw?: boolean } = {}): Promise<T> => {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    //about a server other than the one this tab looks at
    if (opts.server) headers['X-GmAdmin-Server'] = opts.server;
    //raw: the body is a file's bytes, sent as they are
    if (body !== undefined) headers['Content-Type'] = opts.raw ? 'application/octet-stream' : 'application/json';
    headers['X-TxAdmin-CsrfToken'] = getDefaultStore().get(csrfTokenAtom) ?? 'not_set';
    let resp: Response;
    try {
        resp = await fetch(path, { method, headers, body: body === undefined ? undefined : opts.raw ? body as BodyInit : JSON.stringify(body), credentials: 'same-origin' });
    } catch {
        throw new ApiError('Can\'t reach gmAdmin. Check your connection.', 0);
    }
    const data = await resp.json().catch(() => null);
    if ((resp.status === 401 || data?.logout) && onLoggedOut) onLoggedOut();
    if (!resp.ok || data?.error || data?.type === 'error') throw new ApiError(data?.error ?? data?.msg ?? `Request failed (HTTP ${resp.status}).`, resp.status);
    return data as T;
};

export const useApi = <T = any>(path: string | null, config?: SWRConfiguration) => useSWR<T>(
    path,
    (p: string) => api<T>('GET', p),
    { revalidateOnFocus: true, ...config },
);

/** Runs an action, shows the error as a toast, and returns null on failure */
export const act = async <T = any>(method: string, path: string, body?: unknown, success?: string): Promise<T | null> => {
    try {
        const out = await api<T>(method, path, body);
        if (success) toast.success(success);
        return out;
    } catch (error) {
        toast.error((error as Error).message, { duration: 7000 });
        return null;
    }
};

export const formatMb = (mb: number | null | undefined) => {
    if (mb === null || mb === undefined) return 'Unlimited';
    if (mb >= 1024) return `${+(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB`;
    return `${mb} MB`;
};
export const formatBytes = (b: number) => {
    if (!b) return '0 MB';
    const mb = b / 1024 / 1024;
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
};

/** A pool (one per node) as the server pages get it */
export type PoolInfo = import('@/pages/pools/poolsApi').Pool;
export type User = {
    id: number;
    uuid: string;
    username: string;
    email: string;
    isAdmin: boolean;
    canCreate: boolean;
    externalId: string | null;
    createdAt: number;
    pool: PoolInfo;
};
export type GameVariable = {
    name: string;
    description: string;
    env: string;
    default: string;
    userViewable: boolean;
    userEditable: boolean;
    rules: string[];
};
export type Game = {
    id: number;
    uuid: string;
    name: string;
    category: string;
    description: string;
    author: string;
    enabled: boolean;
    /** what the game's docs state or the host set (null: not known) */
    minimums: { memory: number | null, disk: number | null, cpu: number };
    /** what servers of this game really used here at most */
    measured?: { memory: number | null, disk: number | null, servers: number } | null;
    minSet: { memory: number | null, disk: number | null, cpu: number | null };
    portsNeeded: number;
    /** a game that only works on these ports (Library → the game → Ports) */
    fixedPorts?: number[];
    fixedWhy?: string;
    gmadminPanel: boolean;
    images: Record<string, string>;
    variables: GameVariable[];
    source: string;
    serverCount?: number;
    startup?: string;
};
export type Server = {
    id: number;
    uuid: string;
    name: string;
    status: 'installing' | 'install_failed' | 'suspended' | null;
    state: 'offline' | 'starting' | 'running' | 'stopping';
    memory: number;
    disk: number;
    cpu: number;
    image: string;
    externalId: string | null;
    createdAt: number;
    game: { id: number, name: string, category: string } | null;
    node: { id: number, name: string } | null;
    owner: { id: number, username: string } | null;
    address: string | null;
    ports: number[];
    variables: (GameVariable & { value: string })[];
    hasPanel: boolean;
};

/** "At least 2 GB" / "Used up to 1.2 GB here" / "No known minimum" for one resource */
export const minText = (min: number | null | undefined, measured: number | null | undefined) => {
    if (min) return `at least ${formatMb(min)}`;
    if (measured) return `no stated minimum, used up to ${formatMb(measured)} here`;
    return 'no known minimum';
};
/** A starting value for a new server: the minimum, else a bit over what was measured, else a common size */
export const startSize = (min: number | null | undefined, measured: number | null | undefined, fallback: number) => {
    if (min) return min;
    if (measured) return Math.ceil((measured * 1.25) / 256) * 256;
    return fallback;
};
