import path from 'node:path';
import fse from 'fs-extra';
import { sfs, isRemotePath } from '@modules/Hosting/serverFs';
import type { SpawnContext } from '../types';
import consoleFactory from '@lib/console';
import localeMap from '@shared/localeMap';
const console = consoleFactory('GmodCompanion');

export const COMPANION_ADDON_NAME = 'gmadmin';

/**
 * English texts that only made sense in FiveM, reworded for Garry's Mod.
 * Only used when the panel's language is English (translations keep their own text).
 */
const gmodEnglishOverrides: Record<string, string> = {
    'nui_menu.page_main.vehicle.spawn.label': 'Spawn a vehicle by its name in the spawn menu',
    'nui_menu.page_main.vehicle.spawn.dialog_desc': 'Enter the name of the vehicle you want to spawn, as shown in the spawn menu.',
    'nui_menu.page_main.vehicle.spawn.dialog_error': 'There is no vehicle called \'%{modelName}\'.',
    'nui_menu.page_main.vehicle.delete.label': 'Deletes the vehicle you are in, or the one you are looking at',
    'nui_menu.page_main.heal.myself.label': 'Will heal yourself to your maximum health',
    'nui_menu.page_main.clear_area.dialog_desc': 'Enter the radius in meters (0-300). Props, vehicles, NPCs and items spawned by players in that radius are removed, map entities are kept.',
    'nui_menu.page_main.player_ids.label': 'Toggle showing the ID and name above the heads of nearby players',
};

/**
 * In-game texts (translated) for the companion addon: the menu and the warning screen
 */
export const getGamePhrases = () => {
    const t = (key: string) => {
        try { return txCore.translator.t(key); } catch (error) { return key; }
    };
    const keys: string[] = [];
    const walk = (obj: Record<string, any>, prefix: string) => {
        for (const [k, v] of Object.entries(obj)) {
            if (typeof v === 'string') keys.push(prefix + k);
            else if (v && typeof v === 'object') walk(v, `${prefix}${k}.`);
        }
    };
    walk({ nui_menu: localeMap.en.nui_menu, nui_warning: localeMap.en.nui_warning }, '');
    const isEnglish = (txConfig.general.language ?? 'en') === 'en';
    const out: Record<string, string> = {};
    for (const key of keys) {
        const text = isEnglish && gmodEnglishOverrides[key] ? gmodEnglishOverrides[key] : t(key);
        out[key] = text.replace(/txAdmin/g, 'gmAdmin');
    }
    return out;
};


/**
 * The Source console only takes ~500 chars per line, so the event body goes in a file
 * the addon reads and deletes, and only `gmadmin_event <id>` goes through the console.
 */
let eventSeq = 0;
const nextEventId = () => {
    eventSeq = (eventSeq + 1) % 1_000_000;
    return `${Date.now().toString(36)}${eventSeq.toString(36)}`;
};
export const writeEventFile = (dataPath: string, eventType: string, data: object) => {
    const id = nextEventId();
    const dir = path.join(dataPath, 'garrysmod', 'data', 'gmadmin', 'events');
    fse.ensureDirSync(dir);
    fse.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ type: eventType, data: data ?? {} }));
    return id;
};
/** The same for a server on a node on another machine (written through its node) */
export const writeEventFileRemote = async (dataPath: string, eventType: string, data: object) => {
    const id = nextEventId();
    const file = path.join(dataPath, 'garrysmod', 'data', 'gmadmin', 'events', `${id}.json`);
    await sfs.writeFile(file, JSON.stringify({ type: eventType, data: data ?? {} }));
    return id;
};
export { isRemotePath };

/**
 * Copies the gmAdmin companion addon (lua that talks to the panel) into garrysmod/addons.
 * It is replaced on every start, so it always matches the panel version.
 */
export const installCompanionAddon = async (ctx: SpawnContext) => {
    const src = path.join(ctx.installPath, 'gmod', COMPANION_ADDON_NAME);
    const dest = path.join(ctx.dataPath, 'garrysmod', 'addons', COMPANION_ADDON_NAME);
    if (!await fse.pathExists(src)) {
        throw new Error(`The companion addon is missing from the gmAdmin install (${src}).`);
    }
    await sfs.copyInFromLocal(src, dest);
    console.verbose.log(`Companion addon installed to ${dest}`);
};

/**
 * Writes the file the addon reads on boot to know where gmAdmin is and how to authenticate.
 * garrysmod/data is only readable server-side, clients never see it.
 */
export const writeRuntimeFile = async (ctx: SpawnContext) => {
    const dest = path.join(ctx.dataPath, 'garrysmod', 'data', 'gmadmin', 'runtime.json');
    await sfs.writeFile(dest, JSON.stringify({
        host: ctx.gmAdminEndpoint,
        token: ctx.luaComToken,
        version: ctx.gmAdminVersion,
        mutex: ctx.mutex,
        features: ctx.gameFeatures,
        phrases: getGamePhrases(),
        //for the in-game "Add Admin" form, same list as the web panel
        adminPermissions: Object.entries(txCore.adminStore.registeredPermissions as Record<string, string>)
            .map(([key, label]) => ({ key, label })),
        writtenAt: Date.now(),
    }, null, 2));
    //Old event files from the last run
    await sfs.emptyDir(path.join(ctx.dataPath, 'garrysmod', 'data', 'gmadmin', 'events'));
};
