import { all, getDb, one, run } from './db';
import { AsyncLocalStorage } from 'node:async_hooks';
import { serverContext } from '@lib/serverContext';

/**
 * false while a request that isn't about one server runs (logins, account pages, the assistant's settings...):
 * the panel still names its server, but what happens isn't that server's history. true: it is (the assistant
 * doing something on a server for someone).
 */
export const historyScope = new AsyncLocalStorage<boolean>();

/**
 * A server's History: what admins did on it (bans, the allowlist, kicks, start/stop, commands, settings, files...).
 * Written by AuthedAdmin.logAction/logCommand when they run for a server; the action log keeps the full text too.
 */

/** What kind of action a log line is, from the words gmAdmin's own routes start their lines with */
const KINDS: [RegExp, string][] = [
    [/^Banned/i, 'Ban'],
    [/^(Unbanned|Revoked ban)/i, 'Unban'],
    [/^(Warned|Revoked warn)/i, 'Warn'],
    [/^(Set notes|Deleted IDs)/i, 'Players'],
    [/^Kick/i, 'Kick'],
    [/^Changed the .* settings\.$/i, 'Settings'],
    [/(allowlist|whitelist)/i, 'Allowlist'],
    [/^(DM to|Sending announcement)/i, 'Message'],
    [/^(START|STOP|RESTART) SERVER$|^Accepted the game's EULA|^Reinstalled server/i, 'Server'],
    [/restart schedule|scheduled restart|^Scheduling server restart/i, 'Restarts'],
    [/admins? of this server|^Changed what .* can do on this server/i, 'Admins'],
    [/(Workshop|addon|plugin|^Installed |^Removed .* from .*\/$)/i, 'Addons'],
    [/^(Edited|Uploaded|Created|Renamed|Moved|Copied|Deleted|Compressed|Extracted) /i, 'Files'],
    [/(settings|^Changed where)/i, 'Settings'],
];
export const historyKind = (text: string, command = false) => {
    if (command && !/^(START|STOP|RESTART) SERVER$/.test(text)) return 'Command';
    return KINDS.find(([re]) => re.test(text))?.[1] ?? 'Other';
};
/** Shown text: the start/stop lines read like the rest */
const SHOWN: Record<string, string> = {
    'START SERVER': 'Started the server',
    'STOP SERVER': 'Stopped the server',
    'RESTART SERVER': 'Restarted the server',
};

const KEEP = 5000;
let writes = 0;

/** The host changing another account's server: said so in its History ("by the host") */
const byHost = (by: string, srvId: string) => {
    try {
        const owner = one<{ username: string }>('SELECT u.username FROM servers s JOIN users u ON u.id = s.owner_id WHERE s.gm_server_id = ?', srvId)?.username;
        if (!owner || owner.toLowerCase() === by.toLowerCase()) return by;
        const admin = txCore.adminStore.getAdminByName(by) as any;
        const isHost = admin && (admin.master || admin.permissions?.includes('all_permissions'));
        return isHost ? `${by} (the host)` : by;
    } catch {
        return by;
    }
};
export const recordHistory = (by: string, text: string, opts: { command?: boolean, assistant?: boolean } = {}) => {
    //only what was done for a server picked explicitly (logins and host changes aren't a server's history)
    const srvId = serverContext.explicit()?.id;
    if (!srvId || historyScope.getStore() === false || !getDb()) return;
    try {
        run('INSERT INTO server_history (server_id, ts, by, kind, text, assistant) VALUES (?, ?, ?, ?, ?, ?)',
            srvId, Date.now(), byHost(by, srvId), historyKind(text, opts.command), (SHOWN[text] ?? text).slice(0, 1000), opts.assistant ? 1 : 0);
        //keep the newest lines of each server
        if (++writes % 100 === 0) {
            run(`DELETE FROM server_history WHERE server_id = ? AND id < COALESCE(
                (SELECT id FROM server_history WHERE server_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?), 0)`, srvId, srvId, KEEP - 1);
        }
    } catch { /* the history is best-effort, the action log has it all */ }
};

export type HistoryRow = { id: number, ts: number, by: string, kind: string, text: string, assistant: boolean };
export const readHistory = (srvId: string, before?: number, limit = 100) => all<any>(
    `SELECT id, ts, by, kind, text, assistant FROM server_history WHERE server_id = ? ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`,
    ...(before ? [srvId, before, limit] : [srvId, limit]),
).map((r) => ({ ...r, assistant: !!r.assistant })) as HistoryRow[];

export const removeServerHistory = (srvId: string) => { try { run('DELETE FROM server_history WHERE server_id = ?', srvId); } catch { } };
