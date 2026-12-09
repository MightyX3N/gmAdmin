/**
 * Accounts' pictures from Steam: for every admin with a Steam ID (logged in with Steam, Link Steam, or typed in
 * Your account), kept in the hosting database (one for all servers) and looked up again once a day.
 */
import got from '@lib/got';
import { getSetting, hostSteamApiKey, setSetting } from './db';

const DAY = 86_400_000;
const keyOf = (name: string) => `steam_picture:${name.toLowerCase()}`;
const asking = new Set<string>();

/** The picture and name of a Steam account: with the host's Steam Web API key, else from the public profile */
export const fetchSteamProfile = async (steamId64: string): Promise<{ picture?: string, name?: string }> => {
    const apiKey = hostSteamApiKey();
    if (apiKey) {
        try {
            const data = await got('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/', {
                searchParams: { key: apiKey, steamids: steamId64 }, timeout: { request: 8000 },
            }).json<any>();
            const p = data?.response?.players?.[0];
            if (typeof p?.avatarfull === 'string' && p.avatarfull.startsWith('https://')) return { picture: p.avatarfull, name: p.personaname };
        } catch { }
    }
    try {
        const xml = await got(`https://steamcommunity.com/profiles/${steamId64}?xml=1`, { timeout: { request: 8000 } }).text();
        return {
            picture: /<avatarFull><!\[CDATA\[(https:\/\/[^\]]+)\]\]><\/avatarFull>/.exec(xml)?.[1],
            name: /<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/s.exec(xml)?.[1]?.trim(),
        };
    } catch {
        return {};
    }
};

export const setSteamPicture = (adminName: string, url: string | undefined, name?: string) => {
    try {
        setSetting(keyOf(adminName), url ? `${Date.now()}|${url}|${(name ?? '').replace(/\|/g, '')}` : '');
    } catch { }
};

/** The Steam name stored with the picture */
export const steamNameOf = (adminName: string) => {
    try {
        return getSetting(keyOf(adminName)).split('|')[2] || undefined;
    } catch {
        return undefined;
    }
};

/**
 * The admin's picture now (or undefined), and asks Steam again in the background when it is a day old or missing
 */
export const steamPictureOf = (adminName: string, steamIdentifier: string | undefined) => {
    let stored = '';
    try {
        stored = getSetting(keyOf(adminName));
    } catch {
        return undefined;
    }
    const [at, url] = stored ? [Number(stored.split('|')[0]), stored.split('|')[1] ?? ''] : [0, ''];
    const id64 = /^steam:(7656119\d{10})$/.exec(steamIdentifier ?? '')?.[1];
    if (id64 && Date.now() - at > DAY && !asking.has(adminName)) {
        asking.add(adminName);
        fetchSteamProfile(id64).then((p) => setSteamPicture(adminName, p.picture, p.name)).finally(() => asking.delete(adminName));
    }
    if (!id64) return undefined;
    return url || undefined;
};
