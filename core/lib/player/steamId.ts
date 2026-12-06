import got from '@lib/got';

const ID64_REGEX = /^7656119\d{10}$/;

/**
 * Turns what an admin typed into a SteamID64.
 * Accepts: 7656119..., steam:7656119..., STEAM_0:1:1234, [U:1:1234],
 * steamcommunity.com/profiles/<id> and steamcommunity.com/id/<vanity> (looked up on Steam).
 * Returns the provider data stored on the admin ({ id: name/id, identifier: steam:<id64> }).
 */
export const resolveSteamInput = async (rawInput: string) => {
    const input = rawInput.trim();
    let id64: string | undefined;

    const prefixed = /^steam:(\d+)$/i.exec(input);
    const steam2 = /^STEAM_[0-5]:([01]):(\d+)$/i.exec(input);
    const steam3 = /^\[?U:1:(\d+)\]?$/i.exec(input);
    const profile = /steamcommunity\.com\/profiles\/(\d+)/i.exec(input);
    const vanity = /steamcommunity\.com\/id\/([\w-]+)/i.exec(input);

    if (ID64_REGEX.test(input)) {
        id64 = input;
    } else if (prefixed) {
        id64 = prefixed[1];
    } else if (steam2) {
        id64 = (76561197960265728n + BigInt(steam2[2]) * 2n + BigInt(steam2[1])).toString();
    } else if (steam3) {
        id64 = (76561197960265728n + BigInt(steam3[1])).toString();
    } else if (profile) {
        id64 = profile[1];
    } else if (vanity) {
        const xml = await got(`https://steamcommunity.com/id/${vanity[1]}?xml=1`, { timeout: { request: 8000 } }).text();
        const match = /<steamID64>(\d+)<\/steamID64>/.exec(xml);
        if (!match) throw new Error(`Could not find the Steam profile "${vanity[1]}".`);
        id64 = match[1];
    }

    if (!id64 || !ID64_REGEX.test(id64)) {
        throw new Error('Invalid Steam ID. Use the SteamID64 (7656119...), STEAM_0:X:Y or a steamcommunity.com profile link.');
    }
    return {
        id: id64,
        identifier: `steam:${id64}`,
    };
};
