import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path/posix';
import { Readable } from 'node:stream';
import { serverContext } from '@lib/serverContext';
import { one } from './db';
import { nodeBaseUrl, wingsRequest, WingsError, type NodeRow, type ServerRow } from './wings';
import { agentOf, agentRequest } from './agent';

/**
 * Files of a server on a node on another machine: gmAdmin can't read them from disk there,
 * so everything goes through the node's Wings file API (which also keeps paths inside the server folder).
 * Paths here are relative to the server folder, with forward slashes.
 */
export type RemoteTarget = { node: NodeRow, uuid: string, /** an app: its files through gmAdmin's agent (the same API) */ app?: { agentId: string } };

export type RemoteStat = {
    name: string;
    directory: boolean;
    file: boolean;
    symlink: boolean;
    size: number;
    mtimeMs: number;
    mode: number;
    /** an app's folder that isn't its own (a shared folder from its recipe, or on the NAS); read-only: can't be changed */
    shared?: boolean;
    readOnly?: boolean;
};

/** The current server, when it runs on a node gmAdmin can't reach on disk */
export const remoteTargetOf = (gmServerId?: string): RemoteTarget | null => {
    const srv = gmServerId ? serverContext.get(gmServerId) : serverContext.current();
    if (!srv || srv.runner !== 'wings') return null;
    const hosted = one<ServerRow>('SELECT * FROM servers WHERE gm_server_id = ?', srv.id);
    if (!hosted) return null;
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', hosted.node_id);
    if (!node || node.local) return null;
    return { node, uuid: hosted.uuid };
};

const clean = (rel: string) => '/' + rel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
const api = (t: RemoteTarget, p: string) => t.app
    ? `/api/apps/${encodeURIComponent(t.app.agentId)}/files${p}`
    : `/api/servers/${t.uuid}/files${p}`;
/** A request to the node's Wings, or to its agent for an app */
const request = <T = any>(t: RemoteTarget, method: string, p: string, body?: unknown, timeoutMs?: number) => t.app
    ? agentRequest<T>(t.node, method, p, body, timeoutMs)
    : wingsRequest<T>(t.node, method, p, body, timeoutMs);

/** Wings answers "not found" as 404; turn it into the error code the file manager already knows */
const notFound = (error: unknown) => {
    if ((error instanceof WingsError || error instanceof Error) && (error as { status?: number }).status === 404) {
        const e = new Error('File or folder not found.') as NodeJS.ErrnoException;
        e.code = 'ENOENT';
        return e;
    }
    return error;
};

const toStat = (s: any): RemoteStat => ({
    name: String(s.name),
    directory: !!s.directory,
    file: !!s.file,
    symlink: !!s.symlink,
    size: Number(s.size) || 0,
    mtimeMs: Date.parse(s.modified) || 0,
    mode: parseInt(String(s.mode_bits ?? '644'), 8) || 0o644,
    shared: !!s.shared || undefined,
    readOnly: !!s.read_only || undefined,
});

export const remoteList = async (t: RemoteTarget, dir: string) => {
    try {
        const out = await request<any[]>(t, 'GET', api(t, `/list-directory?directory=${encodeURIComponent(clean(dir))}`), undefined, 30_000);
        return (out ?? []).map(toStat);
    } catch (error) {
        throw notFound(error);
    }
};

/** One file or folder (Wings has no single stat, so this lists its folder) */
export const remoteStat = async (t: RemoteTarget, rel: string): Promise<RemoteStat | null> => {
    const p = clean(rel);
    if (p === '/') return { name: '', directory: true, file: false, symlink: false, size: 0, mtimeMs: 0, mode: 0o755 };
    try {
        const list = await remoteList(t, path.dirname(p));
        return list.find((s) => s.name === path.basename(p)) ?? null;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
};

/** A raw request to Wings, for streaming file contents in and out */
const rawRequest = (t: RemoteTarget, method: string, p: string, body?: { stream: Readable, length: number }) => new Promise<http.IncomingMessage>((resolve, reject) => {
    const agent = t.app ? agentOf(t.node) : null;
    const url = new URL((agent ? agent.url : nodeBaseUrl(t.node)) + p);
    const lib = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string | number> = { 'Authorization': `Bearer ${agent ? agent.token : t.node.token}`, 'Accept': '*/*' };
    if (body) {
        headers['Content-Type'] = 'application/octet-stream';
        headers['Content-Length'] = body.length;
    }
    const req = lib.request(url, { method, headers, timeout: 60_000 }, (res) => {
        if ((res.statusCode ?? 500) >= 400) {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { if (text.length < 2000) text += c; });
            res.on('end', () => {
                let msg = text.slice(0, 200);
                try { msg = JSON.parse(text)?.error ?? msg; } catch { }
                reject(notFound(new WingsError(`The node "${t.node.name}" answered: ${msg}`, res.statusCode)));
            });
            return;
        }
        resolve(res);
    });
    req.on('timeout', () => req.destroy(new WingsError(`The node "${t.node.name}" took too long to answer.`)));
    req.on('error', (error) => reject(error instanceof WingsError ? error : new WingsError(`Can't reach the node "${t.node.name}" (${error.message}).`)));
    if (body) {
        body.stream.on('error', (e) => req.destroy(e));
        body.stream.pipe(req);
    } else {
        req.end();
    }
});

export const remoteReadStream = async (t: RemoteTarget, rel: string) => rawRequest(t, 'GET', api(t, `/contents?file=${encodeURIComponent(clean(rel))}`));

export const remoteReadBuffer = async (t: RemoteTarget, rel: string) => {
    const res = await remoteReadStream(t, rel);
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
};

export const remoteWrite = async (t: RemoteTarget, rel: string, data: Buffer | string | { file: string }) => {
    let stream: Readable;
    let length: number;
    if (typeof data === 'object' && 'file' in data && !Buffer.isBuffer(data)) {
        length = (await fs.promises.stat(data.file)).size;
        stream = fs.createReadStream(data.file);
    } else {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
        length = buf.length;
        stream = Readable.from([buf]);
    }
    const res = await rawRequest(t, 'POST', api(t, `/write?file=${encodeURIComponent(clean(rel))}`), { stream, length });
    res.resume();
};

export const remoteMkdir = async (t: RemoteTarget, rel: string) => {
    const p = clean(rel);
    await request(t, 'POST', api(t, '/create-directory'), { name: path.basename(p), path: path.dirname(p) });
};

export const remoteRename = async (t: RemoteTarget, fromRel: string, toRel: string) => {
    try {
        await request(t, 'PUT', api(t, '/rename'), { root: '/', files: [{ from: clean(fromRel).slice(1), to: clean(toRel).slice(1) }] });
    } catch (error) {
        throw notFound(error);
    }
};

export const remoteDelete = async (t: RemoteTarget, rels: string[]) => {
    await request(t, 'POST', api(t, '/delete'), { root: '/', files: rels.map((r) => clean(r).slice(1)) }, 120_000);
};

/** Copies a file or folder to another place on the same node */
export const remoteCopy = async (t: RemoteTarget, fromRel: string, toRel: string) => {
    const st = await remoteStat(t, fromRel);
    if (!st) throw notFound(new WingsError('not found', 404));
    if (st.directory) {
        await remoteMkdir(t, toRel);
        for (const child of await remoteList(t, fromRel)) {
            await remoteCopy(t, `${clean(fromRel)}/${child.name}`, `${clean(toRel)}/${child.name}`);
        }
    } else {
        await remoteWrite(t, toRel, await remoteReadBuffer(t, fromRel));
    }
};

/** Zips files in one folder; Wings names the archive, so it's renamed to what was asked */
export const remoteCompress = async (t: RemoteTarget, dirRel: string, names: string[], name?: string) => {
    const out = await request<any>(t, 'POST', api(t, '/compress'), {
        root: clean(dirRel), files: names, name: name?.replace(/\.zip$/i, '') ?? '', extension: 'zip',
    }, 600_000);
    return toStat(out);
};

/** Extracts an archive into the folder it is in */
export const remoteDecompress = async (t: RemoteTarget, dirRel: string, file: string) => {
    await request(t, 'POST', api(t, '/decompress'), { root: clean(dirRel), file }, 600_000);
};
