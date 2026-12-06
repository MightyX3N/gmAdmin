/**
 * Reads `name value` / `name "value"` lines from a Source cfg file.
 * Only used to show warnings, srcds itself is the one that runs the file.
 */
export const readServerCfgVars = (raw: string) => {
    const vars: Record<string, string> = {};
    for (const rawLine of raw.split(/\r?\n/)) {
        const line = rawLine.replace(/\/\/.*$/, '').trim();
        if (!line.length) continue;
        const match = /^([A-Za-z0-9_+\-]+)\s+(?:"([^"]*)"|(\S+))/.exec(line);
        if (!match) continue;
        vars[match[1].toLowerCase()] = match[2] ?? match[3] ?? '';
    }
    return vars;
};
