const modulename = 'AdminStore:SteamProvider';
import crypto from 'node:crypto';
import got from '@lib/got';
import consoleFactory from '@lib/console';
const console = consoleFactory(modulename);

const STEAM_OPENID = 'https://steamcommunity.com/openid/login';
const OPENID_NS = 'http://specs.openid.net/auth/2.0';
const CLAIMED_ID_REGEX = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/;

export type UserInfoType = {
    /** Steam persona name */
    name: string;
    /** Steam profile url */
    profile: string;
    /** OpenID claimed id, https://steamcommunity.com/openid/id/<SteamID64> */
    nameid: string;
    picture: string | undefined;
};

const getState = (stateKern: string) => {
    return crypto.createHash('sha1').update(`gma:steam:${stateKern}`).digest('hex');
};


/**
 * "Sign in through Steam" (OpenID 2.0). Replaces gmAdmin's Cfx.re login.
 * Admins are linked to their SteamID64, which is also what the game server reports for players.
 */
export default class SteamProvider {
    /**
     * Returns the Steam login URL
     */
    getAuthURL(redirectUri: string, stateKern: string) {
        const returnTo = new URL(redirectUri);
        returnTo.searchParams.set('state', getState(stateKern));
        const params = new URLSearchParams({
            'openid.ns': OPENID_NS,
            'openid.mode': 'checkid_setup',
            'openid.return_to': returnTo.toString(),
            'openid.realm': returnTo.origin,
            'openid.identity': `${OPENID_NS}/identifier_select`,
            'openid.claimed_id': `${OPENID_NS}/identifier_select`,
        });
        return `${STEAM_OPENID}?${params.toString()}`;
    }

    /**
     * Checks the callback with Steam (check_authentication) and returns the SteamID64
     */
    async processCallback(sessionCallbackUri: string, sessionStateKern: string, callbackUri: string) {
        const parsed = new URL(callbackUri);
        const params = parsed.searchParams;
        if (params.get('state') !== getState(sessionStateKern)) {
            throw new Error('state mismatch');
        }
        if (params.get('openid.mode') !== 'id_res') {
            throw new Error('Steam login was cancelled.');
        }
        const returnTo = params.get('openid.return_to') ?? '';
        if (!returnTo.startsWith(sessionCallbackUri)) {
            throw new Error('return_to mismatch');
        }
        const claimedId = params.get('openid.claimed_id') ?? '';
        const match = CLAIMED_ID_REGEX.exec(claimedId);
        if (!match) throw new Error('Invalid Steam claimed_id.');

        //Ask Steam if the signature is valid
        const verify = new URLSearchParams();
        for (const [key, value] of params) {
            if (key.startsWith('openid.')) verify.set(key, value);
        }
        verify.set('openid.mode', 'check_authentication');
        const resp = await got.post(STEAM_OPENID, {
            body: verify.toString(),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: { request: 10_000 },
        }).text();
        if (!/is_valid\s*:\s*true/.test(resp)) {
            throw new Error('Steam could not verify the login.');
        }
        return { steamId64: match[1], claimedId };
    }

    /**
     * Name and avatar from the public profile (no API key needed)
     */
    async getUserInfo(steamId64: string, claimedId: string): Promise<UserInfoType> {
        const profile = `https://steamcommunity.com/profiles/${steamId64}`;
        let name = steamId64;
        let picture: string | undefined;
        try {
            const xml = await got(`${profile}?xml=1`, { timeout: { request: 8_000 } }).text();
            const nameMatch = /<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/s.exec(xml);
            const avatarMatch = /<avatarFull><!\[CDATA\[(https:\/\/[^\]]+)\]\]><\/avatarFull>/.exec(xml);
            if (nameMatch?.[1]) name = nameMatch[1].trim();
            if (avatarMatch?.[1]) picture = avatarMatch[1];
        } catch (error) {
            console.verbose.warn(`Could not load the Steam profile of ${steamId64}: ${(error as Error).message}`);
        }
        return { name, profile, nameid: claimedId, picture };
    }
}
