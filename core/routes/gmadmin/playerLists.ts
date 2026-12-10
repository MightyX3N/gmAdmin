const modulename = 'WebServer:PlayerLists';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { addEntry, capabilities, KINDS, readList, removeEntry, serverSources, setServerSource, toggleList, type Kind, type Source } from '@modules/Hosting/playerSources';

//in-game admins: the server's owner (and who may change its settings)
const PERM: Record<Kind, string | null> = { players: null, allowlist: 'players.whitelist', bans: 'players.ban', admins: 'settings.write' };

/** Checks a source the server's owner picked: the same shapes the host uses */
const parseSource = (raw: any): Source | null => {
    if (raw === null) return null;
    const t = raw?.type;
    const str = (v: any, max = 300) => typeof v === 'string' && v.trim().length && v.length <= max ? v.trim() : undefined;
    if (t === 'file') {
        const p = str(raw.path);
        if (!p) throw new Error('Type the file\'s path, inside the server\'s folder.');
        if (!['lines', 'json', 'objects'].includes(raw.format)) throw new Error('Pick the file\'s format.');
        return {
            type: 'file', path: p, format: raw.format,
            idField: str(raw.idField, 60), nameField: str(raw.nameField, 60), reasonField: str(raw.reasonField, 60),
            levelField: str(raw.levelField, 60),
            reloadCommand: str(raw.reloadCommand, 120),
        };
    }
    if (t === 'http') {
        const url = str(raw.url, 500);
        if (!url || !/^https?:\/\//.test(url)) throw new Error('Type the address, starting with http:// or https://.');
        return { type: 'http', url };
    }
    if (t === 'command') {
        const command = str(raw.command, 120), pattern = str(raw.pattern, 300);
        if (!command || !pattern) throw new Error('Type the command and the pattern.');
        try { new RegExp(pattern); } catch { throw new Error('The pattern isn\'t a valid regular expression.'); }
        return { type: 'command', command, pattern, separator: str(raw.separator, 5) };
    }
    if (t === 'query') {
        const protocol = str(raw.protocol, 40);
        if (!protocol) throw new Error('Pick the query protocol.');
        return { type: 'query', protocol };
    }
    throw new Error('Unknown source.');
};

/** GET /gmadmin/player-sources: where this server's players, allowlist and bans come from */
export const sourcesGet = async (ctx: AuthedCtx) => {
    const s = serverSources();
    return ctx.send({
        builtin: s.builtin,
        canChange: s.canChange,
        own: s.own,
        sources: Object.fromEntries(KINDS.map((k) => [k, { source: s.sources[k] ?? null, can: capabilities(s.sources[k] ?? null), own: s.own[k] !== undefined }])),
    });
};

/** POST /gmadmin/player-sources { kind, source } (source undefined: back to the game's) */
export const sourcesSet = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('settings.write', modulename)) return ctx.send({ error: 'You don\'t have permission to change this server\'s settings.' });
    const body = ctx.request.body as any;
    if (!KINDS.includes(body?.kind)) return ctx.send({ error: 'Invalid request.' });
    if (!serverSources().canChange) return ctx.send({ error: 'The host set where this game\'s players come from.' });
    try {
        setServerSource(body.kind, body.source === undefined ? undefined : parseSource(body.source));
        ctx.admin.logAction(`Changed where ${body.kind} come from.`);
        return ctx.send({ success: true });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};

/** GET /gmadmin/list/:kind */
export const listGet = async (ctx: AuthedCtx) => {
    const kind = ctx.params.kind as Kind;
    if (!KINDS.includes(kind)) return ctx.send({ error: 'Unknown list.' });
    try {
        const out = await readList(kind);
        return ctx.send({ ...out, can: capabilities(out.source, kind), running: !!txCore.fxRunner.child?.isAlive });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};

/** POST /gmadmin/list/:kind/:action (add, remove, toggle) */
export const listAction = async (ctx: AuthedCtx) => {
    const kind = ctx.params.kind as Kind;
    const action = ctx.params.action;
    if (kind !== 'allowlist' && kind !== 'bans' && kind !== 'admins') return ctx.send({ error: 'This list can\'t be changed.' });
    if (!ctx.admin.testPermission(PERM[kind]!, modulename)) return ctx.send({ error: 'You don\'t have permission to do that.' });
    const body = ctx.request.body as any;
    //games gmAdmin runs itself (Garry's Mod): their own database, with Steam IDs
    if (serverSources().sources[kind]?.type === 'builtin') {
        const b = await import('@modules/Hosting/builtinLists');
        try {
            if (kind === 'admins') {
                if (action === 'add') {
                    const who = await b.addAdmin(ctx.admin.name, String(body?.name ?? ''), String(body?.level ?? 'admin'));
                    ctx.admin.logAction(`Made ${who} an admin in the game.`);
                } else if (action === 'remove') {
                    b.removeAdmin(String(body?.id ?? ''));
                    ctx.admin.logAction(`Took ${String(body?.name ?? body?.id ?? '')} off the admins in the game.`);
                } else return ctx.send({ error: 'Unknown action.' });
                return ctx.send({ success: true, answer: null });
            }
            if (action === 'add' && kind === 'bans') {
                const who = await b.addBan(ctx.admin.name, { name: String(body?.name ?? ''), reason: typeof body?.reason === 'string' ? body.reason.slice(0, 200) : undefined, duration: typeof body?.duration === 'string' ? body.duration : undefined });
                ctx.admin.logAction(`Banned: ${who}`);
            } else if (action === 'add') {
                const who = await b.addAllowlist(ctx.admin.name, String(body?.name ?? ''));
                ctx.admin.logAction(`Added to the allowlist: ${who}`);
            } else if (action === 'remove' && kind === 'bans') {
                b.removeBan(ctx.admin.name, String(body?.id ?? ''));
                ctx.admin.logAction(`Unbanned: ${String(body?.name ?? body?.id ?? '')}`);
            } else if (action === 'remove') {
                b.removeAllowlist(ctx.admin.name, String(body?.id ?? ''));
                ctx.admin.logAction(`Removed from the allowlist: ${String(body?.name ?? body?.id ?? '')}`);
            } else if (action === 'toggle' && kind === 'allowlist') {
                b.setAllowlistOn(ctx.admin.name, !!body?.on);
                ctx.admin.logAction(`Turned the allowlist ${body?.on ? 'on' : 'off'}.`);
            } else {
                return ctx.send({ error: 'Unknown action.' });
            }
            return ctx.send({ success: true, answer: null });
        } catch (error) {
            return ctx.send({ error: (error as Error).message });
        }
    }
    try {
        let answer: string | void = undefined;
        if (action === 'add') {
            answer = await addEntry(kind, { name: String(body?.name ?? ''), reason: typeof body?.reason === 'string' ? body.reason.slice(0, 200) : undefined, level: typeof body?.level === 'string' ? body.level.slice(0, 20) : undefined });
            ctx.admin.logAction(`${kind === 'bans' ? 'Banned' : kind === 'admins' ? 'Made an admin in the game' : 'Added to the allowlist'}: ${String(body?.name ?? '')}`);
        } else if (action === 'remove') {
            answer = await removeEntry(kind, { id: String(body?.id ?? ''), name: String(body?.name ?? '') });
            ctx.admin.logAction(`${kind === 'bans' ? 'Unbanned' : kind === 'admins' ? 'Took off the admins in the game' : 'Removed from the allowlist'}: ${String(body?.name ?? body?.id ?? '')}`);
        } else if (action === 'toggle' && kind === 'allowlist') {
            await toggleList(!!body?.on);
            ctx.admin.logAction(`Turned the allowlist ${body?.on ? 'on' : 'off'}.`);
        } else {
            return ctx.send({ error: 'Unknown action.' });
        }
        //a command was sent while the game runs: what it answered (eg. "That player does not exist")
        return ctx.send({ success: true, answer: answer || null });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};
