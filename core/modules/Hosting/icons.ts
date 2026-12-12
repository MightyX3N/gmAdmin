/**
 * Icons on Home and in the lists: a game's comes from its Library entry (the host uploads its logo), a server's or
 * app's own (its owner uploads one) takes its place, an app from the store has the store's. Without any, the panel
 * shows the first letters of the game on a coloured tile. Kept in the database as a small image (PNG, JPEG, WebP or
 * SVG, at most 256 KB).
 */
import { one, run } from './db';
import { UserError } from './servers';

export type IconKind = 'game' | 'server' | 'app';
const TABLE: Record<IconKind, string> = { game: 'games', server: 'servers', app: 'apps' };
const MAX = 256 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/gif'];

const rowOf = (kind: IconKind, id: number | string) => kind === 'app'
    ? one<{ id: number, icon: string | null }>('SELECT id, icon FROM apps WHERE id = ? OR uuid = ?', Number(id) || -1, String(id))
    : kind === 'server'
        ? one<{ id: number, icon: string | null }>('SELECT id, icon FROM servers WHERE id = ? OR gm_server_id = ? OR uuid = ?', Number(id) || -1, String(id), String(id))
        : one<{ id: number, icon: string | null }>('SELECT id, icon FROM games WHERE id = ?', Number(id));

/** Sets (or removes, with null) an icon from a data: URL */
export const setIcon = (kind: IconKind, id: number | string, dataUrl: string | null) => {
    const row = rowOf(kind, id);
    if (!row) throw new UserError('Not found.');
    if (dataUrl === null || dataUrl === '') {
        run(`UPDATE ${TABLE[kind]} SET icon = NULL WHERE id = ?`, row.id);
        return null;
    }
    const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m || !TYPES.includes(m[1])) throw new UserError('Pick a PNG, JPEG, WebP, GIF or SVG picture.');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > MAX) throw new UserError('The picture is too big (at most 256 KB).');
    //an SVG with scripts or outside links isn't kept
    if (m[1] === 'image/svg+xml' && /<script|on\w+\s*=|href\s*=\s*["']?(?!#)/i.test(bytes.toString('utf8'))) throw new UserError('That SVG has scripts or links in it.');
    run(`UPDATE ${TABLE[kind]} SET icon = ? WHERE id = ?`, JSON.stringify({ type: m[1], data: m[2], at: Date.now() }), row.id);
    return iconVersion(kind, row.id);
};
const parse = (raw: string | null | undefined) => {
    try { return raw ? JSON.parse(raw) as { type: string, data: string, at: number } : null; } catch { return null; }
};
export const getIcon = (kind: IconKind, id: number | string) => {
    const p = parse(rowOf(kind, id)?.icon);
    return p ? { type: p.type, bytes: Buffer.from(p.data, 'base64') } : null;
};
const iconVersion = (kind: IconKind, id: number) => parse(rowOf(kind, id)?.icon)?.at ?? null;

/** The address of the icon a server or app shows (its own, else its game's, else its store app's), or null */
export const iconUrlOf = (kind: 'server' | 'app', row: { id: number, uuid?: string, icon?: string | null, game_id?: number, store_id?: string }) => {
    const own = parse(row.icon);
    if (own) return `/gmadmin/icon/${kind}/${kind === 'app' ? row.uuid : row.id}?v=${own.at}`;
    if (kind === 'server' && row.game_id) {
        const g = parse(one<{ icon: string | null }>('SELECT icon FROM games WHERE id = ?', row.game_id)?.icon);
        if (g) return `/gmadmin/icon/game/${row.game_id}?v=${g.at}`;
    }
    if (kind === 'app' && row.store_id && !row.store_id.startsWith('gmadmin-')) return `/gmadmin/store/${encodeURIComponent(row.store_id)}/icon`;
    return null;
};
