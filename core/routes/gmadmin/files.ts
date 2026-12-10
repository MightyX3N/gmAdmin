const modulename = 'WebServer:Files';
import { Readable } from 'node:stream';
import { getShared, serverFolders, type GivenFolder } from '@modules/Hosting/sharedFolders';
import { currentHostedServer } from '@modules/Hosting/runner';
import { getNode } from '@modules/Hosting/servers';
import { agentOf, agentRequest } from '@modules/Hosting/agent';
import type { NodeRow, ServerRow } from '@modules/Hosting/wings';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import fse from 'fs-extra';
import yazl from 'yazl';
import StreamZip from 'node-stream-zip';
import * as tar from 'tar';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import consoleFactory from '@lib/console';
import * as remote from '@modules/Hosting/remoteFiles';
import { appNode, appPermsFor, getApp } from '@modules/Hosting/apps';
import { txEnv } from '@core/globalData';
const console = consoleFactory(modulename);

/**
 * File manager for the server folder.
 * Every path from the browser is relative to the server folder, and is checked to stay inside it
 * (also through symlinks), so the file manager can't reach the rest of the machine.
 */
export const FILES_VIEW_PERM = 'server.files.view';
export const FILES_WRITE_PERM = 'server.files.write';
const MAX_EDIT_SIZE = 8 * 1024 * 1024; //files bigger than this open as download only
const MAX_CHUNK_SIZE = 64 * 1024 * 1024;
const UPLOAD_SUFFIX = '.gmupload';

class FilesError extends Error { }

const getRoot = async () => {
    if (!txConfig.server.dataPath) throw new FilesError('The server is not set up yet.');
    const root = path.resolve(txConfig.server.dataPath);
    try {
        return await fsp.realpath(root);
    } catch {
        throw new FilesError('The server folder does not exist.');
    }
};

/**
 * Turns a path from the browser into an absolute path inside the server folder.
 * Throws if it would leave the folder, directly or through a symlink.
 */
const resolveSafe = async (root: string, relPath: unknown, opts: { allowRoot?: boolean, linkItself?: boolean } = {}) => {
    if (typeof relPath !== 'string') throw new FilesError('Invalid path.');
    if (relPath.includes('\0')) throw new FilesError('Invalid path.');
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const abs = path.resolve(root, cleaned);
    const isInside = (p: string) => p === root || p.startsWith(root + path.sep);
    if (!isInside(abs)) throw new FilesError('That path is outside this folder.');
    if (abs === root && !opts.allowRoot) throw new FilesError('You can\'t do that to the server folder itself.');

    //Check the deepest part of the path that exists, through symlinks.
    //With linkItself, a symlink at the end is the thing itself (to delete or rename it), not where it points.
    let probe = opts.linkItself ? path.dirname(abs) : abs;
    while (true) {
        try {
            const real = await fsp.realpath(probe);
            if (!isInside(real)) throw new FilesError('That path leads outside this folder.');
            break;
        } catch (error) {
            if (error instanceof FilesError) throw error;
            const parent = path.dirname(probe);
            if (parent === probe) break;
            probe = parent;
        }
    }
    return abs;
};

/** A path from the browser, for a server on another machine (Wings keeps it inside the server folder) */
const remoteRel = (relPath: unknown, opts: { allowRoot?: boolean } = {}) => {
    if (typeof relPath !== 'string' || relPath.includes('\0')) throw new FilesError('Invalid path.');
    const parts: string[] = [];
    for (const part of relPath.replace(/\\/g, '/').split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') throw new FilesError('That path is outside this folder.');
        parts.push(part);
    }
    if (!parts.length && !opts.allowRoot) throw new FilesError('You can\'t do that to the server folder itself.');
    return parts.join('/');
};
const posixJoin = (...parts: string[]) => parts.filter(Boolean).join('/');
const posixDir = (rel: string) => rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
const posixBase = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);

const toRel = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join('/');

const validName = (name: unknown) => {
    if (typeof name !== 'string' || !name.length || name.length > 255) return false;
    if (name === '.' || name === '..') return false;
    return !/[\/\\\0]/.test(name);
};

const sendError = (ctx: AuthedCtx, error: unknown) => {
    if (!(error instanceof FilesError)) {
        const code = (error as NodeJS.ErrnoException)?.code;
        const known: Record<string, string> = {
            ENOENT: 'File or folder not found.',
            EEXIST: 'Something with that name already exists.',
            EACCES: 'No permission to access that on the disk.',
            EPERM: 'No permission to access that on the disk.',
            ENOTEMPTY: 'The folder is not empty.',
            ENOSPC: 'The disk is full.',
            EISDIR: 'That is a folder.',
            ENOTDIR: 'That is not a folder.',
        };
        if (code && known[code]) return ctx.send({ error: known[code] });
        console.verbose.warn(`File manager error: ${(error as Error)?.message}`);
    }
    return ctx.send({ error: (error as Error)?.message ?? String(error) });
};

//an app's files (/gmadmin/app-files/...?app=): its own permission, checked in targetOf
const isApp = (ctx: AuthedCtx) => ctx.path.startsWith('/gmadmin/app-files/');
const canView = (ctx: AuthedCtx) => isApp(ctx) || ctx.admin.hasPermission(FILES_VIEW_PERM) || ctx.admin.hasPermission(FILES_WRITE_PERM);
const canWrite = (ctx: AuthedCtx) => isApp(ctx) || ctx.admin.hasPermission(FILES_WRITE_PERM);

/** Where the files are: an app's (through its agent), a server on another machine (its Wings), or null (on disk here) */
const targetOf = async (ctx: AuthedCtx) => {
    if (!isApp(ctx)) return remote.remoteTargetOf();
    const app = getApp(String(ctx.query.app ?? ''));
    if (!app) throw new FilesError('No such app.');
    const perms = await appPermsFor(app, { name: ctx.admin.name, isFullAdmin: ctx.admin.isFullAdmin });
    if (!perms.includes('app.files')) throw new FilesError('You don\'t have permission for this app\'s files.');
    return { node: appNode(app), uuid: app.uuid, app: { agentId: app.agent_id } } as remote.RemoteTarget;
};
const noViewPerm = (ctx: AuthedCtx) => ctx.send({ error: 'You don\'t have permission to view the server files.' });
const noWritePerm = (ctx: AuthedCtx) => ctx.send({ error: 'You don\'t have permission to change the server files.' });

/**
 * Reads the first bytes of a file to guess if it's text
 */
const looksBinary = async (absPath: string) => {
    const fh = await fsp.open(absPath, 'r');
    try {
        const buf = Buffer.alloc(8000);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        for (let i = 0; i < bytesRead; i++) {
            if (buf[i] === 0) return true;
        }
        return false;
    } finally {
        await fh.close();
    }
};


/** A request to a machine's agent, answered as a stream */
const agentFetch = async (node: NodeRow, p: string) => {
    const a = agentOf(node);
    if (!a) throw new FilesError('The server\'s machine has no agent.');
    const res = await fetch(a.url + p, { headers: { Authorization: `Bearer ${a.token}` }, signal: AbortSignal.timeout(120_000) });
    if (!res.ok || !res.body) {
        let msg = `The agent answered ${res.status}.`;
        try { msg = (await res.json())?.error ?? msg; } catch { }
        throw new FilesError(msg);
    }
    return res;
};
/** The same, read into memory (at most max bytes and one more, to tell it is bigger) */
const agentRaw = async (node: NodeRow, p: string, max: number) => {
    const res = await agentFetch(node, p);
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of Readable.fromWeb(res.body as any)) {
        chunks.push(c as Buffer);
        n += (c as Buffer).length;
        if (n > max) break;
    }
    return Buffer.concat(chunks);
};

//MARK: A server's folders from its recipe (shared folders and temporary ones), shown in its Files page
//They are mounted into its container, so they aren't in its own folder: a shared folder is listed (read-only)
//through its machine's agent, a temporary one only by name.
const relClean = (p: unknown) => String(p ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
type ServerMount = { rel: string, g: GivenFolder, hosted: ServerRow };
const serverMountsOf = (ctx: AuthedCtx): ServerMount[] => {
    if (isApp(ctx)) return [];
    const hosted = currentHostedServer();
    if (!hosted) return [];
    return serverFolders((hosted as any).folders)
        .filter((g) => g.to.startsWith('/home/container/') && (g.shared || g.kind === 'temp'))
        .map((g) => ({ rel: g.to.slice('/home/container/'.length), g, hosted }));
};
const mountAt = (mounts: ServerMount[], rel: string) => mounts.find((m) => rel === m.rel || rel.startsWith(`${m.rel}/`));
const mountInfo = (m: ServerMount) => ({ name: m.g.label, readOnly: m.g.kind === 'temp' ? false : m.g.readOnly, temp: m.g.kind === 'temp' });
const sharedQuery = (m: ServerMount, rel: string, key: 'dir' | 'file') => {
    const f = getShared(m.g.shared!);
    if (!f) throw new FilesError('That shared folder isn\'t there any more.');
    const sub = rel.slice(m.rel.length).replace(/^\/+/, '');
    return `root=${encodeURIComponent(f.root)}&path=${encodeURIComponent(f.path)}&${key}=${encodeURIComponent(sub)}`;
};
const mountNode = (m: ServerMount) => {
    const node = getNode(m.hosted.node_id);
    if (!node) throw new FilesError('The server\'s machine isn\'t there any more.');
    return node;
};
/** A folder inside one of them */
const mountListing = async (ctx: AuthedCtx, m: ServerMount, rel: string) => {
    if (m.g.kind === 'temp') return { path: rel, entries: [], canWrite: false, mount: mountInfo(m) };
    const list = await agentRequest<any[]>(mountNode(m), 'GET', `/api/shared/files?${sharedQuery(m, rel, 'dir')}`, undefined, 30_000);
    return {
        path: rel, canWrite: false, mount: mountInfo(m),
        entries: (list ?? []).map((e) => ({ name: String(e.name), type: e.directory ? 'dir' : 'file', size: e.directory ? undefined : Number(e.size) || 0, mtime: Date.parse(e.modified) || 0 })),
    };
};
/** The server's own listing, with its mounted folders marked (and shown, when the folder isn't made yet) */
const withMounts = (ctx: AuthedCtx, out: { path: string, entries: any[], canWrite: boolean }) => {
    const here = relClean(out.path);
    for (const m of serverMountsOf(ctx)) {
        const parent = m.rel.includes('/') ? m.rel.slice(0, m.rel.lastIndexOf('/')) : '';
        if (parent !== here) continue;
        const name = m.rel.slice(m.rel.lastIndexOf('/') + 1);
        let e = out.entries.find((x) => x.name === name);
        if (!e) out.entries.push(e = { name, type: 'dir' });
        e.type = 'dir';
        e.mount = mountInfo(m);
        delete e.size;
    }
    return out;
};
const refuseInMount = (ctx: AuthedCtx, rels: unknown[]) => {
    const mounts = serverMountsOf(ctx);
    for (const r of rels) {
        const m = mountAt(mounts, relClean(r));
        if (!m) continue;
        throw new FilesError(m.g.kind === 'temp'
            ? `${m.g.label} is a temporary folder: only the server itself uses it.`
            : m.g.readOnly ? `${m.g.label} is shared by the host as read-only: nothing in it can be changed.`
                : `${m.g.label} is a shared folder: it can't be changed from the Files page.`);
    }
};

/**
 * MARK: GET /gmadmin/files/list?path=
 */
export const filesList = async (ctx: AuthedCtx) => {
    if (!canView(ctx)) return noViewPerm(ctx);
    try {
        const inMount = mountAt(serverMountsOf(ctx), relClean(ctx.query.path));
        if (inMount) return ctx.send(await mountListing(ctx, inMount, relClean(ctx.query.path)));
        const rt = await targetOf(ctx);
        if (rt) {
            const dir = remoteRel(ctx.query.path ?? '', { allowRoot: true });
            const list = await remote.remoteList(rt, dir);
            //an app: its shared folders are marked by its agent (read-only ones can't be changed)
            if (rt.app) {
                const top = relClean(dir).split('/')[0];
                const roots = top && relClean(dir) !== '' ? await remote.remoteList(rt, '/') : list;
                const inside = top ? roots.find((e) => e.name === top && e.shared) : undefined;
                return ctx.send({
                    path: dir,
                    entries: list.filter((e) => !e.name.endsWith(UPLOAD_SUFFIX)).map((e) => ({
                        name: e.name, type: e.directory ? 'dir' : 'file', link: e.symlink || undefined,
                        size: e.directory ? undefined : e.size, mtime: e.mtimeMs,
                        mount: relClean(dir) === '' && e.shared ? { name: e.name, readOnly: !!e.readOnly, temp: false } : undefined,
                    })),
                    canWrite: canWrite(ctx) && !inside?.readOnly,
                    mount: inside && relClean(dir) !== '' ? { name: inside.name, readOnly: !!inside.readOnly, temp: false } : undefined,
                });
            }
            return ctx.send(withMounts(ctx, {
                path: dir,
                entries: list.filter((e) => !e.name.endsWith(UPLOAD_SUFFIX)).map((e) => ({
                    name: e.name,
                    type: e.directory ? 'dir' : 'file',
                    link: e.symlink || undefined,
                    size: e.directory ? undefined : e.size,
                    mtime: e.mtimeMs,
                })),
                canWrite: canWrite(ctx),
            }));
        }
        const root = await getRoot();
        const dir = await resolveSafe(root, ctx.query.path ?? '', { allowRoot: true });
        const stat = await fsp.stat(dir);
        if (!stat.isDirectory()) throw new FilesError('That is not a folder.');
        const dirents = await fsp.readdir(dir, { withFileTypes: true });
        const entries = await Promise.all(dirents.map(async (d) => {
            const abs = path.join(dir, d.name);
            let st: fs.Stats | undefined;
            try {
                st = await fsp.stat(abs);
            } catch { }
            const isLink = d.isSymbolicLink();
            return {
                name: d.name,
                type: st?.isDirectory() ? 'dir' : 'file',
                link: isLink || undefined,
                broken: (isLink && !st) || undefined,
                size: st?.isDirectory() ? undefined : st?.size,
                mtime: st?.mtimeMs,
            };
        }));
        return ctx.send(withMounts(ctx, {
            path: toRel(root, dir),
            entries: entries.filter((e) => !e.name.endsWith(UPLOAD_SUFFIX)),
            canWrite: canWrite(ctx),
        }));
    } catch (error) {
        return sendError(ctx, error);
    }
};


/**
 * MARK: GET /gmadmin/files/read?path=
 */
export const filesRead = async (ctx: AuthedCtx) => {
    if (!canView(ctx)) return noViewPerm(ctx);
    try {
        const inMount = mountAt(serverMountsOf(ctx), relClean(ctx.query.path));
        if (inMount) {
            if (inMount.g.kind === 'temp') throw new FilesError('File or folder not found.');
            const buf = Buffer.from(await agentRaw(mountNode(inMount), `/api/shared/download?${sharedQuery(inMount, relClean(ctx.query.path), 'file')}`, MAX_EDIT_SIZE));
            if (buf.length > MAX_EDIT_SIZE) return ctx.send({ tooBig: true, size: buf.length, mtime: 0, readOnly: true });
            if (buf.subarray(0, 8000).includes(0)) return ctx.send({ binary: true, size: buf.length, mtime: 0, readOnly: true });
            return ctx.send({ content: buf.toString('utf8'), size: buf.length, mtime: 0, readOnly: true });
        }
        const rt = await targetOf(ctx);
        if (rt) {
            const rel = remoteRel(ctx.query.path);
            const st = await remote.remoteStat(rt, rel);
            if (!st) throw new FilesError('File or folder not found.');
            if (!st.file) throw new FilesError('That is not a file.');
            if (st.size > MAX_EDIT_SIZE) return ctx.send({ tooBig: true, size: st.size, mtime: st.mtimeMs });
            const buf = await remote.remoteReadBuffer(rt, rel);
            if (buf.subarray(0, 8000).includes(0)) return ctx.send({ binary: true, size: st.size, mtime: st.mtimeMs });
            return ctx.send({ content: buf.toString('utf8'), size: st.size, mtime: st.mtimeMs });
        }
        const root = await getRoot();
        const abs = await resolveSafe(root, ctx.query.path);
        const stat = await fsp.stat(abs);
        if (!stat.isFile()) throw new FilesError('That is not a file.');
        if (stat.size > MAX_EDIT_SIZE) {
            return ctx.send({ tooBig: true, size: stat.size, mtime: stat.mtimeMs });
        }
        if (await looksBinary(abs)) {
            return ctx.send({ binary: true, size: stat.size, mtime: stat.mtimeMs });
        }
        const content = await fsp.readFile(abs, 'utf8');
        return ctx.send({ content, size: stat.size, mtime: stat.mtimeMs });
    } catch (error) {
        return sendError(ctx, error);
    }
};


/**
 * MARK: GET /gmadmin/files/download?path=  (a folder comes as a zip)
 * Uses the session cookie (a plain link), so it is a web route.
 */
export const filesDownload = async (ctx: AuthedCtx) => {
    if (!canView(ctx)) {
        ctx.status = 403;
        return ctx.body = 'You don\'t have permission to view the server files.';
    }
    try {
        //one file of a shared folder: from its machine's agent
        const one_ = Array.isArray(ctx.query.path) ? (ctx.query.path.length === 1 ? ctx.query.path[0] : undefined) : ctx.query.path;
        const inMount = one_ !== undefined ? mountAt(serverMountsOf(ctx), relClean(one_)) : undefined;
        if (inMount) {
            if (inMount.g.kind === 'temp') throw new FilesError('File or folder not found.');
            const res = await agentFetch(mountNode(inMount), `/api/shared/download?${sharedQuery(inMount, relClean(one_), 'file')}`);
            ctx.attachment(path.basename(relClean(one_)));
            const len = Number(res.headers.get('content-length'));
            if (len) ctx.length = len;
            ctx.type = 'application/octet-stream';
            ctx.body = Readable.fromWeb(res.body as any);
            return;
        }
        if (Array.isArray(ctx.query.path) ? ctx.query.path.some((p) => mountAt(serverMountsOf(ctx), relClean(p))) : false) {
            throw new FilesError('Download the shared folder\'s files one at a time.');
        }
        const rt = await targetOf(ctx);
        if (rt) return await remoteDownload(ctx, rt);
        const root = await getRoot();
        const rawPaths = ctx.query.path;
        const relPaths = (Array.isArray(rawPaths) ? rawPaths : [rawPaths]).filter((p) => typeof p === 'string');
        if (!relPaths.length) throw new FilesError('Nothing to download.');
        const absPaths = await Promise.all(relPaths.map((p) => resolveSafe(root, p, { allowRoot: true })));

        //Single file: send it as it is
        if (absPaths.length === 1) {
            const stat = await fsp.stat(absPaths[0]);
            if (stat.isFile()) {
                ctx.attachment(path.basename(absPaths[0]));
                ctx.length = stat.size;
                ctx.type = 'application/octet-stream';
                ctx.body = fs.createReadStream(absPaths[0]);
                return;
            }
        }

        //Folder(s) or several files: zip them on the fly
        const zip = new yazl.ZipFile();
        const addPath = async (abs: string, inZip: string) => {
            const st = await fsp.stat(abs);
            if (st.isDirectory()) {
                zip.addEmptyDirectory(inZip);
                for (const name of await fsp.readdir(abs)) {
                    const child = path.join(abs, name);
                    //skip symlinks that leave the folder
                    try {
                        const real = await fsp.realpath(child);
                        if (real !== root && !real.startsWith(root + path.sep)) continue;
                    } catch {
                        continue;
                    }
                    await addPath(child, `${inZip}/${name}`);
                }
            } else if (st.isFile()) {
                zip.addFile(abs, inZip, { mtime: st.mtime });
            }
        };
        for (const abs of absPaths) {
            const base = abs === root ? 'server' : path.basename(abs);
            await addPath(abs, base);
        }
        zip.end();
        const zipName = absPaths.length === 1
            ? `${absPaths[0] === root ? 'server' : path.basename(absPaths[0])}.zip`
            : 'files.zip';
        ctx.attachment(zipName);
        ctx.type = 'application/zip';
        ctx.body = zip.outputStream;
    } catch (error) {
        ctx.status = error instanceof FilesError ? 400 : 500;
        ctx.body = (error as Error).message;
    }
};


/** Download from a server on another machine: one file streams through, folders are zipped on the fly */
const remoteDownload = async (ctx: AuthedCtx, rt: remote.RemoteTarget) => {
    const rawPaths = ctx.query.path;
    const relPaths = (Array.isArray(rawPaths) ? rawPaths : [rawPaths]).filter((p) => typeof p === 'string');
    if (!relPaths.length) throw new FilesError('Nothing to download.');
    const rels = relPaths.map((p) => remoteRel(p, { allowRoot: true }));
    if (rels.length === 1 && rels[0]) {
        const st = await remote.remoteStat(rt, rels[0]);
        if (!st) throw new FilesError('File or folder not found.');
        if (st.file) {
            ctx.attachment(posixBase(rels[0]));
            ctx.length = st.size;
            ctx.type = 'application/octet-stream';
            ctx.body = await remote.remoteReadStream(rt, rels[0]);
            return;
        }
    }
    const zip = new yazl.ZipFile();
    const addPath = async (rel: string, inZip: string, isDir: boolean, mtimeMs: number) => {
        if (isDir) {
            zip.addEmptyDirectory(inZip);
            for (const child of await remote.remoteList(rt, rel)) {
                if (child.symlink) continue;
                await addPath(posixJoin(rel, child.name), `${inZip}/${child.name}`, child.directory, child.mtimeMs);
            }
        } else {
            const stream = await remote.remoteReadStream(rt, rel);
            zip.addReadStream(stream, inZip, { mtime: new Date(mtimeMs || Date.now()) });
        }
    };
    for (const rel of rels) {
        const st = rel ? await remote.remoteStat(rt, rel) : { directory: true, mtimeMs: 0 };
        if (!st) throw new FilesError('File or folder not found.');
        await addPath(rel, rel ? posixBase(rel) : 'server', st.directory, st.mtimeMs);
    }
    zip.end();
    ctx.attachment(rels.length === 1 ? `${rels[0] ? posixBase(rels[0]) : 'server'}.zip` : 'files.zip');
    ctx.type = 'application/zip';
    ctx.body = zip.outputStream;
};

/** Upload chunks for a server on another machine are collected here, then sent to the node in one go */
const remoteUploadTmp = (rt: remote.RemoteTarget, rel: string) => {
    const dir = path.join(txEnv.profileSubPath('data'), 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    const key = Buffer.from(`${rt.uuid}:${rel}`).toString('base64url');
    return path.join(dir, key + UPLOAD_SUFFIX);
};

/**
 * MARK: POST /gmadmin/files/upload?path=&offset=&final=
 * The body is the raw file bytes (or one chunk of them). Big files come in chunks:
 * offset 0 starts a temporary file, later chunks append, final=1 moves it into place.
 * The editor saves through this too.
 */
export const filesUpload = async (ctx: AuthedCtx) => {
    if (!canWrite(ctx)) return noWritePerm(ctx);
    try {
        refuseInMount(ctx, [ctx.query.path]);
        const rt = await targetOf(ctx);
        if (rt) return await remoteUpload(ctx, rt);
        const root = await getRoot();
        const abs = await resolveSafe(root, ctx.query.path);
        if (!validName(path.basename(abs))) throw new FilesError('Invalid file name.');
        const offset = Number(ctx.query.offset ?? 0);
        const isFinal = ctx.query.final === '1';
        if (!Number.isSafeInteger(offset) || offset < 0) throw new FilesError('Invalid offset.');
        const declared = Number(ctx.request.headers['content-length'] ?? 0);
        if (declared > MAX_CHUNK_SIZE) throw new FilesError('Chunk too big.');

        const existing = await fsp.stat(abs).catch(() => undefined);
        if (existing?.isDirectory()) throw new FilesError('A folder with that name already exists.');
        await fse.ensureDir(path.dirname(abs));
        const tmpPath = path.join(path.dirname(abs), `.${path.basename(abs)}${UPLOAD_SUFFIX}`);
        if (offset === 0) {
            await fsp.rm(tmpPath, { force: true });
        } else {
            const tmpStat = await fsp.stat(tmpPath).catch(() => undefined);
            if (!tmpStat || tmpStat.size !== offset) {
                throw new FilesError('The upload got out of order, please try again.');
            }
        }

        //Write the chunk, with a size cap in case Content-Length was missing
        let received = 0;
        const out = fs.createWriteStream(tmpPath, { flags: offset === 0 ? 'w' : 'a' });
        await pipeline(
            ctx.req,
            async function* (source) {
                for await (const chunk of source) {
                    received += chunk.length;
                    if (received > MAX_CHUNK_SIZE) throw new FilesError('Chunk too big.');
                    yield chunk;
                }
            },
            out,
        );

        if (isFinal) {
            if (existing) {
                //keep the file's permissions (scripts that need to stay executable)
                await fsp.chmod(tmpPath, existing.mode & 0o7777).catch(() => { });
            }
            await fsp.rename(tmpPath, abs);
            const verb = ctx.query.edit === '1' ? 'Edited' : 'Uploaded';
            ctx.admin.logAction(`${verb} file ${toRel(root, abs)}`);
            const st = await fsp.stat(abs);
            return ctx.send({ success: true, size: st.size, mtime: st.mtimeMs });
        }
        return ctx.send({ success: true, received: offset + received });
    } catch (error) {
        return sendError(ctx, error);
    }
};


const remoteUpload = async (ctx: AuthedCtx, rt: remote.RemoteTarget) => {
    const rel = remoteRel(ctx.query.path);
    if (!validName(posixBase(rel))) throw new FilesError('Invalid file name.');
    const offset = Number(ctx.query.offset ?? 0);
    const isFinal = ctx.query.final === '1';
    if (!Number.isSafeInteger(offset) || offset < 0) throw new FilesError('Invalid offset.');
    const declared = Number(ctx.request.headers['content-length'] ?? 0);
    if (declared > MAX_CHUNK_SIZE) throw new FilesError('Chunk too big.');
    const existing = await remote.remoteStat(rt, rel);
    if (existing?.directory) throw new FilesError('A folder with that name already exists.');
    const tmpPath = remoteUploadTmp(rt, rel);
    if (offset === 0) {
        await fsp.rm(tmpPath, { force: true });
    } else {
        const tmpStat = await fsp.stat(tmpPath).catch(() => undefined);
        if (!tmpStat || tmpStat.size !== offset) throw new FilesError('The upload got out of order, please try again.');
    }
    let received = 0;
    await pipeline(
        ctx.req,
        async function* (source) {
            for await (const chunk of source) {
                received += chunk.length;
                if (received > MAX_CHUNK_SIZE) throw new FilesError('Chunk too big.');
                yield chunk;
            }
        },
        fs.createWriteStream(tmpPath, { flags: offset === 0 ? 'w' : 'a' }),
    );
    if (!isFinal) return ctx.send({ success: true, received: offset + received });
    try {
        //Wings makes the folders on the way
        await remote.remoteWrite(rt, rel, { file: tmpPath });
    } finally {
        await fsp.rm(tmpPath, { force: true });
    }
    ctx.admin.logAction(`${ctx.query.edit === '1' ? 'Edited' : 'Uploaded'} file ${rel}`);
    const st = await remote.remoteStat(rt, rel);
    return ctx.send({ success: true, size: st?.size ?? 0, mtime: st?.mtimeMs ?? Date.now() });
};

/** File actions for a server on another machine, done by its node */
const remoteAction = async (ctx: AuthedCtx, rt: remote.RemoteTarget, action: string, body: ActionBody) => {
    const exists = async (rel: string) => !!(await remote.remoteStat(rt, rel));
    const uniqueRemote = async (dir: string, name: string) => {
        const names = new Set((await remote.remoteList(rt, dir)).map((e) => e.name));
        let candidate = name;
        const ext = path.extname(name);
        const base = ext ? name.slice(0, -ext.length) : name;
        for (let i = 2; names.has(candidate); i++) candidate = `${base} (${i})${ext}`;
        return candidate;
    };
    const list = (paths: unknown) => {
        if (!Array.isArray(paths) || !paths.length || paths.length > 10_000) throw new FilesError('Nothing selected.');
        return paths.map((p) => remoteRel(p));
    };

    if (action === 'mkdir' || action === 'newfile') {
        if (!validName(body.name)) throw new FilesError('Invalid name.');
        const rel = posixJoin(remoteRel(body.path ?? '', { allowRoot: true }), body.name!);
        if (await exists(rel)) throw new FilesError('Something with that name already exists.');
        if (action === 'mkdir') await remote.remoteMkdir(rt, rel);
        else await remote.remoteWrite(rt, rel, '');
        ctx.admin.logAction(`Created ${action === 'mkdir' ? 'folder' : 'file'} ${rel}`);
        return ctx.send({ success: true, path: rel });

    } else if (action === 'rename') {
        const from = remoteRel(body.path);
        if (!validName(body.name)) throw new FilesError('Invalid name.');
        const to = posixJoin(posixDir(from), body.name!);
        if (from === to) return ctx.send({ success: true, path: to });
        if (from.toLowerCase() !== to.toLowerCase() && await exists(to)) throw new FilesError('Something with that name already exists.');
        await remote.remoteRename(rt, from, to);
        ctx.admin.logAction(`Renamed ${from} to ${body.name}`);
        return ctx.send({ success: true, path: to });

    } else if (action === 'move' || action === 'copy') {
        const sources = list(body.paths);
        const dest = remoteRel(body.dest ?? '', { allowRoot: true });
        const destSt = await remote.remoteStat(rt, dest);
        if (!destSt?.directory) throw new FilesError('The destination folder doesn\'t exist.');
        const done: string[] = [];
        for (const src of sources) {
            if (dest === src || dest.startsWith(src + '/')) throw new FilesError(`Can't ${action} a folder into itself.`);
            let name = posixBase(src);
            if (posixDir(src) === dest) {
                if (action === 'move') continue;
                name = await uniqueRemote(dest, name);
            } else if (await exists(posixJoin(dest, name))) {
                throw new FilesError(`"${name}" already exists in the destination.`);
            }
            const target = posixJoin(dest, name);
            if (action === 'move') await remote.remoteRename(rt, src, target);
            else await remote.remoteCopy(rt, src, target);
            done.push(target);
        }
        ctx.admin.logAction(`${action === 'move' ? 'Moved' : 'Copied'} ${sources.length} item(s) to /${dest}`);
        return ctx.send({ success: true, paths: done });

    } else if (action === 'delete') {
        const targets = list(body.paths);
        await remote.remoteDelete(rt, targets);
        ctx.admin.logAction(`Deleted ${targets.length === 1 ? targets[0] : `${targets.length} items`}`);
        return ctx.send({ success: true });

    } else if (action === 'compress') {
        const sources = list(body.paths);
        const parent = posixDir(sources[0]);
        if (sources.some((s) => posixDir(s) !== parent)) throw new FilesError('Pick files from one folder.');
        const defaultName = sources.length === 1 ? `${posixBase(sources[0])}.zip` : 'archive.zip';
        let name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : defaultName;
        if (!name.toLowerCase().endsWith('.zip')) name += '.zip';
        if (!validName(name)) throw new FilesError('Invalid name.');
        const out = await remote.remoteCompress(rt, parent, sources.map(posixBase), name);
        const outRel = posixJoin(parent, out.name);
        ctx.admin.logAction(`Compressed ${sources.length} item(s) into ${outRel}`);
        return ctx.send({ success: true, path: outRel });

    } else if (action === 'extract') {
        const archive = remoteRel(body.path);
        if (!archiveType(archive)) throw new FilesError('Only .zip, .tar, .tar.gz and .tgz files can be extracted.');
        let target: string;
        if (typeof body.dest === 'string') {
            target = remoteRel(body.dest, { allowRoot: true });
        } else {
            const parent = posixDir(archive);
            target = posixJoin(parent, await uniqueRemote(parent, stripArchiveExt(posixBase(archive))));
            await remote.remoteMkdir(rt, target);
        }
        //Wings extracts next to the archive: move it into the target folder, extract, move it back
        const inTarget = posixJoin(target, posixBase(archive));
        const moved = posixDir(archive) !== target;
        if (moved) await remote.remoteRename(rt, archive, inTarget);
        try {
            await remote.remoteDecompress(rt, target, posixBase(archive));
        } finally {
            if (moved) await remote.remoteRename(rt, inTarget, archive).catch(() => { });
        }
        ctx.admin.logAction(`Extracted ${archive} into /${target}`);
        return ctx.send({ success: true, path: target });
    }
    throw new FilesError('Unknown action.');
};

/**
 * MARK: POST /gmadmin/files/:action
 */
type ActionBody = {
    path?: string;
    paths?: string[];
    name?: string;
    dest?: string;
    newPath?: string;
};

const uniqueName = async (dir: string, name: string) => {
    let candidate = name;
    const ext = path.extname(name);
    const base = ext ? name.slice(0, -ext.length) : name;
    for (let i = 2; await fse.pathExists(path.join(dir, candidate)); i++) {
        candidate = `${base} (${i})${ext}`;
    }
    return candidate;
};

const extractZip = async (root: string, archive: string, destDir: string) => {
    const zip = new StreamZip.async({ file: archive });
    try {
        const entries = Object.values(await zip.entries());
        //Check every entry before writing anything (zip slip)
        for (const entry of entries) {
            const target = path.resolve(destDir, entry.name);
            if (target !== destDir && !target.startsWith(destDir + path.sep)) {
                throw new FilesError(`The archive has an unsafe path: ${entry.name}`);
            }
        }
        await fse.ensureDir(destDir);
        for (const entry of entries) {
            const target = path.resolve(destDir, entry.name);
            if (entry.isDirectory) {
                await fse.ensureDir(target);
            } else {
                await fse.ensureDir(path.dirname(target));
                await resolveSafe(root, toRel(root, path.dirname(target)), { allowRoot: true });
                await zip.extract(entry.name, target);
            }
        }
        return entries.length;
    } finally {
        await zip.close();
    }
};

const extractTar = async (root: string, archive: string, destDir: string) => {
    await fse.ensureDir(destDir);
    let count = 0;
    let unsafe: string | undefined;
    await tar.x({
        file: archive,
        cwd: destDir,
        //tar already refuses ".." and absolute paths; also skip links pointing outside
        filter: (p, entry) => {
            const target = path.resolve(destDir, p);
            if (target !== destDir && !target.startsWith(destDir + path.sep)) {
                unsafe = p;
                return false;
            }
            const linkpath = (entry as any)?.linkpath as string | undefined;
            if (linkpath) {
                const linkTarget = path.resolve(path.dirname(target), linkpath);
                if (linkTarget !== root && !linkTarget.startsWith(root + path.sep)) {
                    unsafe = p;
                    return false;
                }
            }
            count++;
            return true;
        },
    });
    if (unsafe) console.warn(`Skipped unsafe archive entry: ${unsafe}`);
    return count;
};

const ARCHIVE_EXTS = ['.zip', '.tar', '.tar.gz', '.tgz'];
const archiveType = (name: string) => {
    const lower = name.toLowerCase();
    if (lower.endsWith('.zip')) return 'zip';
    if (ARCHIVE_EXTS.some((ext) => lower.endsWith(ext))) return 'tar';
    return null;
};
const stripArchiveExt = (name: string) => {
    const lower = name.toLowerCase();
    const ext = ARCHIVE_EXTS.find((e) => lower.endsWith(e));
    return ext ? name.slice(0, -ext.length) : name;
};

export const filesAction = async (ctx: AuthedCtx) => {
    if (!canWrite(ctx)) return noWritePerm(ctx);
    const action = (ctx as any).params.action as string;
    const body = (ctx.request.body ?? {}) as ActionBody;
    try {
        const b = body as any;
        refuseInMount(ctx, [b.path, b.dest, ...(Array.isArray(b.paths) ? b.paths : []), b.from, b.to, b.path && b.name ? `${b.path}/${b.name}` : undefined].filter((x) => typeof x === 'string'));
        const rt = await targetOf(ctx);
        if (rt) return await remoteAction(ctx, rt, action, body);
        const root = await getRoot();
        const list = async (paths: unknown) => {
            if (!Array.isArray(paths) || !paths.length || paths.length > 10_000) throw new FilesError('Nothing selected.');
            return Promise.all(paths.map((p) => resolveSafe(root, p)));
        };
        const destDir = async () => {
            const dir = await resolveSafe(root, body.dest ?? '', { allowRoot: true });
            const st = await fsp.stat(dir).catch(() => undefined);
            if (!st?.isDirectory()) throw new FilesError('The destination folder doesn\'t exist.');
            return dir;
        };

        if (action === 'mkdir' || action === 'newfile') {
            if (!validName(body.name)) throw new FilesError('Invalid name.');
            const parent = await resolveSafe(root, body.path ?? '', { allowRoot: true });
            const abs = await resolveSafe(root, toRel(root, path.join(parent, body.name!)));
            if (await fse.pathExists(abs)) throw new FilesError('Something with that name already exists.');
            if (action === 'mkdir') {
                await fsp.mkdir(abs, { recursive: true });
            } else {
                await fse.ensureDir(parent);
                await fsp.writeFile(abs, '', { flag: 'wx' });
            }
            ctx.admin.logAction(`Created ${action === 'mkdir' ? 'folder' : 'file'} ${toRel(root, abs)}`);
            return ctx.send({ success: true, path: toRel(root, abs) });

        } else if (action === 'rename') {
            const from = await resolveSafe(root, body.path, { linkItself: true });
            if (!validName(body.name)) throw new FilesError('Invalid name.');
            const to = await resolveSafe(root, toRel(root, path.join(path.dirname(from), body.name!)));
            if (from === to) return ctx.send({ success: true, path: toRel(root, to) });
            const sameExceptCase = from.toLowerCase() === to.toLowerCase();
            if (!sameExceptCase && await fse.pathExists(to)) throw new FilesError('Something with that name already exists.');
            await fsp.rename(from, to);
            ctx.admin.logAction(`Renamed ${toRel(root, from)} to ${body.name}`);
            return ctx.send({ success: true, path: toRel(root, to) });

        } else if (action === 'move' || action === 'copy') {
            const sources = await list(body.paths);
            const dest = await destDir();
            const done: string[] = [];
            for (const src of sources) {
                if (dest === src || dest.startsWith(src + path.sep)) {
                    throw new FilesError(`Can't ${action} a folder into itself.`);
                }
                let name = path.basename(src);
                if (path.dirname(src) === dest) {
                    if (action === 'move') continue; //already there
                    name = await uniqueName(dest, name);
                } else if (await fse.pathExists(path.join(dest, name))) {
                    throw new FilesError(`"${name}" already exists in the destination.`);
                }
                const target = path.join(dest, name);
                if (action === 'move') {
                    await fse.move(src, target);
                } else {
                    await fse.copy(src, target, {
                        errorOnExist: true,
                        overwrite: false,
                        //don't follow symlinks out of the folder
                        filter: async (s) => {
                            const real = await fsp.realpath(s).catch(() => s);
                            return real === root || real.startsWith(root + path.sep);
                        },
                    });
                }
                done.push(toRel(root, target));
            }
            ctx.admin.logAction(`${action === 'move' ? 'Moved' : 'Copied'} ${sources.length} item(s) to /${toRel(root, dest)}`);
            return ctx.send({ success: true, paths: done });

        } else if (action === 'delete') {
            if (!Array.isArray(body.paths) || !body.paths.length) throw new FilesError('Nothing selected.');
            const targets = await Promise.all(body.paths.map((p) => resolveSafe(root, p, { linkItself: true })));
            for (const abs of targets) {
                await fsp.rm(abs, { recursive: true, force: false });
            }
            const names = targets.map((t) => toRel(root, t));
            ctx.admin.logAction(`Deleted ${names.length === 1 ? names[0] : `${names.length} items`}`);
            return ctx.send({ success: true });

        } else if (action === 'compress') {
            const sources = await list(body.paths);
            const parent = path.dirname(sources[0]);
            const defaultName = sources.length === 1 ? `${path.basename(sources[0])}.zip` : 'archive.zip';
            let name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : defaultName;
            if (!name.toLowerCase().endsWith('.zip')) name += '.zip';
            if (!validName(name)) throw new FilesError('Invalid name.');
            name = await uniqueName(parent, name);
            const outPath = await resolveSafe(root, toRel(root, path.join(parent, name)));
            const zip = new yazl.ZipFile();
            const addPath = async (abs: string, inZip: string) => {
                const st = await fsp.stat(abs);
                if (st.isDirectory()) {
                    zip.addEmptyDirectory(inZip);
                    for (const child of await fsp.readdir(abs)) {
                        const childAbs = path.join(abs, child);
                        const real = await fsp.realpath(childAbs).catch(() => null);
                        if (!real || (real !== root && !real.startsWith(root + path.sep))) continue;
                        await addPath(childAbs, `${inZip}/${child}`);
                    }
                } else if (st.isFile()) {
                    zip.addFile(abs, inZip, { mtime: st.mtime, mode: st.mode });
                }
            };
            for (const src of sources) await addPath(src, path.basename(src));
            zip.end();
            await pipeline(zip.outputStream, fs.createWriteStream(outPath));
            ctx.admin.logAction(`Compressed ${sources.length} item(s) into ${toRel(root, outPath)}`);
            return ctx.send({ success: true, path: toRel(root, outPath) });

        } else if (action === 'extract') {
            const archive = await resolveSafe(root, body.path);
            const type = archiveType(archive);
            if (!type) throw new FilesError('Only .zip, .tar, .tar.gz and .tgz files can be extracted.');
            //Extract into a new folder named after the archive, or into dest if given
            let target: string;
            if (typeof body.dest === 'string') {
                target = await resolveSafe(root, body.dest, { allowRoot: true });
            } else {
                const parent = path.dirname(archive);
                const folder = await uniqueName(parent, stripArchiveExt(path.basename(archive)));
                target = await resolveSafe(root, toRel(root, path.join(parent, folder)));
            }
            const count = type === 'zip'
                ? await extractZip(root, archive, target)
                : await extractTar(root, archive, target);
            ctx.admin.logAction(`Extracted ${toRel(root, archive)} into /${toRel(root, target)}`);
            return ctx.send({ success: true, path: toRel(root, target), count });

        } else {
            throw new FilesError('Unknown action.');
        }
    } catch (error) {
        return sendError(ctx, error);
    }
};
