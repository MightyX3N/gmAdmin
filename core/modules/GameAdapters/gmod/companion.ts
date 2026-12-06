import path from 'node:path';
import fse from 'fs-extra';
import type { SpawnContext } from '../types';
import consoleFactory from '@lib/console';
const console = consoleFactory('GmodCompanion');

export const COMPANION_ADDON_NAME = 'gmadmin';

/**
 * In-game texts (translated) the companion addon shows to players
 */
export const getGamePhrases = () => {
    const t = (key: string) => {
        try { return txCore.translator.t(key); } catch (error) { return key; }
    };
    const keys = [
        'nui_menu.misc.announcement_title',
        'nui_menu.misc.directmessage_title',
        'nui_warning.title',
        'nui_warning.warned_by',
        'nui_warning.stale_message',
        'nui_warning.dismiss_key',
        'nui_warning.instruction',
        'nui_menu.misc.menu_not_admin',
        'nui_menu.misc.menu_auth_failed',
        'nui_menu.misc.no_perms',
        'nui_menu.misc.not_enabled',
        'nui_menu.frozen.froze_player',
        'nui_menu.frozen.unfroze_player',
        'nui_menu.frozen.was_frozen',
    ];
    const out: Record<string, string> = {};
    for (const key of keys) out[key] = t(key);
    return out;
};


/**
 * The Source console only takes ~500 chars per line, so the event body goes in a file
 * the addon reads and deletes, and only `gmadmin_event <id>` goes through the console.
 */
let eventSeq = 0;
export const writeEventFile = (dataPath: string, eventType: string, data: object) => {
    eventSeq = (eventSeq + 1) % 1_000_000;
    const id = `${Date.now().toString(36)}${eventSeq.toString(36)}`;
    const dir = path.join(dataPath, 'garrysmod', 'data', 'gmadmin', 'events');
    fse.ensureDirSync(dir);
    fse.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ type: eventType, data: data ?? {} }));
    return id;
};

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
    await fse.remove(dest);
    await fse.copy(src, dest);
    console.verbose.log(`Companion addon installed to ${dest}`);
};

/**
 * Writes the file the addon reads on boot to know where gmAdmin is and how to authenticate.
 * garrysmod/data is only readable server-side, clients never see it.
 */
export const writeRuntimeFile = async (ctx: SpawnContext) => {
    const dest = path.join(ctx.dataPath, 'garrysmod', 'data', 'gmadmin', 'runtime.json');
    await fse.outputJson(dest, {
        host: ctx.gmAdminEndpoint,
        token: ctx.luaComToken,
        version: ctx.gmAdminVersion,
        mutex: ctx.mutex,
        features: ctx.gameFeatures,
        phrases: getGamePhrases(),
        writtenAt: Date.now(),
    });
    //Old event files from the last run
    await fse.emptyDir(path.join(ctx.dataPath, 'garrysmod', 'data', 'gmadmin', 'events'));
};
