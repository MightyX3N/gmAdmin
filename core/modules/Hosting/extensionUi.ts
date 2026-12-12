/**
 * Pages extensions add to other parts of gmAdmin (api.ui.register): a link to the extension's page in Host area, on
 * an app, or on a pool. The page itself is one of the extension's page files, opened like its server pages.
 */
export type UiEntry = { where: 'host' | 'app' | 'pool', id: string, label: string, from: string };
const entries = new Map<string, UiEntry>();
export const registerUi = (e: UiEntry) => {
    const key = `${e.from}:${e.where}:${e.id}`;
    entries.set(key, e);
    return () => entries.delete(key);
};
export const uiEntries = (where?: UiEntry['where']) => [...entries.values()].filter((e) => !where || e.where === where);
