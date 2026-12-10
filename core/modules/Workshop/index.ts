import { sfs, isRemotePath } from '@modules/Hosting/serverFs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import fse from 'fs-extra';
import { spawn } from 'node:child_process';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import consoleFactory from '@lib/console';
import { workshopDownload } from '@lib/steamcmd';
import type { SpawnContext } from '@modules/GameAdapters/types';
const console = consoleFactory('Workshop');

export const GMOD_APPID = 4000;
const ITEM_ID_REGEX = /^\d{6,12}$/;


export type WorkshopItem = {
    id: string;
    title: string;
    /** Players download it too (resource.AddWorkshop) */
    clientDownload: boolean;
    addedAt: number;
    addedBy: string;
    /** Steam's time_updated of the version on disk */
    downloadedVersion?: number;
    downloadedAt?: number;
    fileName?: string;
    sizeBytes?: number;
    previewUrl?: string;
    lastError?: string;
    /** made mandatory by the host for the game (its id there): the server's owner can't remove it */
    required?: string;
};

type WorkshopFile = {
    version: 1;
    autoUpdate: boolean;
    items: WorkshopItem[];
};

export type WorkshopItemDetails = {
    id: string;
    found: boolean;
    title?: string;
    sizeBytes?: number;
    timeUpdated?: number;
    previewUrl?: string;
    appId?: number;
    isCollection?: boolean;
    /** Steam's type for a Garry's Mod item, in words ("Server content", "Map"…) */
    type?: string;
};

/** Steam's types of Garry's Mod items (the Workshop's own tags), in words */
const GMOD_TYPES: Record<string, string> = {
    servercontent: 'Server content', gamemode: 'Gamemode', map: 'Map', weapon: 'Weapon', vehicle: 'Vehicle', npc: 'NPC',
    entity: 'Entity', tool: 'Tool', effects: 'Effects', model: 'Model', save: 'Save', dupe: 'Dupe', demo: 'Demo',
};
export const gmodTypeOf = (tags: string[]) => tags.map((t) => GMOD_TYPES[t.toLowerCase().replace(/\s+/g, '')]).find(Boolean);


/**
 * Reads a .gma and writes its files (for servers whose install isn't on this machine, so gmad isn't here).
 * Format: "GMAD", version, steamid, timestamp, [required content], name, description, author, addon version,
 * the file list (number, name, size, crc) ending with 0, then every file's bytes in order.
 */
export const extractGmaJs = async (gmaPath: string, outDir: string) => {
    const buf = await fsp.readFile(gmaPath);
    if (buf.toString('ascii', 0, 4) !== 'GMAD') throw new Error('Not a .gma file.');
    let o = 4;
    const version = buf[o]; o += 1;
    o += 16; //steamid + timestamp
    const str = () => {
        const end = buf.indexOf(0, o);
        if (end === -1) throw new Error('The .gma file is cut off.');
        const out = buf.toString('utf8', o, end);
        o = end + 1;
        return out;
    };
    if (version > 1) while (str() !== '') { }
    str(); str(); str(); //name, description, author
    o += 4; //addon version
    const files: { name: string, size: number }[] = [];
    while (true) {
        const num = buf.readUInt32LE(o); o += 4;
        if (num === 0) break;
        const name = str();
        const size = Number(buf.readBigInt64LE(o)); o += 8;
        o += 4; //crc
        files.push({ name, size });
    }
    const root = path.resolve(outDir);
    for (const f of files) {
        const target = path.resolve(root, f.name.replace(/\\/g, '/'));
        if (!target.startsWith(root + path.sep)) throw new Error(`The .gma has an unsafe path: ${f.name}`);
        if (o + f.size > buf.length) throw new Error('The .gma file is cut off.');
        await fse.outputFile(target, buf.subarray(o, o + f.size));
        o += f.size;
    }
};

/**
 * Extracts a .gma with gmad (shipped with every GMod dedicated server in bin/), or without it if it isn't here
 */
export const extractGma = (serverPath: string, gmaPath: string, outDir: string) => {
    return new Promise<void>((resolve, reject) => {
        const candidates = ['gmad_linux', 'gmad'].map((n) => path.join(serverPath, 'bin', n));
        const gmad = candidates.find((c) => fs.existsSync(c));
        if (!gmad) return extractGmaJs(gmaPath, outDir).then(resolve, reject);
        const child = spawn(gmad, ['extract', '-file', gmaPath, '-out', outDir], {
            cwd: path.dirname(gmad),
            env: { ...process.env, LD_LIBRARY_PATH: path.dirname(gmad) },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        child.stdout.on('data', (d) => { output += d.toString(); });
        child.stderr.on('data', (d) => { output += d.toString(); });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0 && /Done!/.test(output) && fs.existsSync(outDir)) return resolve();
            reject(new Error(`gmad failed (${code}): ${output.trim().split('\n').slice(-2).join(' ')}`));
        });
    });
};


/**
 * Gets item info from the public Steam Web API (no key needed)
 */
export const fetchItemDetails = async (ids: string[]): Promise<WorkshopItemDetails[]> => {
    if (!ids.length) return [];
    const form: Record<string, string> = { itemcount: String(ids.length) };
    ids.forEach((id, i) => { form[`publishedfileids[${i}]`] = id; });
    const resp = await got.post('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
        form,
        timeout: { request: 15_000 },
    }).json<any>();
    const list = resp?.response?.publishedfiledetails;
    if (!Array.isArray(list)) throw new Error('Unexpected response from the Steam API.');
    return list.map((d: any) => ({
        id: String(d.publishedfileid),
        found: d.result === 1,
        title: d.title,
        sizeBytes: d.file_size ? Number(d.file_size) : undefined,
        timeUpdated: d.time_updated,
        previewUrl: d.preview_url,
        appId: d.consumer_app_id,
        isCollection: d.file_type === 2 || (d.file_size === undefined && d.result === 1 && !d.filename && !d.hcontent_file),
        type: gmodTypeOf((d.tags ?? []).map((t: any) => String(t?.tag ?? ''))),
    }));
};


/**
 * Lists the items inside a Workshop collection (no key needed)
 */
export const fetchCollectionItems = async (collectionId: string) => {
    const resp = await got.post('https://api.steampowered.com/ISteamRemoteStorage/GetCollectionDetails/v1/', {
        form: { collectioncount: '1', 'publishedfileids[0]': collectionId },
        timeout: { request: 15_000 },
    }).json<any>();
    const details = resp?.response?.collectiondetails?.[0];
    if (!details || details.result !== 1) {
        throw new Error('Collection not found or not public.');
    }
    const ids: string[] = (details.children ?? []).map((c: any) => String(c.publishedfileid));
    return ids;
};


/**
 * Manages Workshop items that gmAdmin downloads straight into garrysmod/addons with SteamCMD.
 * The other way (the server's own +host_workshop_collection) is a setting of the GMod adapter.
 */
export default class Workshop {
    private data: WorkshopFile = { version: 1, autoUpdate: true, items: [] };
    private readonly filePath = txEnv.profileSubPath('data', 'workshop.json');
    public isBusy = false;
    public busyText = '';
    public lastLog: string[] = [];

    constructor() {
        try {
            if (fs.existsSync(this.filePath)) {
                const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
                if (Array.isArray(raw?.items)) {
                    this.data = {
                        version: 1,
                        autoUpdate: raw.autoUpdate !== false,
                        items: raw.items.filter((i: any) => typeof i?.id === 'string' && ITEM_ID_REGEX.test(i.id)),
                    };
                }
            }
        } catch (error) {
            console.error(`Failed to load workshop.json: ${(error as Error).message}`);
        }
    }

    private async save() {
        await fse.outputJson(this.filePath, this.data, { spaces: 2 });
    }

    private log(line: string) {
        this.lastLog.push(line);
        if (this.lastLog.length > 300) this.lastLog.shift();
    }

    public get items() {
        return this.data.items;
    }

    public get autoUpdate() {
        return this.data.autoUpdate;
    }

    public async setAutoUpdate(value: boolean) {
        this.data.autoUpdate = value;
        await this.save();
    }

    private get serverPath() {
        if (!txConfig.server.dataPath) throw new Error('The server folder is not configured yet.');
        return path.normalize(txConfig.server.dataPath);
    }

    private get addonsPath() {
        return path.join(this.serverPath, 'garrysmod', 'addons');
    }

    private get cachePath() {
        return txEnv.profileSubPath('data', 'workshop-cache');
    }

    /**
     * Adds items (ids or Workshop links). Collections are expanded into their items.
     */
    public async addItems(inputs: string[], clientDownload: boolean, author: string) {
        const ids = new Set<string>();
        for (const input of inputs) {
            const match = /(?:id=)?(\d{6,12})/.exec(input.trim());
            if (match) ids.add(match[1]);
        }
        if (!ids.size) throw new Error('No valid Workshop IDs or links found.');

        //Expand collections
        const details = await fetchItemDetails([...ids]);
        const finalIds = new Set<string>();
        for (const d of details) {
            if (!d.found) throw new Error(`Workshop item ${d.id} was not found or is not public.`);
            if (d.appId && d.appId !== GMOD_APPID) throw new Error(`Workshop item ${d.id} is not a Garry's Mod item.`);
            if (d.isCollection) {
                const children = await fetchCollectionItems(d.id);
                children.forEach((c) => finalIds.add(c));
            } else {
                finalIds.add(d.id);
            }
        }

        const existing = new Set(this.data.items.map((i) => i.id));
        const toAdd = [...finalIds].filter((id) => !existing.has(id));
        if (!toAdd.length) return [];
        const addDetails = await fetchItemDetails(toAdd);
        const added: WorkshopItem[] = [];
        for (const d of addDetails) {
            if (!d.found || d.isCollection) continue;
            const item: WorkshopItem = {
                id: d.id,
                title: d.title ?? d.id,
                clientDownload,
                addedAt: Date.now(),
                addedBy: author,
                sizeBytes: d.sizeBytes,
                previewUrl: d.previewUrl,
            };
            this.data.items.push(item);
            added.push(item);
        }
        await this.save();
        return added;
    }

    public async setClientDownload(id: string, value: boolean) {
        const item = this.data.items.find((i) => i.id === id);
        if (!item) throw new Error('Item not found.');
        item.clientDownload = value;
        await this.save();
    }

    public async removeItem(id: string, opts: { required?: boolean } = {}) {
        const item = this.data.items.find((i) => i.id === id);
        if (!item) throw new Error('Item not found.');
        if (item.required && !opts.required) throw new Error(`The host made ${item.title} mandatory for this game, so it stays.`);
        if (item.fileName) {
            await sfs.rm(path.join(this.addonsPath, item.fileName)).catch(() => { });
        }
        this.data.items = this.data.items.filter((i) => i.id !== id);
        await this.save();
    }

    /**
     * Downloads the given items (or the ones that are missing/outdated) into garrysmod/addons
     */
    public async downloadItems(opts: { ids?: string[], onlyOutdated?: boolean } = {}) {
        if (this.isBusy) throw new Error('A Workshop download is already running.');
        this.isBusy = true;
        this.lastLog = [];
        try {
            let targets = opts.ids
                ? this.data.items.filter((i) => opts.ids!.includes(i.id))
                : [...this.data.items];
            if (!targets.length) return { updated: 0, failed: 0 };

            //Check which ones changed on the Workshop
            let details: WorkshopItemDetails[] = [];
            try {
                details = await fetchItemDetails(targets.map((t) => t.id));
            } catch (error) {
                this.log(`Could not check for updates: ${(error as Error).message}`);
            }
            const detailsMap = new Map(details.map((d) => [d.id, d]));
            if (opts.onlyOutdated) {
                const keep = await Promise.all(targets.map(async (t) => {
                    const d = detailsMap.get(t.id);
                    const onDisk = t.fileName && await sfs.exists(path.join(this.addonsPath, t.fileName));
                    if (!onDisk) return true;
                    //Installed by an older version as a loose .gma (GMod doesn't mount those)
                    if (t.fileName!.endsWith('.gma')) return true;
                    return !!d?.timeUpdated && d.timeUpdated !== t.downloadedVersion;
                }));
                targets = targets.filter((_, i) => keep[i]);
            }
            if (!targets.length) {
                this.log('All Workshop items are up to date.');
                return { updated: 0, failed: 0 };
            }

            this.busyText = `Downloading ${targets.length} Workshop item(s)`;
            this.log(`${this.busyText}...`);
            const res = await workshopDownload(GMOD_APPID, targets.map((t) => t.id), this.cachePath, {
                onLine: (line) => this.log(line),
                timeoutMs: 60 * 60 * 1000,
            });

            let updated = 0;
            let failed = 0;
            await sfs.mkdir(this.addonsPath);
            for (const item of targets) {
                const itemDir = path.join(res.contentDir, item.id);
                try {
                    if (!res.downloaded.has(item.id) || !fs.existsSync(itemDir)) {
                        throw new Error('SteamCMD did not download it.');
                    }
                    const files = await fsp.readdir(itemDir);
                    const gma = files.find((f) => f.toLowerCase().endsWith('.gma'));
                    if (!gma) {
                        throw new Error(`No .gma file in the download (found: ${files.join(', ') || 'nothing'}). Legacy .bin items are not supported.`);
                    }
                    //GMod only mounts folder addons (and its own Workshop downloads), so the .gma
                    //is extracted into garrysmod/addons/ws_<id>/ with Facepunch's gmad from the server install
                    const newName = `ws_${item.id}`;
                    const tmpOut = path.join(this.cachePath, 'extract', newName);
                    await fse.remove(tmpOut);
                    await extractGma(this.serverPath, path.join(itemDir, gma), tmpOut);
                    await fse.outputJson(path.join(tmpOut, 'addon.json'), {
                        title: detailsMap.get(item.id)?.title ?? item.title,
                        type: 'ServerContent',
                        workshopid: Number(item.id),
                        gmadmin: true,
                    }, { spaces: 2 });
                    if (item.fileName && item.fileName !== newName) {
                        await sfs.rm(path.join(this.addonsPath, item.fileName)).catch(() => { });
                    }
                    if (isRemotePath(this.addonsPath)) {
                        await sfs.copyInFromLocal(tmpOut, path.join(this.addonsPath, newName));
                        await fse.remove(tmpOut);
                    } else {
                        await fse.remove(path.join(this.addonsPath, newName));
                        await fse.move(tmpOut, path.join(this.addonsPath, newName));
                    }
                    const d = detailsMap.get(item.id);
                    item.fileName = newName;
                    item.downloadedAt = Date.now();
                    item.downloadedVersion = d?.timeUpdated;
                    item.sizeBytes = (await fsp.stat(path.join(itemDir, gma))).size;
                    if (d?.title) item.title = d.title;
                    if (d?.previewUrl) item.previewUrl = d.previewUrl;
                    item.lastError = undefined;
                    updated++;
                    this.log(`Installed ${item.title} (${item.id}) into addons/${newName}`);
                } catch (error) {
                    item.lastError = (error as Error).message;
                    failed++;
                    this.log(`Failed ${item.title} (${item.id}): ${item.lastError}`);
                }
            }
            if (!res.success && res.error) this.log(`SteamCMD: ${res.error}`);
            await this.save();
            return { updated, failed };
        } finally {
            this.isBusy = false;
            this.busyText = '';
        }
    }

    /**
     * Lua that makes players download the flagged items when they join
     */
    public getClientDownloadLua() {
        const lines = [
            '-- Generated by gmAdmin on every server start. Edit the list on the Workshop page instead.',
            'if not SERVER then return end',
        ];
        for (const item of this.data.items) {
            if (!item.clientDownload) continue;
            lines.push(`resource.AddWorkshop("${item.id}") -- ${item.title.replace(/[\r\n]/g, ' ')}`);
        }
        return lines.join('\n') + '\n';
    }

    /**
     * The Workshop items the host made mandatory for the game: put on the server's list (with whether players
     * download them, as the host set); ones no longer mandatory stay, and the owner can remove them again
     */
    public async applyMandatory(list: { id: string, ref: string, clientDownload: boolean }[]) {
        const wanted = new Map(list.map((m) => [m.ref, m]));
        let changed = false;
        for (const item of [...this.data.items]) {
            if (!item.required) continue;
            const m = wanted.get(item.id);
            if (!m) {
                delete item.required;
                changed = true;
            } else if (item.clientDownload !== m.clientDownload || item.required !== m.id) {
                item.clientDownload = m.clientDownload;
                item.required = m.id;
                changed = true;
            }
        }
        for (const m of list) {
            let item = this.data.items.find((i) => i.id === m.ref);
            if (!item) {
                try {
                    [item] = await this.addItems([m.ref], m.clientDownload, 'the host');
                } catch (error) {
                    console.warn(`Mandatory Workshop item ${m.ref}: ${(error as Error).message}`);
                    continue;
                }
            }
            if (item && (item.required !== m.id || item.clientDownload !== m.clientDownload)) {
                item.required = m.id;
                item.clientDownload = m.clientDownload;
                changed = true;
            }
        }
        if (changed) await this.save();
    }

    /**
     * Called by the GMod adapter right before the server starts
     */
    public async prepareForSpawn(ctx: SpawnContext) {
        //new items always download; the others only update when "Update on start" is on
        const missing = this.data.items.filter((i) => !i.fileName).map((i) => i.id);
        if ((this.data.autoUpdate ? this.data.items.length : missing.length) && !this.isBusy) {
            try {
                const res = await this.downloadItems(this.data.autoUpdate ? { onlyOutdated: true } : { ids: missing });
                if (res.updated) console.ok(`Updated ${res.updated} Workshop item(s) before starting.`);
                if (res.failed) console.warn(`${res.failed} Workshop item(s) failed to update, check the Workshop page.`);
            } catch (error) {
                console.warn(`Workshop update skipped: ${(error as Error).message}`);
            }
        }
        const luaPath = path.join(ctx.dataPath, 'garrysmod', 'addons', 'gmadmin', 'lua', 'autorun', 'server', 'gmadmin_workshop.lua');
        await sfs.writeFile(luaPath, this.getClientDownloadLua());
    }
}
