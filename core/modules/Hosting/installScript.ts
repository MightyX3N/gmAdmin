/**
 * Changes to game install scripts before Wings runs them.
 *
 * SteamCMD: on a fresh SteamCMD the first `app_update` often ends with
 * "ERROR! Failed to install app '<id>' (Missing configuration)" and works when it is simply run again
 * (it is still syncing the app's info). Eggs run it once and carry on either way. Every SteamCMD line that
 * runs app_update is wrapped so it is tried up to 3 times (until SteamCMD says "Success! App"), with an app
 * info sync before the last try; if it still didn't work the install stops there and is marked failed.
 */
const STEAMCMD_LINE = /steamcmd(\.sh)?\b[^\n]*\+app_update/;

/** One command, joined with the lines it continues on (ending in \) */
const splitLogicalLines = (script: string) => {
    const out: string[] = [];
    let cur = '';
    for (const line of script.split('\n')) {
        cur = cur ? `${cur}\n${line}` : line;
        if (!/\\\s*$/.test(line)) {
            out.push(cur);
            cur = '';
        }
    }
    if (cur) out.push(cur);
    return out;
};

export const withSteamcmdRetry = (script: string) => {
    if (!script || !STEAMCMD_LINE.test(script)) return script;
    let n = 0;
    const lines = splitLogicalLines(script.replace(/\r\n/g, '\n')).map((line) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('#') || !STEAMCMD_LINE.test(line)) return line;
        n++;
        const indent = line.slice(0, line.length - trimmed.length);
        //the steamcmd program as the line calls it (./steamcmd.sh, steamcmd, /path/steamcmd.sh...)
        const bin = /(\S*steamcmd(?:\.sh)?)\b/.exec(trimmed)?.[1] ?? './steamcmd.sh';
        const fn = `__gmadmin_steamcmd_${n}`;
        const log = `/tmp/gmadmin-steamcmd-${n}.log`;
        return [
            `${indent}${fn}() {`,
            line,
            `${indent}}`,
            `${indent}for __gm_try in 1 2 3; do`,
            `${indent}    ${fn} 2>&1 | tee ${log}`,
            `${indent}    grep -q "Success! App" ${log} && break`,
            `${indent}    if [ "$__gm_try" = 3 ]; then`,
            //the egg would carry on and the install would look fine without the game: stop here, so it shows as failed
            `${indent}        echo "[gmAdmin] SteamCMD could not install the game after 3 tries. The output above shows why."`,
            `${indent}        exit 1`,
            `${indent}    fi`,
            `${indent}    echo "[gmAdmin] SteamCMD could not install the game (try $__gm_try of 3), trying again..."`,
            `${indent}    [ "$__gm_try" = 2 ] && ${bin} +login anonymous +app_info_update 1 +quit >/dev/null 2>&1`,
            `${indent}    sleep 3`,
            `${indent}done`,
        ].join('\n');
    });
    return lines.join('\n');
};
