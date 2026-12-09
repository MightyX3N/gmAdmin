import fs from 'node:fs';
import path from 'node:path';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import { installDir } from '@routes/gmadmin/agentInstall';

/**
 * "Check for updates" (Host area → Settings): is there a newer gmAdmin image than this one, what's new in it,
 * and updating it from the panel (the root helper in the container runs the update: scripts/docker/agent-installer.js).
 *
 * The image is built by the repository's publish workflow on every push to main (the `latest` tag), so "newer" is the
 * last commit that workflow built, compared with the commit this build was made from (build.json).
 */

type Build = { version: string, commit: string, builtAt: string };
const readBuild = (): Build => {
    try {
        return JSON.parse(fs.readFileSync(path.join(txEnv.txaPath, 'build.json'), 'utf8'));
    } catch {
        return { version: txEnv.txaVersion, commit: '', builtAt: '' };
    }
};
/** owner/repo, from the build's package.json */
const repoOf = () => {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(txEnv.txaPath, 'package.json'), 'utf8'));
        const m = /github\.com\/([^/]+)\/([^/#?]+)/.exec(String(pkg.homepage ?? pkg.repository?.url ?? ''));
        return m ? `${m[1]}/${m[2].replace(/\.git$/, '')}` : null;
    } catch {
        return null;
    }
};
const gh = async <T>(p: string) => {
    try {
        return await got(`https://api.github.com/repos/${p}`, {
            headers: { 'User-Agent': 'gmAdmin', Accept: 'application/vnd.github+json' },
            timeout: { request: 15_000 },
        }).json<T>();
    } catch (error: any) {
        //GitHub answers 60 questions an hour per address without an account
        if (error?.response?.statusCode === 403 && error.response.headers?.['x-ratelimit-remaining'] === '0') {
            const reset = Number(error.response.headers['x-ratelimit-reset']) * 1000;
            const at = reset ? new Date(reset).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : 'a while';
            throw new Error(`GitHub doesn't answer this address for now (too many checks). Try again after ${at}.`);
        }
        throw error;
    }
};

const readJson = <T>(name: string): T | null => {
    try {
        return JSON.parse(fs.readFileSync(path.join(installDir(), name), 'utf8')) as T;
    } catch {
        return null;
    }
};
type Probe = { how: 'command' | 'compose' | 'none', dir?: string, why?: string, at: number };
type UpdateStatus = { state: 'running' | 'done' | 'failed', from?: string, error?: string, at: number };

/** Asks the helper to look again at how gmAdmin can be updated (the answer lands in update-probe.json) */
const requestProbe = () => {
    const dir = installDir();
    if (!dir || !fs.existsSync(dir)) return false;
    try {
        fs.writeFileSync(path.join(dir, 'update-probe-request'), String(Date.now()));
        return true;
    } catch {
        return false;
    }
};
const waitFor = async <T>(read: () => T | null, ok: (v: T) => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const v = read();
        if (v && ok(v)) return v;
        await new Promise((r) => setTimeout(r, 500));
    }
    return read();
};

export type UpdateCheck = {
    current: { commit: string, date: string | null },
    latest: { commit: string, date: string | null } | null,
    state: 'current' | 'newer' | 'unknown',
    why?: string,
    changes: string[],
    more: number,
    compareUrl: string | null,
    how: Probe['how'],
    howWhy?: string,
    dir?: string,
    update: UpdateStatus | null,
};

export const checkForUpdates = async (): Promise<UpdateCheck> => {
    const build = readBuild();
    const repo = repoOf();
    //how it can be updated (the helper checks the machine)
    const asked = Date.now();
    let probe: Probe | null = null;
    if (requestProbe()) probe = await waitFor(() => readJson<Probe>('update-probe.json'), (p) => p.at >= asked - 1000, 20_000);
    const how = probe && probe.at >= asked - 1000 ? probe : { how: 'none' as const, why: 'gmAdmin can\'t reach Docker from its container.', at: 0 };
    const base = {
        current: { commit: build.commit, date: build.builtAt || null },
        changes: [] as string[], more: 0, compareUrl: null as string | null,
        how: how.how, howWhy: how.why, dir: how.dir, update: readJson<UpdateStatus>('update.json'),
    };
    if (!repo) return { ...base, latest: null, state: 'unknown', why: 'This build doesn\'t say where it comes from.' };

    const runs = await gh<any>(`${repo}/actions/workflows/publish.yml/runs?branch=main&status=success&per_page=1`);
    const run = runs?.workflow_runs?.[0];
    if (!run?.head_sha) return { ...base, latest: null, state: 'unknown', why: 'No published version was found on GitHub.' };
    const latest = { commit: String(run.head_sha).slice(0, 7), date: run.head_commit?.timestamp ?? run.updated_at ?? null };
    if (!build.commit) return { ...base, latest, state: 'unknown', why: 'This build doesn\'t say which version it is (it was built by hand).' };
    if (String(run.head_sha).startsWith(build.commit)) return { ...base, latest, state: 'current' };

    const cmp = await gh<any>(`${repo}/compare/${build.commit}...${run.head_sha}`);
    //this build is newer than the published one (or the same): nothing to update to
    if (cmp?.status === 'behind' || cmp?.status === 'identical' || !cmp?.ahead_by) return { ...base, latest, state: 'current' };
    const commits = (cmp.commits ?? []) as any[];
    const changes = commits.map((c) => String(c.commit?.message ?? '').split('\n')[0].trim()).filter(Boolean).reverse();
    const fromDate = commits.length ? (await gh<any>(`${repo}/commits/${build.commit}`).catch(() => null))?.commit?.committer?.date ?? null : null;
    return {
        ...base,
        current: { commit: build.commit, date: fromDate ?? base.current.date },
        latest, state: 'newer',
        changes: changes.slice(0, 8), more: Math.max(0, Number(cmp.ahead_by) - 8),
        compareUrl: cmp.html_url ?? null,
    };
};

/** Update now: the helper starts the update on the machine; gmAdmin goes away and comes back */
export const startUpdate = () => {
    const dir = installDir();
    if (!dir || !fs.existsSync(dir)) throw new Error('gmAdmin can\'t reach Docker from its container, so update it on the machine.');
    const st = readJson<UpdateStatus>('update.json');
    if (st?.state === 'running' && Date.now() - st.at < 10 * 60_000) throw new Error('An update is already running.');
    fs.writeFileSync(path.join(dir, 'update-request'), String(Date.now()));
};

export const updateStatus = () => ({ update: readJson<UpdateStatus>('update.json'), current: readBuild().commit });
