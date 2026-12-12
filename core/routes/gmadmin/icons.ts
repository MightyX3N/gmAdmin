/**
 * Icons (icons.ts): GET /gmadmin/icon/:kind/:id shows one; PUT sets or removes one. A game's: the host (Library);
 * a server's: its owner or the host; an app's: whoever may change its settings.
 */
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { getIcon, setIcon, type IconKind } from '@modules/Hosting/icons';
import { UserError } from '@modules/Hosting/servers';
import { one } from '@modules/Hosting/db';
import { hostingUserFor } from '@modules/Hosting/accounts';
import { appPermsFor, getApp } from '@modules/Hosting/apps';

const kindOf = (k: unknown): IconKind => {
    if (k === 'game' || k === 'server' || k === 'app') return k;
    throw new UserError('No such kind.');
};
export const iconGet = async (ctx: AuthedCtx) => {
    try {
        const icon = getIcon(kindOf((ctx as any).params.kind), (ctx as any).params.id);
        if (!icon) { ctx.status = 404; return; }
        ctx.set('Cache-Control', 'private, max-age=604800');
        ctx.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
        ctx.type = icon.type;
        ctx.body = icon.bytes;
    } catch {
        ctx.status = 404;
    }
};
export const iconSet = async (ctx: AuthedCtx) => {
    try {
        const kind = kindOf((ctx as any).params.kind);
        const id = (ctx as any).params.id as string;
        if (kind === 'game') {
            if (!ctx.admin.hostCan('host.library')) throw new UserError('Only the host changes a game\'s icon.');
        } else if (kind === 'server') {
            const s = one<{ owner_id: number }>('SELECT owner_id FROM servers WHERE id = ? OR gm_server_id = ?', Number(id) || -1, id);
            if (!s) throw new UserError('No such server.');
            if (!ctx.admin.isFullAdmin && s.owner_id !== hostingUserFor(ctx.admin.name, false).id) throw new UserError('Only the server\'s owner changes its icon.');
        } else {
            const app = getApp(id);
            if (!app) throw new UserError('No such app.');
            const perms = await appPermsFor(app, { name: ctx.admin.name, isFullAdmin: ctx.admin.isFullAdmin });
            if (!perms.includes('app.settings')) throw new UserError('You can\'t change this app\'s settings.');
        }
        const v = setIcon(kind, id, (ctx.request.body as any)?.data ?? null);
        return ctx.send({ success: true, version: v });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};
