/**
 * Which game server this browser tab is looking at.
 * Every request and live connection to gmAdmin carries it (header / socket query / cookie),
 * so the pages themselves don't need to know about multiple servers.
 * Kept per tab (sessionStorage), with the last used one as the default for new tabs.
 */
const KEY = 'gmadmin.server';
const DEFAULT_ID = 'main';
const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]{1,16}$/i.test(v);

const pickInitial = () => {
    try {
        const fromUrl = new URLSearchParams(globalThis.location?.search ?? '').get('server');
        if (validId(fromUrl)) return fromUrl;
    } catch { }
    try {
        const fromTab = sessionStorage.getItem(KEY);
        if (validId(fromTab)) return fromTab;
    } catch { }
    try {
        const last = localStorage.getItem(KEY);
        if (validId(last)) return last;
    } catch { }
    return DEFAULT_ID;
};

let currentId = pickInitial();

const remember = (id: string) => {
    try { sessionStorage.setItem(KEY, id); } catch { }
    try { localStorage.setItem(KEY, id); } catch { }
    //for links opened directly (downloads) that can't carry the header
    if (typeof document !== 'undefined') document.cookie = `gmadmin_server=${encodeURIComponent(id)}; path=/; SameSite=Lax`;
};
remember(currentId);

export const getCurrentServerId = () => currentId;

/**
 * Switches this tab to another server. Reloads the panel so every page, cache and live
 * connection starts fresh for that server.
 */
export const switchServer = (id: string, path = '/') => {
    if (!validId(id)) return;
    currentId = id;
    remember(id);
    window.location.href = path;
};

/**
 * Adds the server to every request the panel makes to gmAdmin itself
 */
export const installServerFetch = () => {
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const sameOrigin = url.startsWith('/') || url.startsWith(window.location.origin) || url.startsWith('https://monitor/');
        if (!sameOrigin) return original(input, init);
        const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
        if (!headers.has('X-GmAdmin-Server')) headers.set('X-GmAdmin-Server', currentId);
        const resp = await original(input, { ...init, headers });
        //the server was removed (or the id is stale): go back to the main one
        if (resp.status === 404 && resp.headers.get('X-GmAdmin-Unknown-Server') && currentId !== DEFAULT_ID) {
            switchServer(DEFAULT_ID);
        }
        return resp;
    };
};
