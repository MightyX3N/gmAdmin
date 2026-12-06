import type { PlayerIdsObjectType } from "@shared/otherTypes";
import consts from "@shared/consts";
import { shortenId } from "@shared/utils";


/**
 * Validates a single identifier and return its parts lowercased
 */
export const parsePlayerId = (idString: string) => {
    if (typeof idString !== 'string') {
        return { isIdValid: false, idType: null, idValue: null, idlowerCased: null };
    }

    const idlowerCased = idString.toLocaleLowerCase();
    const [idType, idValue] = idlowerCased.split(':', 2);
    const validator = consts.validIdentifiers[idType as keyof typeof consts.validIdentifiers];
    if (validator && validator.test(idlowerCased)) {
        return { isIdValid: true, idType, idValue, idlowerCased };
    } else {
        return { isIdValid: false, idType, idValue, idlowerCased };
    }
}


/**
 * Get valid, invalid and license identifier from array of ids
 */
export const parsePlayerIds = (ids: string[]) => {
    let invalidIdsArray: string[] = [];
    let validIdsArray: string[] = [];
    const validIdsObject: PlayerIdsObjectType = {
        discord: null,
        fivem: null,
        license: null,
        license2: null,
        ip: null,
        live: null,
        steam: null,
        xbl: null,
    }

    for (const idString of ids) {
        if (typeof idString !== 'string') continue;
        const { isIdValid, idType, idValue } = parsePlayerId(idString);
        if (isIdValid) {
            validIdsArray.push(idString);
            validIdsObject[idType as keyof PlayerIdsObjectType] = idValue;
        } else {
            invalidIdsArray.push(idString);
        }
    }

    //gmAdmin: the player's database key ("license" in gmAdmin's code) is the SteamID64
    if (!validIdsObject.license && validIdsObject[consts.primaryIdType as keyof PlayerIdsObjectType]) {
        validIdsObject.license = validIdsObject[consts.primaryIdType as keyof PlayerIdsObjectType] ?? null;
    }

    return { invalidIdsArray, validIdsArray, validIdsObject };
}


/**
 * Get valid and invalid player HWIDs
 */
export const filterPlayerHwids = (hwids: string[]) => {
    let invalidHwidsArray: string[] = [];
    let validHwidsArray: string[] = [];

    for (const hwidString of hwids) {
        if (typeof hwidString !== 'string') continue;
        if (consts.regexValidHwidToken.test(hwidString)) {
            validHwidsArray.push(hwidString);
        } else {
            invalidHwidsArray.push(hwidString);
        }
    }

    return { invalidHwidsArray, validHwidsArray };
}


/**
 * Attempts to parse a user-provided string into an array of valid identifiers.
 * This function is lenient and will attempt to parse any string into an array of valid identifiers.
 * For non-prefixed ids, it will attempt to parse it as discord, fivem, steam, or license.
 * Returns an array of valid ids/hwids, and array of invalid identifiers.
 * 
 * Stricter version of this function is parsePlayerIds
 */
export const parseLaxIdsArrayInput = (fullInput: string) => {
    const validIds: string[] = [];
    const validHwids: string[] = [];
    const invalids: string[] = [];

    if (typeof fullInput !== 'string') {
        return { validIds, validHwids, invalids };
    }
    const inputs = fullInput.toLowerCase().split(/[,;\s]+/g).filter(Boolean);

    for (const input of inputs) {
        //Old STEAM_X:Y:Z ids are converted to SteamID64
        const steam2 = /^steam_[0-5]:([01]):(\d+)$/.exec(input);
        if (steam2) {
            const id64 = (76561197960265728n + BigInt(steam2[2]) * 2n + BigInt(steam2[1])).toString();
            validIds.push(`steam:${id64}`);
            continue;
        }
        if (input.includes(':')) {
            if (consts.regexValidHwidToken.test(input)) {
                validHwids.push(input);
            } else if (Object.values(consts.validIdentifiers).some((regex) => regex.test(input))) {
                validIds.push(input);
            } else {
                const [type, value] = input.split(':', 1);
                if (consts.validIdentifierParts[type as keyof typeof consts.validIdentifierParts]?.test(value)) {
                    validIds.push(input);
                } else {
                    invalids.push(input);
                }
            }
        } else if (consts.validIdentifierParts.steam.test(input)) {
            validIds.push(`steam:${input}`);
        } else if (consts.validIdentifierParts.discord.test(input)) {
            validIds.push(`discord:${input}`);
        } else if (consts.validIdentifierParts.license.test(input)) {
            validIds.push(`license:${input}`);
        } else {
            invalids.push(input);
        }
    }

    return { validIds, validHwids, invalids };
}


/**
 * Extracts the steam:<SteamID64> identifier from the Steam OpenID claimed id.
 * Example: https://steamcommunity.com/openid/id/76561197960287930 -> steam:76561197960287930
 */
export const getIdFromOauthNameid = (nameid: string) => {
    const res = /\/openid\/id\/(7656119\d{10})$/.exec(nameid);
    return res ? `steam:${res[1]}` : false;
}


/**
 * Returns a string of shortened IDs/HWIDs
 */
export const summarizeIdsArray = (ids: string[]) => {
    if (!Array.isArray(ids)) return '<invalid list>';
    if (ids.length === 0) return '<empty list>';
    const shortList = ids.map(id => shortenId(id)).join(', ');
    return `[${shortList}]`;
}
