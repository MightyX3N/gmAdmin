import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import fse from 'fs-extra';
import { one } from './db';
import { WINGS_VOLUMES, type NodeRow, type ServerRow } from './wings';
import * as remote from './remoteFiles';

/**
 * Server files by path, wherever the server is: on this machine they are read from disk,
 * on a node on another machine (its folder is under the Wings volumes path, which isn't here) through Wings.
 * Game adapters and modules use this for anything inside a server's folder.
 */
const remoteForPath = (absPath: string): { t: remote.RemoteTarget, rel: string } | null => {
    const abs = path.resolve(absPath);
    if (!abs.startsWith(WINGS_VOLUMES + path.sep)) return null;
    const [uuid, ...rest] = abs.slice(WINGS_VOLUMES.length + 1).split(path.sep);
    let hosted: ServerRow | undefined;
    try {
        hosted = one<ServerRow>('SELECT * FROM servers WHERE uuid = ?', uuid);
    } catch {
        return null; //hosting isn't set up
    }
    if (!hosted) return null;
    const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', hosted.node_id);
    if (!node || node.local) return null;
    return { t: { node, uuid }, rel: rest.join('/') };
};

/** true when the path is on a node on another machine */
export const isRemotePath = (absPath: string) => !!remoteForPath(absPath);

export type SfsDirent = { name: string, isDirectory(): boolean, isFile(): boolean, isSymbolicLink(): boolean };
export type SfsStat = { size: number, mtimeMs: number, mtime: Date, isDirectory(): boolean, isFile(): boolean };

const toStat = (s: remote.RemoteStat): SfsStat => ({
    size: s.size,
    mtimeMs: s.mtimeMs,
    mtime: new Date(s.mtimeMs),
    isDirectory: () => s.directory,
    isFile: () => s.file,
});

export const sfs = {
    async exists(p: string) {
        const r = remoteForPath(p);
        if (!r) return fse.pathExists(p);
        return !!(await remote.remoteStat(r.t, r.rel));
    },
    async stat(p: string): Promise<SfsStat> {
        const r = remoteForPath(p);
        if (!r) return fsp.stat(p);
        const st = await remote.remoteStat(r.t, r.rel);
        if (!st) {
            const e = new Error(`ENOENT: no such file or directory, stat '${p}'`) as NodeJS.ErrnoException;
            e.code = 'ENOENT';
            throw e;
        }
        return toStat(st);
    },
    async readdir(p: string): Promise<SfsDirent[]> {
        const r = remoteForPath(p);
        if (!r) return fsp.readdir(p, { withFileTypes: true });
        return (await remote.remoteList(r.t, r.rel)).map((s) => ({
            name: s.name,
            isDirectory: () => s.directory,
            isFile: () => s.file,
            isSymbolicLink: () => s.symlink,
        }));
    },
    async readFile(p: string): Promise<Buffer> {
        const r = remoteForPath(p);
        if (!r) return fsp.readFile(p);
        return remote.remoteReadBuffer(r.t, r.rel);
    },
    async readText(p: string) {
        return (await this.readFile(p)).toString('utf8');
    },
    /** Reads only the start of a file (headers of addon files) */
    async readHead(p: string, bytes: number): Promise<Buffer> {
        const r = remoteForPath(p);
        if (!r) {
            const fh = await fsp.open(p, 'r');
            try {
                const buf = Buffer.alloc(bytes);
                const { bytesRead } = await fh.read(buf, 0, bytes, 0);
                return buf.subarray(0, bytesRead);
            } finally {
                await fh.close();
            }
        }
        const res = await remote.remoteReadStream(r.t, r.rel);
        const chunks: Buffer[] = [];
        let got = 0;
        for await (const c of res) {
            chunks.push(c as Buffer);
            got += (c as Buffer).length;
            if (got >= bytes) break;
        }
        res.destroy();
        return Buffer.concat(chunks).subarray(0, bytes);
    },
    /** Writes a file, making its folders */
    async writeFile(p: string, data: string | Buffer) {
        const r = remoteForPath(p);
        if (!r) return fse.outputFile(p, data);
        await remote.remoteWrite(r.t, r.rel, data);
    },
    async mkdir(p: string) {
        const r = remoteForPath(p);
        if (!r) return void await fsp.mkdir(p, { recursive: true });
        //Wings makes the parents too
        if (!(await remote.remoteStat(r.t, r.rel))) await remote.remoteMkdir(r.t, r.rel);
    },
    async rm(p: string) {
        const r = remoteForPath(p);
        if (!r) return fse.remove(p);
        if (await remote.remoteStat(r.t, r.rel)) await remote.remoteDelete(r.t, [r.rel]);
    },
    /** Deletes what is in a folder (making it if needed) */
    async emptyDir(p: string) {
        const r = remoteForPath(p);
        if (!r) return fse.emptyDir(p);
        const st = await remote.remoteStat(r.t, r.rel);
        if (!st) return remote.remoteMkdir(r.t, r.rel);
        const names = (await remote.remoteList(r.t, r.rel)).map((e) => `${r.rel}/${e.name}`);
        if (names.length) await remote.remoteDelete(r.t, names);
    },
    /** Copies a folder from this machine into a server's folder (replacing what was there) */
    async copyInFromLocal(localSrc: string, dest: string) {
        const r = remoteForPath(dest);
        if (!r) {
            await fse.remove(dest);
            return fse.copy(localSrc, dest);
        }
        await this.rm(dest);
        const walk = async (src: string, rel: string) => {
            for (const e of await fsp.readdir(src, { withFileTypes: true })) {
                const s = path.join(src, e.name);
                const d = `${rel}/${e.name}`;
                if (e.isDirectory()) await walk(s, d);
                else if (e.isFile()) await remote.remoteWrite(r.t, d, { file: s });
            }
        };
        await remote.remoteMkdir(r.t, r.rel);
        await walk(localSrc, r.rel);
    },
    /** Moves within one server's folder, replacing what is at the destination */
    async move(from: string, to: string) {
        const a = remoteForPath(from);
        const b = remoteForPath(to);
        if (!a && !b) return fse.move(from, to, { overwrite: true });
        if (!a || !b || a.t.uuid !== b.t.uuid) throw new Error('Can only move files inside one server folder.');
        if (await remote.remoteStat(b.t, b.rel)) await remote.remoteDelete(b.t, [b.rel]);
        //Wings doesn't make the destination's folder for a rename
        const parent = b.rel.includes('/') ? b.rel.slice(0, b.rel.lastIndexOf('/')) : '';
        if (parent && !(await remote.remoteStat(b.t, parent))) await remote.remoteMkdir(b.t, parent);
        await remote.remoteRename(a.t, a.rel, b.rel);
    },
    /** Sync check for code that can't wait: only true for files on this machine */
    existsLocalSync(p: string) {
        return !remoteForPath(p) && fs.existsSync(p);
    },
};
