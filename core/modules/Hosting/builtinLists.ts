/**
 * The allowlist and bans of games gmAdmin runs itself (Garry's Mod): kept in the server's own gmAdmin database
 * (txAdmin's), with Steam IDs. Used by the Allowlist and Bans pages, like a game's file or command lists.
 */
import { calcExpirationFromDuration, now } from '@lib/misc';
import type { DatabaseActionBanType } from '@modules/Database/databaseTypes';
import { DatabasePlayer } from '@lib/player/playerClasses';
import { serverContext } from '@lib/serverContext';
import { all, one, run } from './db';
import { BUILTIN_ADMIN_LEVELS } from './playerSources';

export type BuiltinEntry = {
    id: string;
    name: string;
    reason?: string;
    /** who added or banned */
    by?: string;
    at?: number;
    /** bans: when it ends (false: never) */
    ends?: number | false;
    /** allowlist: asked to join and is waiting for someone to let them in */
    waiting?: boolean;
};

const db = () => txCore.database;
const chainOf = () => (db() as any).actions?.chain ?? (db() as any).obj?.chain;

/** A Steam ID in any of its usual shapes (or a name of someone who played here) as gmAdmin's steam:7656... */
export const steamIdOf = (input: string): { ids: string[], name: string | false } => {
    const t = input.trim();
    if (/^steam:7656119\d{10}$/i.test(t)) return { ids: [t.toLowerCase()], name: false };
    if (/^7656119\d{10}$/.test(t)) return { ids: [`steam:${t}`], name: false };
    const legacy = /^STEAM_[0-5]:([01]):(\d+)$/i.exec(t);
    if (legacy) return { ids: [`steam:${(76561197960265728n + BigInt(legacy[2]) * 2n + BigInt(legacy[1])).toString()}`], name: false };
    const m = /steamcommunity\.com\/profiles\/(7656119\d{10})/.exec(t);
    if (m) return { ids: [`steam:${m[1]}`], name: false };
    //someone who played on this server
    const lower = t.toLowerCase();
    const players = db().players.findMany((p: any) => String(p.displayName ?? '').toLowerCase() === lower || String(p.pureName ?? '').toLowerCase() === lower);
    if (players.length === 1) return { ids: players[0].ids?.length ? players[0].ids : [`steam:${players[0].license}`], name: players[0].displayName };
    if (players.length > 1) throw new Error(`More than one player was called ${t}. Use their Steam ID.`);
    throw new Error(`No player called ${t} played here. Use their Steam ID (like 76561198000000000).`);
};

/** The Steam name of an account (its public profile), for lists that only got an ID */
const steamName = async (identifier: string) => {
    const id64 = /^steam:(7656119\d{10})$/.exec(identifier)?.[1];
    if (!id64) return undefined;
    try {
        const resp = await fetch(`https://steamcommunity.com/profiles/${id64}?xml=1`, { signal: AbortSignal.timeout(6000) });
        const xml = await resp.text();
        return /<steamID><!\[CDATA\[(.*?)\]\]><\/steamID>/s.exec(xml)?.[1]?.trim() || undefined;
    } catch {
        return undefined;
    }
};

//MARK: Bans
export const readBans = (): BuiltinEntry[] => {
    const ts = now();
    const all = (chainOf()?.get('actions').value() ?? []) as any[];
    return all
        .filter((a) => a.type === 'ban' && !a.revocation?.timestamp && (a.expiration === false || a.expiration > ts))
        .sort((a, b) => b.timestamp - a.timestamp)
        .map((a: DatabaseActionBanType) => ({
            id: a.id,
            name: a.playerName || a.ids[0] || a.id,
            reason: a.reason,
            by: a.author,
            at: a.timestamp,
            ends: a.expiration,
        }));
};

export const addBan = async (admin: string, input: { name: string, reason?: string, duration?: string }) => {
    const found = steamIdOf(input.name);
    const ids = found.ids;
    const name = found.name || await steamName(ids[0]);
    const reason = input.reason?.trim() || 'No reason given';
    const { expiration, duration } = calcExpirationFromDuration(input.duration?.trim() || 'permanent');
    const playerName = name || input.name.trim();
    const actionId = db().actions.registerBan(ids, admin, reason, expiration, playerName);
    //on the server right now: the game kicks them (the companion addon listens for this)
    if (!txCore.fxRunner.isIdle) {
        const tOptions: any = { author: txCore.adminStore.getAdminPublicName(admin, 'punishment'), reason };
        let kickMessage;
        if (expiration !== false && duration) {
            tOptions.expiration = txCore.translator.tDuration(duration * 1000, { units: ['d', 'h'] });
            kickMessage = txCore.translator.t('ban_messages.kick_temporary', tOptions);
        } else {
            kickMessage = txCore.translator.t('ban_messages.kick_permanent', tOptions);
        }
        txCore.fxRunner.sendEvent('playerBanned', {
            author: admin, reason, actionId, expiration, durationInput: input.duration || 'permanent',
            durationTranslated: tOptions.expiration ?? null, targetNetId: null, targetIds: ids, targetHwids: [], targetName: playerName, kickMessage,
        });
    }
    return playerName;
};

export const removeBan = (admin: string, actionId: string) => {
    db().actions.revoke(actionId, admin, ['ban']);
};

//MARK: Allowlist
export const allowlistOn = () => txConfig.whitelist.mode !== 'disabled';

export const readAllowlist = (): BuiltinEntry[] => {
    const players = db().players.findMany((p: any) => !!p.tsWhitelisted).map((p: any) => ({
        id: `steam:${p.license}`, name: p.displayName, at: p.tsWhitelisted,
    }));
    const approvals = db().whitelist.findManyApprovals().map((a: any) => ({
        id: a.identifier, name: a.playerName, by: a.approvedBy, at: a.tsApproved,
    })).filter((a) => !players.some((p) => p.id === a.id));
    const waiting = db().whitelist.findManyRequests().map((r: any) => ({
        id: r.id, name: r.playerDisplayName, at: r.tsLastAttempt, waiting: true,
    }));
    return [...waiting, ...players, ...approvals];
};

export const addAllowlist = async (admin: string, input: string) => {
    //someone who asked to join (a request id, R1234)
    const req = /^R[0-9A-Z]{4}$/.test(input.trim()) ? db().whitelist.findManyRequests({ id: input.trim() })[0] : undefined;
    const { ids, name } = req ? { ids: [`steam:${req.license}`], name: req.playerDisplayName } : steamIdOf(input);
    const identifier = ids.find((i) => i.startsWith('steam:')) ?? ids[0];
    if (readAllowlist().some((e) => !e.waiting && e.id === identifier)) throw new Error('That player is already on the allowlist.');
    const playerName = name || await steamName(identifier) || input.trim();
    const license = identifier.replace(/^steam:/, '');
    if (db().players.findOne(license)) {
        new DatabasePlayer(license).setWhitelist(true);
    } else {
        db().whitelist.registerApproval({ identifier, playerName, playerAvatar: null, tsApproved: now(), approvedBy: admin });
    }
    db().whitelist.removeManyRequests({ license });
    txCore.fxRunner.sendEvent('whitelistPlayer', { action: 'added', license, playerName, adminName: admin });
    return playerName;
};

export const removeAllowlist = (admin: string, id: string) => {
    if (/^R[0-9A-Z]{4}$/.test(id)) {
        db().whitelist.removeManyRequests({ id });
        return;
    }
    const license = id.replace(/^steam:/, '');
    if (db().players.findOne(license)) new DatabasePlayer(license).setWhitelist(false);
    //approvals are kept as steam:<id>; an id given without it (the API, the assistant) is the same player
    db().whitelist.removeManyApprovals({ identifier: `steam:${license}` });
    if (id !== `steam:${license}`) db().whitelist.removeManyApprovals({ identifier: id });
    txCore.fxRunner.sendEvent('whitelistPlayer', { action: 'removed', license, playerName: id, adminName: admin });
};

export const setAllowlistOn = (admin: string, on: boolean) => {
    //on: players need to be let in (any other mode the host picked, like Discord roles, stays)
    if (on && allowlistOn()) return;
    txCore.configStore.saveConfigs({ whitelist: { mode: on ? 'approvedLicense' : 'disabled' } } as any, admin);
};

//MARK: Admins (in the game)
/** What each level may do in the in-game menu */
export const LEVEL_PERMS: Record<string, string[] | 'all'> = {
    admin: 'all',
    moderator: ['players.direct_message', 'players.warn', 'players.kick', 'players.ban', 'players.spectate', 'menu.viewids'],
};
const srvId = () => {
    const id = serverContext.current()?.id;
    if (!id) throw new Error('No server.');
    return id;
};

export const readAdmins = (): BuiltinEntry[] & { level?: string }[] => all<any>(
    'SELECT steam, name, level, added_by, added_at FROM ingame_admins WHERE server_id = ? ORDER BY name COLLATE NOCASE', srvId(),
).map((r) => ({ id: r.steam, name: r.name, level: r.level, by: r.added_by ?? undefined, at: Math.floor(r.added_at / 1000) }));

export const addAdmin = async (admin: string, input: string, level: string) => {
    if (!BUILTIN_ADMIN_LEVELS.some((l) => l.value === level)) throw new Error('Pick what they may do.');
    const { ids, name } = steamIdOf(input);
    const identifier = ids.find((i) => i.startsWith('steam:')) ?? ids[0];
    const playerName = name || await steamName(identifier) || input.trim();
    run(`INSERT INTO ingame_admins (server_id, steam, name, level, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(server_id, steam) DO UPDATE SET name = excluded.name, level = excluded.level`, srvId(), identifier, playerName, level, admin, Date.now());
    //on the server now: the addon asks again who is an admin
    if (!txCore.fxRunner.isIdle) txCore.fxRunner.sendEvent('adminsUpdated', { ids: [identifier] });
    return playerName;
};

export const removeAdmin = (id: string) => {
    run('DELETE FROM ingame_admins WHERE server_id = ? AND steam = ?', srvId(), id);
    if (!txCore.fxRunner.isIdle) txCore.fxRunner.sendEvent('adminsUpdated', { ids: [id] });
};

/** An in-game admin of a server by their identifiers (steam:…), for the game's gmAdmin addon */
export const ingameAdminOf = (serverId: string, identifiers: string[]) => {
    const steam = identifiers.map((i) => i.toLowerCase()).filter((i) => i.startsWith('steam:'));
    if (!steam.length) return undefined;
    return one<{ steam: string, name: string, level: string }>(
        `SELECT steam, name, level FROM ingame_admins WHERE server_id = ? AND steam IN (${steam.map(() => '?').join(',')})`, serverId, ...steam);
};
