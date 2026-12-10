const modulename = 'WebServer:Content';
import path from 'node:path';
import os from 'node:os';
import fsp from 'node:fs/promises';
import StreamZip from 'node-stream-zip';
import consoleFactory from '@lib/console';
import { serverContext } from '@lib/serverContext';
import { txEnv } from '@core/globalData';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { hostedOf } from '@modules/Hosting/hostedServers';
import { getGame } from '@modules/Hosting/games';
import { sfs } from '@modules/Hosting/serverFs';
import { one } from '@modules/Hosting/db';
const console = consoleFactory(modulename);

/**
 * Mods and plugins for games whose servers take them from Modrinth (Minecraft: Paper, Purpur, Fabric, Forge...).
 * What a server gets depends on its game: a Paper server has Plugins, a Fabric server Mods, a hybrid both.
 * Files are put in the server's folder (on its node through Wings when it is on another machine).
 */
const PERM = 'commands.resources';
const MODRINTH = 'https://api.modrinth.com/v2';
const MAX_FILE = 200 * 1024 * 1024;

type Kind = {
    id: 'plugins' | 'mods';
    label: string;
    folder: string;
    projectType: 'plugin' | 'mod';
    loaders: string[];
};

const plugins = (loaders: string[]): Kind => ({ id: 'plugins', label: 'Plugins', folder: 'plugins', projectType: 'plugin', loaders });
const mods = (loaders: string[]): Kind => ({ id: 'mods', label: 'Mods', folder: 'mods', projectType: 'mod', loaders });

/** Which content a Minecraft server software takes, by its egg's name */
const KINDS_BY_EGG: [RegExp, Kind[]][] = [
    [/^purpur/i, [plugins(['purpur', 'paper', 'spigot', 'bukkit'])]],
    [/^paper/i, [plugins(['paper', 'spigot', 'bukkit'])]],
    [/^folia/i, [plugins(['folia'])]],
    [/^spigot/i, [plugins(['spigot', 'bukkit'])]],
    [/^velocity/i, [plugins(['velocity'])]],
    [/^(bungeecord|waterfall|travertine)/i, [plugins(['bungeecord', 'waterfall'])]],
    [/^fabric/i, [mods(['fabric'])]],
    [/^quilt/i, [mods(['quilt', 'fabric'])]],
    [/^neoforge/i, [mods(['neoforge'])]],
    [/^forge/i, [mods(['forge'])]],
    //Forge with Bukkit plugins
    [/^(mohistmc|magma|ketting)/i, [mods(['forge']), plugins(['spigot', 'bukkit'])]],
];

/** What content a game takes: Modrinth plugins/mods (by its server software), or nothing */
export const kindsForGame = (game: { name: string }) => KINDS_BY_EGG.find(([re]) => re.test(game.name.trim()))?.[1] ?? [];

export const kindsForServer = () => {
    const srv = serverContext.current();
    if (!srv || srv.runner !== 'wings') return [];
    const hosted = hostedOf(srv.id);
    const game = hosted ? getGame(hosted.game_id) : undefined;
    if (!game) return [];
    return KINDS_BY_EGG.find(([re]) => re.test(game.name.trim()))?.[1] ?? [];
};

/** The Minecraft version the server runs: what it printed when it started, else the version it was set to */
const detectMcVersion = async () => {
    const srv = serverContext.current();
    try {
        const log = await sfs.readHead(path.join(txEnv.profileSubPath('logs'), 'fxserver.log'), 4 * 1024 * 1024);
        const all = [...log.toString('utf8').matchAll(/Starting minecraft server version (\d+\.\d+(?:\.\d+)?)/g)];
        if (all.length) return all[all.length - 1][1];
    } catch { }
    const hosted = srv ? hostedOf(srv.id) : undefined;
    if (hosted) {
        const env = JSON.parse(hosted.environment || '{}') as Record<string, unknown>;
        for (const key of ['MINECRAFT_VERSION', 'MC_VERSION', 'VERSION']) {
            const v = String(env[key] ?? '');
            if (/^\d+\.\d+(\.\d+)?$/.test(v)) return v;
        }
    }
    return null;
};

const modrinth = async (p: string) => {
    const resp = await fetch(MODRINTH + p, {
        headers: { 'User-Agent': `MightyX3N/gmAdmin/${txEnv.txaVersion} (github.com/MightyX3N/gmAdmin)`, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) throw new Error(`Modrinth answered HTTP ${resp.status}.`);
    return resp.json();
};

//What gmAdmin installed (to show names and find updates), kept with the server's own data
type InstalledMeta = Record<string, { projectId: string, versionId: string, title: string, version: string }>;
const metaPath = () => txEnv.profileSubPath('data', 'content.json');
const readMeta = async (): Promise<InstalledMeta> => {
    try { return JSON.parse(await sfs.readText(metaPath())); } catch { return {}; }
};
const writeMeta = (m: InstalledMeta) => sfs.writeFile(metaPath(), JSON.stringify(m, null, 2));

const listInstalled = async (kind: Kind) => {
    const dir = path.join(txConfig.server.dataPath!, kind.folder);
    if (!await sfs.exists(dir)) return [];
    const meta = await readMeta();
    const out = [];
    for (const e of await sfs.readdir(dir)) {
        if (!e.isFile() || !/\.jar$/i.test(e.name)) continue;
        const m = meta[`${kind.folder}/${e.name}`];
        out.push({ file: e.name, title: m?.title ?? null, version: m?.version ?? null, projectId: m?.projectId ?? null, required: !!(m as any)?.requiredId });
    }
    return out.sort((a, b) => (a.title ?? a.file).localeCompare(b.title ?? b.file));
};

/**
 * Plugins/mods the host made mandatory for a game (Library > the game): every server of it gets them when it starts,
 * if its version is one they are listed for, and its owner can't remove them
 */
export type Mandatory = {
    id: string, title: string, from: 'modrinth' | 'link' | 'workshop', ref: string, kind: 'plugins' | 'mods' | 'addons', versions: string,
    /** Garry's Mod: players download it from the Workshop when they join */
    clientDownload?: boolean,
    /** Steam's type for a Workshop item, in words */
    type?: string,
};

/** "1.20.4 – 1.21.4", "1.21.x", "1.20.1, 1.20.4" or empty (any version) */
export const versionFits = (spec: string, version: string | null) => {
    const s = spec.trim();
    if (!s) return true;
    if (!version) return false;
    const num = (v: string) => v.split('.').map((n) => Number(n) || 0);
    const cmp = (a: string, b: string) => {
        const x = num(a), y = num(b);
        for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
        return 0;
    };
    return s.split(',').map((p) => p.trim()).filter(Boolean).some((part) => {
        const range = part.split(/\s*[–-]\s*/);
        if (range.length === 2 && range[0] && range[1]) return cmp(version, range[0]) >= 0 && cmp(version, range[1]) <= 0;
        if (part.endsWith('.x')) return version === part.slice(0, -2) || version.startsWith(part.slice(0, -1));
        return cmp(version, part) === 0;
    });
};

export const mandatoryForServer = () => {
    const srv = serverContext.current();
    const hosted = srv ? hostedOf(srv.id) : undefined;
    if (!hosted) return [];
    const row = one<{ mandatory: string | null }>('SELECT mandatory FROM games WHERE id = ?', hosted.game_id);
    try { return (JSON.parse(row?.mandatory || '[]') as Mandatory[]).filter((m) => m && m.ref); } catch { return []; }
};

/**
 * Puts the mandatory plugins/mods that fit this server's version in its folder (before it starts).
 * Modrinth ones are the newest release for the version and server software; links are downloaded once.
 */
export const applyMandatory = async () => {
    const list = mandatoryForServer().filter((m) => m.from !== 'workshop' && m.kind !== 'addons');
    if (!list.length || !txConfig.server.dataPath) return;
    const kinds = kindsForServer();
    const version = await detectMcVersion();
    const meta = await readMeta();
    let changed = false;
    for (const m of list) {
        const kind = kinds.find((k) => k.id === m.kind) ?? kinds[0];
        if (!kind || !versionFits(m.versions, version)) continue;
        try {
            let filename: string, buf: Buffer, label: string, versionId = '', versionNumber = '';
            if (m.from === 'modrinth') {
                const q = new URLSearchParams({ loaders: JSON.stringify(kind.loaders) });
                if (version) q.set('game_versions', JSON.stringify([version]));
                const versions = await modrinth(`/project/${m.ref}/version?${q}`) as any[];
                const v = versions.find((x) => x.version_type === 'release') ?? versions[0];
                if (!v) continue;
                const file = (v.files as any[]).find((f) => f.primary) ?? v.files[0];
                if (!file || /[\/\\]/.test(file.filename)) continue;
                filename = file.filename;
                //already the right file
                if (meta[`${kind.folder}/${filename}`]?.versionId === v.id) continue;
                const resp = await fetch(file.url, { headers: { 'User-Agent': `MightyX3N/gmAdmin/${txEnv.txaVersion}` }, signal: AbortSignal.timeout(120_000) });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                buf = Buffer.from(await resp.arrayBuffer());
                label = m.title; versionId = v.id; versionNumber = v.version_number;
            } else {
                const url = new URL(m.ref);
                filename = decodeURIComponent(url.pathname.split('/').pop() || '');
                if (!/^[^\/\\]+\.jar$/i.test(filename)) continue;
                if (meta[`${kind.folder}/${filename}`]) continue;
                const resp = await fetch(url, { headers: { 'User-Agent': `MightyX3N/gmAdmin/${txEnv.txaVersion}` }, signal: AbortSignal.timeout(120_000) });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                buf = Buffer.from(await resp.arrayBuffer());
                label = m.title; versionNumber = 'link';
            }
            if (buf.length > MAX_FILE) continue;
            //an older file of the same one goes
            for (const [key, e] of Object.entries(meta)) {
                if ((e as any).requiredId === m.id && key !== `${kind.folder}/${filename}`) {
                    await sfs.rm(path.join(txConfig.server.dataPath!, key)).catch(() => { });
                    delete meta[key];
                }
            }
            await sfs.writeFile(path.join(txConfig.server.dataPath!, kind.folder, filename), buf);
            meta[`${kind.folder}/${filename}`] = { projectId: m.from === 'modrinth' ? m.ref : '', versionId, title: label, version: versionNumber, requiredId: m.id } as any;
            changed = true;
            txCore.logger.fxserver.logInformational(`[gmAdmin] Required by the host: ${label} ${versionNumber}`);
        } catch (error) {
            txCore.logger.fxserver.logInformational(`[gmAdmin] Could not get ${m.title}, required by the host: ${(error as Error).message}`);
        }
    }
    if (changed) await writeMeta(meta);
};

const kindOf = (ctx: AuthedCtx, id: unknown) => {
    const kind = kindsForServer().find((k) => k.id === id);
    if (!kind) throw new Error('This server does not take that kind of content.');
    if (!txConfig.server.dataPath) throw new Error('The server is not set up yet.');
    return kind;
};

/**
 * GET /gmadmin/content: what content this server takes (for the menu), its game version, and what is installed
 */
export const contentInfo = async (ctx: AuthedCtx) => {
    const kinds = kindsForServer();
    if (!kinds.length) return ctx.send({ kinds: [] });
    const mcVersion = await detectMcVersion();
    const installed: Record<string, unknown> = {};
    if (ctx.admin.hasPermission(PERM)) {
        for (const k of kinds) installed[k.id] = await listInstalled(k).catch(() => []);
    }
    //what the host requires, and why a server on a version it isn't listed for doesn't get it
    const required = mandatoryForServer().map((m) => ({ title: m.title, versions: m.versions, fits: versionFits(m.versions, mcVersion) }));
    return ctx.send({
        kinds: kinds.map((k) => ({ id: k.id, label: k.label, folder: k.folder, loaders: k.loaders })),
        mcVersion,
        installed,
        required,
        canManage: ctx.admin.hasPermission(PERM),
    });
};

/**
 * GET /gmadmin/content/search?kind=&q=&version=&offset=
 */
export const contentSearch = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(PERM, modulename)) return ctx.send({ error: 'You don\'t have permission to manage addons.' });
    try {
        const kind = kindOf(ctx, ctx.query.kind);
        const version = typeof ctx.query.version === 'string' && /^\d+\.\d+(\.\d+)?$/.test(ctx.query.version) ? ctx.query.version : null;
        const facets: string[][] = [
            [`project_type:${kind.projectType}`],
            kind.loaders.map((l) => `categories:${l}`),
        ];
        if (version) facets.push([`versions:${version}`]);
        //mods that only run on the player's game are of no use on a server
        if (kind.projectType === 'mod') facets.push(['server_side:required', 'server_side:optional']);
        const q = new URLSearchParams({
            query: String(ctx.query.q ?? ''),
            facets: JSON.stringify(facets),
            limit: '20',
            offset: String(Math.max(0, Number(ctx.query.offset) || 0)),
            index: String(ctx.query.q ?? '').trim() ? 'relevance' : 'downloads',
        });
        const data = await modrinth(`/search?${q}`);
        return ctx.send({
            total: data.total_hits,
            hits: (data.hits ?? []).map((h: any) => ({
                id: h.project_id,
                slug: h.slug,
                title: h.title,
                description: h.description,
                author: h.author,
                downloads: h.downloads,
                icon: h.icon_url || null,
            })),
        });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};

/**
 * POST /gmadmin/content/install {kind, projectId, version}: the newest file of that project for this server
 */
export const contentInstall = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(PERM, modulename)) return ctx.send({ error: 'You don\'t have permission to manage addons.' });
    const b = (ctx.request.body ?? {}) as any;
    try {
        const kind = kindOf(ctx, b.kind);
        const projectId = String(b.projectId ?? '');
        if (!/^[A-Za-z0-9]{8}$/.test(projectId)) throw new Error('Invalid project.');
        const version = typeof b.version === 'string' && /^\d+\.\d+(\.\d+)?$/.test(b.version) ? b.version : null;
        const q = new URLSearchParams({ loaders: JSON.stringify(kind.loaders) });
        if (version) q.set('game_versions', JSON.stringify([version]));
        const versions = await modrinth(`/project/${projectId}/version?${q}`);
        const v = (versions as any[]).find((x) => x.version_type === 'release') ?? (versions as any[])[0];
        if (!v) throw new Error(version ? `No version of it for Minecraft ${version} on this server software.` : 'No version of it for this server software.');
        const file = (v.files as any[]).find((f) => f.primary) ?? v.files[0];
        if (!file || !/\.jar$/i.test(file.filename) || /[\/\\]/.test(file.filename)) throw new Error('That project has no file gmAdmin can install.');
        if (file.size > MAX_FILE) throw new Error('That file is too big.');
        const url = new URL(file.url);
        if (url.hostname !== 'cdn.modrinth.com') throw new Error('Unexpected download address.');
        const resp = await fetch(url, { headers: { 'User-Agent': `MightyX3N/gmAdmin/${txEnv.txaVersion}` }, signal: AbortSignal.timeout(120_000) });
        if (!resp.ok) throw new Error(`The download failed (HTTP ${resp.status}).`);
        const buf = Buffer.from(await resp.arrayBuffer());
        const project = await modrinth(`/project/${projectId}`).catch(() => null);
        //an older file of the same project goes
        const meta = await readMeta();
        for (const [key, m] of Object.entries(meta)) {
            if (m.projectId === projectId && key.startsWith(`${kind.folder}/`) && key !== `${kind.folder}/${file.filename}`) {
                await sfs.rm(path.join(txConfig.server.dataPath!, key)).catch(() => { });
                delete meta[key];
            }
        }
        await sfs.writeFile(path.join(txConfig.server.dataPath!, kind.folder, file.filename), buf);
        meta[`${kind.folder}/${file.filename}`] = { projectId, versionId: v.id, title: project?.title ?? file.filename, version: v.version_number };
        await writeMeta(meta);
        ctx.admin.logAction(`Installed ${project?.title ?? projectId} ${v.version_number} into ${kind.folder}/`);
        return ctx.send({ success: true, file: file.filename, restartNeeded: !txCore.fxRunner.isIdle });
    } catch (error) {
        console.verbose.warn(`Content install failed: ${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
};

/**
 * POST /gmadmin/content/remove {kind, file}
 */
export const contentRemove = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission(PERM, modulename)) return ctx.send({ error: 'You don\'t have permission to manage addons.' });
    const b = (ctx.request.body ?? {}) as any;
    try {
        const kind = kindOf(ctx, b.kind);
        const file = String(b.file ?? '');
        if (!/^[^\/\\]+\.jar$/i.test(file) || file.startsWith('.')) throw new Error('Invalid file.');
        if ((await readMeta())[`${kind.folder}/${file}`] && ((await readMeta())[`${kind.folder}/${file}`] as any).requiredId) {
            throw new Error('The host requires this one on every server of this game: it can\'t be removed.');
        }
        await sfs.rm(path.join(txConfig.server.dataPath!, kind.folder, file));
        const meta = await readMeta();
        const title = meta[`${kind.folder}/${file}`]?.title ?? file;
        delete meta[`${kind.folder}/${file}`];
        await writeMeta(meta);
        ctx.admin.logAction(`Removed ${title} from ${kind.folder}/`);
        return ctx.send({ success: true, restartNeeded: !txCore.fxRunner.isIdle });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};

/**
 * Garry's Mod: the addons the host made mandatory, before the server starts. Workshop items go on its Workshop list
 * (it downloads them); a link is an addon .zip, unpacked into garrysmod/addons once.
 */
export const applyMandatoryGmod = async () => {
    const list = mandatoryForServer();
    if (!txConfig.server.dataPath) return;
    if (txCore.workshop) {
        await txCore.workshop.applyMandatory(list.filter((m) => m.from === 'workshop').map((m) => ({ id: m.id, ref: m.ref, clientDownload: !!m.clientDownload })));
    }
    for (const m of list.filter((x) => x.from === 'link' && x.kind === 'addons')) {
        const folder = `gmadmin_required_${m.id.replace(/[^\w-]/g, '')}`;
        const dest = path.join(txConfig.server.dataPath, 'garrysmod', 'addons', folder);
        if (await sfs.exists(dest)) continue;
        try {
            const resp = await fetch(m.ref, { headers: { 'User-Agent': `MightyX3N/gmAdmin/${txEnv.txaVersion}` }, signal: AbortSignal.timeout(120_000) });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length > MAX_FILE) throw new Error('it is too big');
            const tmp = path.join(os.tmpdir(), `gmadmin-addon-${process.pid}-${Date.now()}.zip`);
            await fsp.writeFile(tmp, buf);
            const zip = new StreamZip.async({ file: tmp });
            try {
                const entries = Object.values(await zip.entries()).filter((e) => !e.isDirectory && !e.name.startsWith('__MACOSX'));
                //the addon's own folder inside the zip (lua/, materials/…), or its root
                const top = new Set(entries.map((e) => e.name.split('/')[0]));
                const [first] = [...top];
                const single = top.size === 1 && entries.every((e) => e.name.includes('/')) && !['lua', 'materials', 'models', 'sound', 'maps', 'resource', 'gamemodes'].includes(first) ? `${first}/` : '';
                for (const e of entries) {
                    const rel = e.name.slice(single.length);
                    if (!rel || rel.split('/').includes('..') || path.isAbsolute(rel)) continue;
                    await sfs.writeFile(path.join(dest, rel), await zip.entryData(e.name));
                }
            } finally {
                await zip.close().catch(() => { });
                await fsp.rm(tmp, { force: true });
            }
            txCore.logger.fxserver.logInformational(`[gmAdmin] Required by the host: ${m.title}`);
        } catch (error) {
            txCore.logger.fxserver.logInformational(`[gmAdmin] Could not get ${m.title}, required by the host: ${(error as Error).message}`);
        }
    }
};
