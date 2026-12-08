import path from 'node:path';
import { sfs, isRemotePath } from '@modules/Hosting/serverFs';

export type GmodAddonEntry = {
    name: string;
    type: 'folder' | 'gma';
    enabled: boolean;
    title?: string;
    sizeBytes?: number;
    managedBy?: 'gmadmin' | 'plugin';
};

/**
 * Reads the title from a .gma header:
 * "GMAD", version (1 byte), steamid (8), timestamp (8), [required content strings, empty string], name, ...
 */
export const readGmaTitle = async (filePath: string) => {
    try {
        const buf = Buffer.alloc(1024);
        const head = await sfs.readHead(filePath, 1024);
        head.copy(buf);
        const bytesRead = head.length;
        if (bytesRead < 22 || buf.toString('ascii', 0, 4) !== 'GMAD') return undefined;
        let offset = 4 + 1 + 8 + 8;
        const readString = () => {
            const end = buf.indexOf(0, offset);
            if (end === -1 || end > bytesRead) throw new Error('header too long');
            const str = buf.toString('utf8', offset, end);
            offset = end + 1;
            return str;
        };
        //required content list, ends with an empty string (only in version > 1)
        if (buf[4] > 1) {
            while (readString() !== '') { }
        }
        return readString() || undefined;
    } catch (error) {
        return undefined;
    }
};

const folderSize = async (dir: string, depth = 0): Promise<number> => {
    if (depth > 12) return 0;
    let total = 0;
    for (const entry of await sfs.readdir(dir)) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) total += await folderSize(full, depth + 1);
        else if (entry.isFile()) total += (await sfs.stat(full)).size;
    }
    return total;
};

const listDir = async (dir: string, enabled: boolean): Promise<GmodAddonEntry[]> => {
    if (!await sfs.exists(dir)) return [];
    //on another machine every file is a request to its node, so folder sizes are left out there
    const remote = isRemotePath(dir);
    const out: GmodAddonEntry[] = [];
    for (const entry of await sfs.readdir(dir)) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        const managedBy = entry.name === 'gmadmin'
            ? 'gmadmin'
            : entry.name.startsWith('gmadmin_plugin_') ? 'plugin' : undefined;
        if (entry.isDirectory()) {
            let title: string | undefined;
            try {
                const info = JSON.parse(await sfs.readText(path.join(full, 'addon.json')));
                if (typeof info?.title === 'string') title = info.title;
            } catch (error) { }
            out.push({ name: entry.name, type: 'folder', enabled, title, sizeBytes: remote ? undefined : await folderSize(full).catch(() => undefined), managedBy });
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.gma')) {
            out.push({
                name: entry.name,
                type: 'gma',
                enabled,
                title: await readGmaTitle(full),
                sizeBytes: (await sfs.stat(full)).size,
                managedBy,
            });
        }
    }
    return out;
};

/**
 * Lists garrysmod/addons and garrysmod/addons_disabled
 */
export const getGmodAddonList = async (serverPath: string) => {
    const garrysmod = path.join(serverPath, 'garrysmod');
    const list = [
        ...await listDir(path.join(garrysmod, 'addons'), true),
        ...await listDir(path.join(garrysmod, 'addons_disabled'), false),
    ];
    return list.sort((a, b) => a.name.localeCompare(b.name));
};
