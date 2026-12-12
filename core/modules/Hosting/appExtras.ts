/**
 * Apps like games: an app's History (who did what, starts and stops, sign-ins), its Players with an allow list and
 * bans (kept by gmAdmin, enforced at "Sign in with gmAdmin" or asked through gmAdmin's API by the app, its plugin or an
 * extension), its key for that API, and its Discord messages (status, alerts, logs) through the host's Discord bot
 * or the owner's own.
 */
import crypto from 'node:crypto';
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting } from './db';
import { seal, unseal } from './secrets';
import { UserError, type UserRow } from './servers';
import type { AppRow } from './apps';
const console = consoleFactory('Hosting:Apps');

//MARK: History
export type HistoryKind = 'power' | 'change' | 'players' | 'command' | 'problem';
/** One line of an app's History */
export const addAppHistory = (app: Pick<AppRow, 'id'>, who: string, kind: HistoryKind, what: string) => {
    try {
        run('INSERT INTO app_history (app_id, at, who, kind, what) VALUES (?, ?, ?, ?, ?)', app.id, Date.now(), who.slice(0, 64), kind, what.slice(0, 500));
        //kept a year
        if (Math.random() < 0.02) run('DELETE FROM app_history WHERE at < ?', Date.now() - 365 * 864e5);
    } catch (error) {
        console.error(`Couldn't write app history: ${(error as Error).message}`);
    }
};
export const appHistoryOf = (app: Pick<AppRow, 'id'>, opts: { q?: string, kind?: string, before?: number, limit?: number } = {}) => {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const kinds: Record<string, string[]> = { power: ['power', 'problem'], change: ['change', 'command'], players: ['players'] };
    const want = opts.kind && kinds[opts.kind] ? kinds[opts.kind] : null;
    const rows = all<{ id: number, at: number, who: string, kind: string, what: string }>(`SELECT id, at, who, kind, what FROM app_history WHERE app_id = ?
        ${want ? `AND kind IN (${want.map(() => '?').join(',')})` : ''} ${opts.q ? 'AND (what LIKE ? OR who LIKE ?)' : ''} ${opts.before ? 'AND id < ?' : ''}
        ORDER BY id DESC LIMIT ?`, app.id, ...(want ?? []), ...(opts.q ? [`%${opts.q}%`, `%${opts.q}%`] : []), ...(opts.before ? [opts.before] : []), limit + 1);
    return { items: rows.slice(0, limit), more: rows.length > limit };
};

//MARK: Players, allow list and bans
export type PlayerSettings = { on: boolean, allowlist: boolean, enforce: 'signin' | 'api' };
export const playerSettings = (app: Pick<AppRow, 'uuid'>): PlayerSettings => {
    try {
        const s = JSON.parse(getSetting(`app_players_${app.uuid}`, '{}'));
        return { on: !!s.on, allowlist: !!s.allowlist, enforce: s.enforce === 'api' ? 'api' : 'signin' };
    } catch {
        return { on: false, allowlist: false, enforce: 'signin' };
    }
};
export const savePlayerSettings = (app: Pick<AppRow, 'uuid'>, input: Partial<PlayerSettings>) => {
    const cur = playerSettings(app);
    const next: PlayerSettings = {
        on: input.on === undefined ? cur.on : !!input.on,
        allowlist: input.allowlist === undefined ? cur.allowlist : !!input.allowlist,
        enforce: input.enforce === undefined ? cur.enforce : input.enforce === 'api' ? 'api' : 'signin',
    };
    setSetting(`app_players_${app.uuid}`, JSON.stringify(next));
    return next;
};
/** If something really checks the lists: an app that signs people in with gmAdmin, or one that has asked the API */
export const playersEnforced = async (app: Pick<AppRow, 'uuid'>) => {
    const s = playerSettings(app);
    if (s.enforce === 'api') return !!getSetting(`app_key_asked_${app.uuid}`);
    const { oidcClients } = await import('./oidc');
    return oidcClients().some((c) => c.appId === app.uuid);
};

const findUser = (who: string) => one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE OR uuid = ?', who.trim(), who.trim(), who.trim());
const activeBan = (app: Pick<AppRow, 'id'>, userId: number) => one<{ id: number, reason: string, until: number | null }>(
    'SELECT id, reason, until FROM app_bans WHERE app_id = ? AND user_id = ? AND revoked = 0 AND (until IS NULL OR until > ?) ORDER BY id DESC LIMIT 1', app.id, userId, Date.now());

/** May this account use the app? (banned, or not on the allow list when the allow list is on) */
export const playerCheck = (app: Pick<AppRow, 'id' | 'uuid'>, user: Pick<UserRow, 'id'>) => {
    const s = playerSettings(app);
    if (!s.on) return { ok: true, why: 'players are off for this app' };
    const ban = activeBan(app, user.id);
    if (ban) return { ok: false, why: `banned${ban.until ? ` until ${new Date(ban.until).toLocaleDateString()}` : ''}${ban.reason ? `: ${ban.reason}` : ''}` };
    if (s.allowlist && !one('SELECT 1 FROM app_allow WHERE app_id = ? AND user_id = ?', app.id, user.id)) return { ok: false, why: 'not on the allow list' };
    return { ok: true, why: s.allowlist ? 'on the allow list' : 'not banned' };
};
/** Someone signed in to the app (or the app asked about them and they may): they're one of its players */
export const sawPlayer = (app: Pick<AppRow, 'id'>, user: Pick<UserRow, 'id' | 'username'>, why: string, history = true) => {
    const now = Date.now();
    run(`INSERT INTO app_players (app_id, user_id, first_seen, last_seen) VALUES (?, ?, ?, ?)
        ON CONFLICT(app_id, user_id) DO UPDATE SET last_seen = excluded.last_seen`, app.id, user.id, now, now);
    if (history) addAppHistory(app, user.username, 'players', `Signed in (allowed: ${why})`);
};
export const playersOf = (app: Pick<AppRow, 'id'>) => {
    const players = all<{ user_id: number, username: string, first_seen: number, last_seen: number }>(`SELECT p.user_id, u.username, p.first_seen, p.last_seen
        FROM app_players p JOIN users u ON u.id = p.user_id WHERE p.app_id = ? ORDER BY p.last_seen DESC`, app.id);
    const allow = new Set(all<{ user_id: number }>('SELECT user_id FROM app_allow WHERE app_id = ?', app.id).map((r) => r.user_id));
    const allowList = all<{ user_id: number, username: string, by: string, at: number }>(`SELECT a.user_id, u.username, a.by, a.at FROM app_allow a
        JOIN users u ON u.id = a.user_id WHERE a.app_id = ? ORDER BY u.username COLLATE NOCASE`, app.id);
    const bans = all<{ id: number, user_id: number, username: string, reason: string, until: number | null, by: string, at: number }>(`SELECT b.id, b.user_id, u.username,
        b.reason, b.until, b.by, b.at FROM app_bans b JOIN users u ON u.id = b.user_id WHERE b.app_id = ? AND b.revoked = 0 AND (b.until IS NULL OR b.until > ?)
        ORDER BY b.id DESC`, app.id, Date.now());
    const banned = new Set(bans.map((b) => b.user_id));
    return {
        players: players.map((p) => ({ userId: p.user_id, name: p.username, firstSeen: p.first_seen, lastSeen: p.last_seen, allowed: allow.has(p.user_id), banned: banned.has(p.user_id) })),
        allow: allowList.map((a) => ({ userId: a.user_id, name: a.username, by: a.by, at: a.at })),
        bans: bans.map((b) => ({ id: b.id, userId: b.user_id, name: b.username, reason: b.reason, until: b.until, by: b.by, at: b.at })),
    };
};
export const allowAdd = (app: Pick<AppRow, 'id'>, who: string, by: string) => {
    const u = findUser(who);
    if (!u) throw new UserError(`No account is called ${who}.`);
    run('INSERT OR IGNORE INTO app_allow (app_id, user_id, by, at) VALUES (?, ?, ?, ?)', app.id, u.id, by, Date.now());
    addAppHistory(app, by, 'players', `Added <b>${esc(u.username)}</b> to the allow list`);
    return u.username;
};
export const allowRemove = (app: Pick<AppRow, 'id'>, userId: number, by: string) => {
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', userId);
    run('DELETE FROM app_allow WHERE app_id = ? AND user_id = ?', app.id, userId);
    if (u) addAppHistory(app, by, 'players', `Took <b>${esc(u.username)}</b> off the allow list`);
};
export const banAdd = (app: Pick<AppRow, 'id'>, who: string, input: { reason?: string, days?: number | null }, by: string) => {
    const u = findUser(who);
    if (!u) throw new UserError(`No account is called ${who}.`);
    const until = input.days ? Date.now() + Math.max(1, Number(input.days)) * 864e5 : null;
    const reason = String(input.reason ?? '').trim().slice(0, 200);
    run('INSERT INTO app_bans (app_id, user_id, reason, until, by, at) VALUES (?, ?, ?, ?, ?, ?)', app.id, u.id, reason, until, by, Date.now());
    addAppHistory(app, by, 'players', `Banned <b>${esc(u.username)}</b> · ${until ? `${input.days} day${input.days === 1 ? '' : 's'}` : 'forever'}${reason ? ` · "${esc(reason)}"` : ''}`);
    return u.username;
};
export const banRevoke = (app: Pick<AppRow, 'id'>, banId: number, by: string) => {
    const b = one<{ user_id: number }>('SELECT user_id FROM app_bans WHERE id = ? AND app_id = ?', banId, app.id);
    if (!b) throw new UserError('No such ban.');
    run('UPDATE app_bans SET revoked = 1 WHERE id = ?', banId);
    const u = one<UserRow>('SELECT * FROM users WHERE id = ?', b.user_id);
    if (u) addAppHistory(app, by, 'players', `Took back the ban of <b>${esc(u.username)}</b>`);
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

//MARK: The app's key (for GET /api/apps/:id/players/allowed)
/** A new key: shown once, only its hash is kept */
export const newAppKey = (app: Pick<AppRow, 'uuid'>) => {
    const key = `gma_${crypto.randomBytes(24).toString('base64url')}`;
    setSetting(`app_key_${app.uuid}`, crypto.createHash('sha256').update(key).digest('hex'));
    return key;
};
export const appKeySet = (app: Pick<AppRow, 'uuid'>) => !!getSetting(`app_key_${app.uuid}`);
export const appKeyOk = (app: Pick<AppRow, 'uuid'>, key: string) => {
    const want = getSetting(`app_key_${app.uuid}`);
    if (!want || !key) return false;
    const got = crypto.createHash('sha256').update(key).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
};
/** The app (its plugin, an extension) asks if someone may join */
export const allowedByApi = (app: AppRow, who: string) => {
    setSetting(`app_key_asked_${app.uuid}`, String(Date.now()));
    const u = findUser(who);
    const s = playerSettings(app);
    if (!u) return { allowed: !s.on || !s.allowlist, known: false, why: 'no gmAdmin account by that name' };
    const c = playerCheck(app, u);
    if (c.ok && s.on) sawPlayer(app, u, c.why, false);
    return { allowed: c.ok, known: true, name: u.username, why: c.why };
};

//MARK: Discord
export type AppDiscord = {
    bot: 'host' | 'own';
    status: { on: boolean, channel: string };
    alerts: { on: boolean, channel: string };
    logs: { on: boolean, channel: string };
    /** from extensions: their keys, turned on */
    more: Record<string, boolean>;
};
const DISCORD = 'https://discord.com/api/v10';
export const discordOf = (app: Pick<AppRow, 'uuid'>): AppDiscord & { ownTokenSet: boolean } => {
    let s: any = {};
    try { s = JSON.parse(getSetting(`app_discord_${app.uuid}`, '{}')); } catch { }
    const part = (x: any) => ({ on: !!x?.on, channel: String(x?.channel ?? '') });
    return { bot: s.bot === 'own' ? 'own' : 'host', status: part(s.status), alerts: part(s.alerts), logs: part(s.logs), more: s.more ?? {}, ownTokenSet: !!s.token };
};
export const hostBotReady = () => !!getSetting('roles_discord_token');
export const saveDiscord = (app: Pick<AppRow, 'uuid'>, input: any) => {
    let s: any = {};
    try { s = JSON.parse(getSetting(`app_discord_${app.uuid}`, '{}')); } catch { }
    const part = (x: any, cur: any) => (x === undefined ? cur : { on: !!x.on, channel: String(x.channel ?? '').replace(/[^\d]/g, '').slice(0, 24), messageId: cur?.channel === String(x.channel ?? '').replace(/[^\d]/g, '') ? cur?.messageId : undefined });
    const next = {
        ...s,
        bot: input.bot === undefined ? s.bot ?? 'host' : input.bot === 'own' ? 'own' : 'host',
        status: part(input.status, s.status), alerts: part(input.alerts, s.alerts), logs: part(input.logs, s.logs),
        more: input.more && typeof input.more === 'object' ? Object.fromEntries(Object.entries(input.more).map(([k, v]) => [k, !!v])) : s.more ?? {},
    };
    //the owner's own bot token is kept sealed, like a password, and never sent back
    if (typeof input.token === 'string' && input.token.trim()) next.token = seal(input.token.trim());
    if (next.bot === 'host' && !hostBotReady()) throw new UserError('The host hasn\'t set up gmAdmin\'s Discord bot (Host area → Roles → Discord). Use your own bot.');
    if (next.bot === 'own' && !next.token) throw new UserError('Paste your bot\'s token.');
    setSetting(`app_discord_${app.uuid}`, JSON.stringify(next));
    return discordOf(app);
};
const tokenOf = (app: Pick<AppRow, 'uuid'>) => {
    let s: any = {};
    try { s = JSON.parse(getSetting(`app_discord_${app.uuid}`, '{}')); } catch { }
    if (s.bot === 'own') { try { return s.token ? unseal(s.token) : null; } catch { return null; } }
    return getSetting('roles_discord_token') || null;
};
const discordCall = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(DISCORD + path, {
        method, headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Discord said ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.status === 204 ? null : res.json();
};
/** Sends a message to one of the app's channels (alerts, logs); nothing when that part is off */
export const discordSend = async (app: Pick<AppRow, 'uuid'>, part: 'alerts' | 'logs', content: string) => {
    const d = discordOf(app);
    const token = tokenOf(app);
    if (!d[part].on || !d[part].channel || !token) return;
    try {
        await discordCall(token, 'POST', `/channels/${d[part].channel}/messages`, { content: content.slice(0, 1990), allowed_mentions: { parse: [] } });
    } catch (error) {
        console.warn(`Discord (${part}) for an app: ${(error as Error).message}`);
    }
};
/** Keeps the status message up to date: one message, edited (a new one when it was deleted) */
export const discordStatus = async (app: AppRow, live: { state: string, address: string | null, users: number | null }) => {
    let s: any = {};
    try { s = JSON.parse(getSetting(`app_discord_${app.uuid}`, '{}')); } catch { }
    const token = tokenOf(app);
    if (!s.status?.on || !s.status.channel || !token) return;
    const up = live.state === 'running';
    const embed = {
        title: app.name, color: up ? 0x22c55e : 0xef4444,
        fields: [
            { name: 'Status', value: up ? 'Online' : live.state === 'unknown' ? 'Unknown' : 'Offline', inline: true },
            ...(live.users !== null ? [{ name: 'Users right now', value: String(live.users), inline: true }] : []),
            ...(live.address ? [{ name: 'Address', value: live.address, inline: false }] : []),
        ],
        timestamp: new Date().toISOString(),
    };
    try {
        if (s.status.messageId) {
            try {
                await discordCall(token, 'PATCH', `/channels/${s.status.channel}/messages/${s.status.messageId}`, { embeds: [embed] });
                return;
            } catch (error) {
                if (!/404/.test((error as Error).message)) throw error;
            }
        }
        const msg = await discordCall(token, 'POST', `/channels/${s.status.channel}/messages`, { embeds: [embed] }) as { id: string };
        s.status.messageId = msg.id;
        setSetting(`app_discord_${app.uuid}`, JSON.stringify(s));
    } catch (error) {
        console.warn(`Discord status of ${app.name}: ${(error as Error).message}`);
    }
};

//MARK: Things extensions can let the Discord bot send (api.discord.register)
export type DiscordExtra = { key: string, label: string, hint?: string, from: string, forApps?: (app: AppRow) => boolean };
const discordExtrasList = new Map<string, DiscordExtra>();
export const registerDiscordExtra = (x: DiscordExtra) => {
    discordExtrasList.set(`${x.from}:${x.key}`, x);
    return () => discordExtrasList.delete(`${x.from}:${x.key}`);
};
export const discordExtrasAll = () => [...discordExtrasList.values()];
export const discordExtras = (app: AppRow) => {
    const on = discordOf(app).more;
    return [...discordExtrasList.entries()].filter(([, x]) => !x.forApps || x.forApps(app)).map(([id, x]) => ({ id, label: x.label, hint: x.hint ?? '', from: x.from, on: !!on[id] }));
};
/** An extension sends one of its things for an app (only when the app's owner turned it on) */
export const discordSendExtra = async (app: AppRow, id: string, content: string) => {
    if (!discordOf(app).more[id]) return false;
    const d = discordOf(app);
    const channel = d.alerts.channel || d.status.channel;
    const token = tokenOf(app);
    if (!channel || !token) return false;
    await discordCall(token, 'POST', `/channels/${channel}/messages`, { content: content.slice(0, 1990), allowed_mentions: { parse: [] } });
    return true;
};

//MARK: Watching apps (once a minute): unexpected stops, Discord status and logs
const lastState = new Map<number, string>();
const lastLogLine = new Map<number, string>();
export const appWatchTick = async () => {
    const { agentAppsOf } = await import('./apps');
    const agentPath = (app: AppRow, rest = '') => `/api/apps/${encodeURIComponent(app.agent_id)}${rest}`;
    const { agentRequest } = await import('./agent');
    const apps = all<AppRow>('SELECT * FROM apps');
    const nodeIds = [...new Set(apps.map((a) => a.node_id))];
    for (const nodeId of nodeIds) {
        const node = one<any>('SELECT * FROM nodes WHERE id = ?', nodeId);
        if (!node) continue;
        const live = await agentAppsOf(node);
        if (!live) continue;
        for (const app of apps.filter((a) => a.node_id === nodeId)) {
            const l = live.get(app.agent_id);
            const state = String(l?.state ?? 'unknown');
            const before = lastState.get(app.id);
            lastState.set(app.id, state);
            if (before && before !== state) {
                //a person or gmAdmin stopped it in the last few minutes: that's in History already
                const asked = one('SELECT 1 FROM app_history WHERE app_id = ? AND kind = \'power\' AND at > ?', app.id, Date.now() - 5 * 60_000);
                if (before === 'running' && ['exited', 'stopped', 'dead', 'restarting'].includes(state) && !asked) {
                    addAppHistory(app, 'gmAdmin', 'problem', 'Stopped unexpectedly');
                    await discordSend(app, 'alerts', `⚠️ **${app.name}** stopped unexpectedly.`);
                } else if (state === 'running' && before !== 'starting' && !asked) {
                    const crashed = one('SELECT 1 FROM app_history WHERE app_id = ? AND kind = \'problem\' AND at > ?', app.id, Date.now() - 60 * 60_000);
                    if (crashed) {
                        addAppHistory(app, 'gmAdmin', 'power', 'Running again');
                        await discordSend(app, 'alerts', `✅ **${app.name}** is running again.`);
                    }
                }
            }
            const d = discordOf(app);
            if (d.status.on) await discordStatus(app, { state, address: (l?.address as string) || null, users: null });
            if (d.logs.on && d.logs.channel) {
                try {
                    const out = await agentRequest<{ log: string }>(node, 'GET', agentPath(app, '/logs'), undefined, 20_000);
                    const lines = String(out?.log ?? '').split('\n').filter(Boolean);
                    const last = lastLogLine.get(app.id);
                    const at = last ? lines.lastIndexOf(last) : lines.length;
                    const fresh = last === undefined ? [] : lines.slice(at + 1);
                    if (lines.length) lastLogLine.set(app.id, lines[lines.length - 1]);
                    let chunk = '';
                    for (const line of fresh.slice(-60)) {
                        if (chunk.length + line.length > 1800) { await discordSend(app, 'logs', '```\n' + chunk + '```'); chunk = ''; }
                        chunk += line.slice(0, 1700) + '\n';
                    }
                    if (chunk) await discordSend(app, 'logs', '```\n' + chunk + '```');
                } catch { }
            }
        }
    }
};
