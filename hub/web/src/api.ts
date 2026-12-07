import useSWR, { type SWRConfiguration } from "swr";
import toast from "react-hot-toast";

/**
 * Talking to the hub API. The CSRF token comes with the login state.
 */
let csrfToken: string | null = null;
export const setCsrf = (token: string | null) => { csrfToken = token; };

export class ApiError extends Error {
    constructor(message: string, public status: number) {
        super(message);
    }
}

let onLoggedOut: (() => void) | null = null;
export const setLoggedOutHandler = (fn: () => void) => { onLoggedOut = fn; };

export const api = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrfToken && method !== 'GET') headers['X-CSRF-Token'] = csrfToken;
    let resp: Response;
    try {
        resp = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
    } catch {
        throw new ApiError('Can\'t reach the hub. Check your connection.', 0);
    }
    const data = await resp.json().catch(() => null);
    if (resp.status === 401 && onLoggedOut) onLoggedOut();
    if (!resp.ok) throw new ApiError(data?.error ?? `Request failed (HTTP ${resp.status}).`, resp.status);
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

export type PoolInfo = {
    limits: { memory: number | null, disk: number | null, cpu: number | null, ports: number | null };
    used: { memory: number, cpu: number, disk: number, ports: number, servers: number };
};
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
    minimums: { memory: number, disk: number, cpu: number };
    minSet: { memory: number | null, disk: number | null, cpu: number | null };
    portsNeeded: number;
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
