import { createContext, useContext } from "react";
import { useCsrfToken } from "@/hooks/auth";

/**
 * Whose files the file manager shows: the current server's (default), or an app's (its own API and page address)
 */
export type FilesTarget = { api: string, route: string, query: string, perms?: { view: boolean, write: boolean } };
export const SERVER_FILES: FilesTarget = { api: '/gmadmin/files', route: '/server/files', query: '' };
export const FilesTargetContext = createContext<FilesTarget>(SERVER_FILES);
export const useFilesTarget = () => useContext(FilesTargetContext);
/** "?a=1" with the target's own query (app=…) added */
export const withQuery = (t: FilesTarget, qs: string) => [qs, t.query].filter(Boolean).join('&');

export type FileEntry = {
    name: string;
    type: 'file' | 'dir';
    link?: boolean;
    broken?: boolean;
    size?: number;
    mtime?: number;
    /** a folder from its recipe: a shared folder of the host (read-only or not) or a temporary one */
    mount?: MountInfo;
};
export type MountInfo = { name: string, readOnly: boolean, temp: boolean };
export type ListResp = {
    path: string;
    entries: FileEntry[];
    canWrite: boolean;
    /** the folder shown is (inside) one of those */
    mount?: MountInfo;
};

export const joinPath = (...parts: string[]) => parts
    .flatMap((p) => p.split('/'))
    .filter((p) => p && p !== '.')
    .join('/');

export const parentPath = (p: string) => p.split('/').slice(0, -1).join('/');
export const baseName = (p: string) => p.split('/').pop() ?? p;

export const ARCHIVE_EXTS = ['.zip', '.tar', '.tar.gz', '.tgz'];
export const isArchive = (name: string) => ARCHIVE_EXTS.some((ext) => name.toLowerCase().endsWith(ext));

export const downloadUrl = (t: FilesTarget, paths: string[]) => {
    const qs = paths.map((p) => `path=${encodeURIComponent(p)}`).join('&');
    return `${t.api}/download?${withQuery(t, qs)}`;
};

/**
 * Uploads a file (or editor content) in chunks, so big files work through reverse
 * proxies with small body limits and don't hit request timeouts.
 */
const MAX_CHUNK = 8 * 1024 * 1024;
const MIN_CHUNK = 256 * 1024;
export const useUploader = () => {
    const csrfToken = useCsrfToken();
    const target = useFilesTarget();
    return async (
        data: Blob,
        relPath: string,
        opts: { onProgress?: (sent: number) => void, signal?: AbortSignal, edit?: boolean } = {},
    ) => {
        if (!csrfToken) throw new Error('Not logged in.');
        let chunkSize = MAX_CHUNK;
        let offset = 0;
        while (true) {
            const slice = data.slice(offset, offset + chunkSize);
            const isFinal = offset + slice.size >= data.size;
            const qs = new URLSearchParams({
                path: relPath,
                offset: String(offset),
                final: isFinal ? '1' : '0',
            });
            if (opts.edit) qs.set('edit', '1');
            let resp: Response;
            try {
                resp = await fetch(`${target.api}/upload?${withQuery(target, qs.toString())}`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/octet-stream',
                        'X-TxAdmin-CsrfToken': csrfToken,
                    },
                    body: slice,
                    signal: opts.signal,
                });
            } catch (error) {
                if (opts.signal?.aborted) throw new Error('Upload cancelled.');
                //a proxy closing the connection on a big body: try smaller pieces
                if (chunkSize > MIN_CHUNK) {
                    chunkSize = Math.max(MIN_CHUNK, chunkSize / 4);
                    continue;
                }
                throw error;
            }
            if (resp.status === 413 && chunkSize > MIN_CHUNK) {
                chunkSize = Math.max(MIN_CHUNK, chunkSize / 4);
                continue;
            }
            const json = await resp.json().catch(() => ({ error: `Upload failed (HTTP ${resp.status}).` }));
            if (json?.logout) throw new Error('Your session expired, please log in again.');
            if (json?.error) throw new Error(json.error);
            offset += slice.size;
            opts.onProgress?.(offset);
            if (isFinal) return json as { size: number, mtime: number };
        }
    };
};

/**
 * Collects the files dropped on the page, folders included (with their paths)
 */
export type DroppedFile = { file: File, relPath: string };
export const readDroppedItems = async (dt: DataTransfer): Promise<DroppedFile[]> => {
    const out: DroppedFile[] = [];
    const entries = Array.from(dt.items)
        .map((item) => item.webkitGetAsEntry?.())
        .filter(Boolean) as FileSystemEntry[];
    if (!entries.length) {
        return Array.from(dt.files).map((file) => ({ file, relPath: file.name }));
    }
    const readEntry = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
        if (entry.isFile) {
            const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
            out.push({ file, relPath: joinPath(prefix, entry.name) });
        } else if (entry.isDirectory) {
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            //readEntries returns at most 100 entries per call
            while (true) {
                const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
                if (!batch.length) break;
                for (const child of batch) await readEntry(child, joinPath(prefix, entry.name));
            }
        }
    };
    for (const entry of entries) await readEntry(entry, '');
    return out;
};
