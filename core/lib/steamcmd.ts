import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import consoleFactory from '@lib/console';
import { txHostConfig } from '@core/globalData';
const console = consoleFactory('SteamCMD');


/**
 * Finds the steamcmd launcher.
 * Order: GMADMIN_STEAMCMD / TXHOST_STEAMCMD env, the Docker image path, PATH.
 */
export const findSteamCmd = () => {
    const candidates = [
        process.env.TXHOST_STEAMCMD,
        '/opt/steamcmd/steamcmd.sh',
        path.join(txHostConfig.dataPath, 'steamcmd', 'steamcmd.sh'),
    ].filter(Boolean) as string[];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
    }
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        for (const name of ['steamcmd', 'steamcmd.sh']) {
            const full = path.join(dir, name);
            if (fs.existsSync(full)) return full;
        }
    }
    return null;
};


export type SteamCmdResult = {
    success: boolean;
    exitCode: number | null;
    output: string;
    error?: string;
};

type RunOptions = {
    onLine?: (line: string) => void;
    timeoutMs?: number;
};


/**
 * Runs steamcmd with the given +commands (+quit is added).
 * SteamCMD fails the first run on a fresh install sometimes ("Missing configuration"),
 * so callers retry once when that happens.
 */
export const runSteamCmd = (commands: string[], opts: RunOptions = {}) => {
    return new Promise<SteamCmdResult>((resolve) => {
        const bin = findSteamCmd();
        if (!bin) {
            return resolve({
                success: false,
                exitCode: null,
                output: '',
                error: 'SteamCMD was not found. In Docker it is installed at /opt/steamcmd, otherwise set GMADMIN_STEAMCMD to the steamcmd.sh path.',
            });
        }

        const args = [...commands, '+quit'];
        console.verbose.log(`Running steamcmd ${args.join(' ').replace(/\+login \S+ \S+/, '+login *** ***')}`);
        const child = spawn(bin, args, {
            cwd: path.dirname(bin),
            env: { ...process.env, HOME: process.env.HOME ?? path.dirname(bin) },
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let output = '';
        let pending = '';
        const onData = (data: Buffer) => {
            const text = data.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '');
            output += text;
            if (output.length > 500_000) output = output.slice(-250_000);
            pending += text;
            const parts = pending.split(/\r?\n|\r/);
            pending = parts.pop() ?? '';
            for (const line of parts) {
                if (line.trim().length) opts.onLine?.(line.trim());
            }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);

        const timer = opts.timeoutMs
            ? setTimeout(() => {
                child.kill('SIGKILL');
            }, opts.timeoutMs)
            : undefined;

        child.on('error', (error) => {
            if (timer) clearTimeout(timer);
            resolve({ success: false, exitCode: null, output, error: error.message });
        });
        child.on('close', (code) => {
            if (timer) clearTimeout(timer);
            if (pending.trim().length) opts.onLine?.(pending.trim());
            const failedLine = output.split(/\r?\n/).find((l) => /^ERROR!|^Error!|failed \(/i.test(l.trim()));
            const success = code === 0 && !failedLine;
            resolve({
                success,
                exitCode: code,
                output,
                error: success ? undefined : (failedLine?.trim() ?? `steamcmd exited with code ${code}`),
            });
        });
    });
};


/**
 * Runs the commands, retrying once on the known first-run hiccups
 */
export const runSteamCmdWithRetry = async (commands: string[], opts: RunOptions = {}) => {
    const first = await runSteamCmd(commands, opts);
    if (first.success) return first;
    const retryable = /Missing configuration|No subscription|Timeout|Failed to init SDL|0x6|0x202|0x402/i;
    if (first.error && retryable.test(first.output + first.error)) {
        opts.onLine?.('SteamCMD failed with a known first-run error, retrying once...');
        return await runSteamCmd(commands, opts);
    }
    return first;
};


/**
 * Installs or updates a Steam app (eg. 4020 for the GMod server, 232330 for CS:S content)
 */
export const steamAppUpdate = async (appId: number, installDir: string, opts: RunOptions & { validate?: boolean, beta?: string } = {}) => {
    const cmd = [
        '+force_install_dir', installDir,
        '+login', 'anonymous',
        '+app_update', String(appId),
    ];
    if (opts.beta) cmd.push('-beta', opts.beta);
    if (opts.validate) cmd.push('validate');
    const res = await runSteamCmdWithRetry(cmd, opts);
    if (res.success && !/Success! App '\d+' (fully installed|already up to date)/.test(res.output)) {
        return { ...res, success: false, error: res.error ?? 'SteamCMD did not report a successful install.' };
    }
    return res;
};


/**
 * Downloads Workshop items into <cacheDir>/steamapps/workshop/content/<appId>/<id>
 */
export const workshopDownload = async (appId: number, ids: string[], cacheDir: string, opts: RunOptions = {}) => {
    const cmd = ['+force_install_dir', cacheDir, '+login', 'anonymous'];
    for (const id of ids) {
        cmd.push('+workshop_download_item', String(appId), id, 'validate');
    }
    const res = await runSteamCmdWithRetry(cmd, opts);
    const downloaded = new Set<string>();
    for (const match of res.output.matchAll(/Success\. Downloaded item (\d+)/g)) {
        downloaded.add(match[1]);
    }
    return {
        ...res,
        downloaded,
        contentDir: path.join(cacheDir, 'steamapps', 'workshop', 'content', String(appId)),
    };
};
