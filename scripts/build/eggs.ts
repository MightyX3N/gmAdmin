/**
 * Builds gmAdmin's game library from Pelican's egg collections (MIT):
 * copies every egg, reads the minimum RAM/storage from the README next to it (when it states one),
 * and writes index.json plus the collections' licence files.
 *
 * Usage: tsx scripts/build/eggs.ts <dir with the cloned repos> <out dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

export const EGG_REPOS: { repo: string, category: string }[] = [
    { repo: 'games-steamcmd', category: 'Steam games' },
    { repo: 'games-standalone', category: 'Games' },
    { repo: 'minecraft', category: 'Minecraft' },
];

const toMb = (num: string, unit: string) => {
    const n = Number(num);
    const u = unit.toLowerCase();
    return Math.round(u.startsWith('g') ? n * 1024 : n);
};

/** Minimums from a README: "| RAM | 2048 MiB | ..." tables (first column is the minimum) or plain sentences */
const readRequirements = (readme: string) => {
    const out: { memory?: number, disk?: number } = {};
    const tableRow = (labels: string) => {
        const m = readme.match(new RegExp(`^\\|\\s*(?:${labels})\\s*\\|\\s*(?:min(?:imum)?\\.?\\s*)?(\\d+(?:\\.\\d+)?)\\s?(GB|MB|GiB|MiB|G|M)\\b`, 'im'));
        return m ? toMb(m[1], m[2]) : undefined;
    };
    out.memory = tableRow('RAM|Memory');
    out.disk = tableRow('Storage|Disk|Disk space');
    if (!out.memory) {
        const m = readme.match(/(?:minimum|at least|requires?)[^.\n|]{0,50}?(\d+(?:\.\d+)?)\s?(GB|MB|GiB|MiB)\b[^.\n|]{0,30}?\b(?:RAM|memory)\b/i);
        if (m) out.memory = toMb(m[1], m[2]);
    }
    if (!out.disk) {
        const m = readme.match(/(?:minimum|at least|requires?)[^.\n|]{0,50}?(\d+(?:\.\d+)?)\s?(GB|MB|GiB|MiB)\b[^.\n|]{0,30}?\b(?:storage|disk)\b/i);
        if (m) out.disk = toMb(m[1], m[2]);
    }
    //ignore nonsense
    if (out.memory !== undefined && (out.memory < 64 || out.memory > 262144)) delete out.memory;
    if (out.disk !== undefined && (out.disk < 10 || out.disk > 2_000_000)) delete out.disk;
    return out;
};

const findReadme = (eggDir: string, repoDir: string) => {
    let dir = eggDir;
    while (dir.startsWith(repoDir) && dir !== repoDir) {
        const p = path.join(dir, 'README.md');
        if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
        dir = path.dirname(dir);
    }
    return '';
};

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
    //the Pelican egg before an old Pterodactyl copy of it in the same folder (that one can be outdated, like Velocity's
    //that still downloads from an API PaperMC turned off); then json before yaml, so the json copy of an egg wins
    .sort((a, b) => Number(/pterodactyl/i.test(a.name)) - Number(/pterodactyl/i.test(b.name))
        || Number(/\.ya?ml$/i.test(a.name)) - Number(/\.ya?ml$/i.test(b.name)))
    .flatMap((d) => {
    if (d.name.startsWith('.')) return [];
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return walk(p);
    return /^egg-.*\.(json|ya?ml)$/i.test(d.name) ? [p] : [];
});

export const buildEggLibrary = (srcDir: string, outDir: string) => {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    const index: any[] = [];
    const seen = new Set<string>();
    for (const { repo, category } of EGG_REPOS) {
        const repoDir = path.join(srcDir, repo);
        if (!fs.existsSync(repoDir)) {
            console.warn(`[eggs] missing ${repoDir}, skipped`);
            continue;
        }
        fs.mkdirSync(path.join(outDir, 'licenses'), { recursive: true });
        const license = ['LICENSE', 'LICENSE.md'].map((f) => path.join(repoDir, f)).find((f) => fs.existsSync(f));
        if (license) fs.copyFileSync(license, path.join(outDir, 'licenses', `${repo}.txt`));
        for (const file of walk(repoDir)) {
            let data: any;
            const raw = fs.readFileSync(file, 'utf8');
            try {
                data = file.endsWith('.json') ? JSON.parse(raw) : yaml.load(raw);
            } catch {
                continue;
            }
            if (!data?.name || !/^(PTDL|PLCN)_v\d$/.test(String(data.meta?.version ?? ''))) continue;
            //the same egg in two formats (json + yaml) in one folder: keep one
            const key = data.uuid ?? `${repo}/${data.name}`;
            const dirKey = `${path.dirname(file)}|${String(data.name).toLowerCase()}`;
            if (seen.has(key) || seen.has(dirKey)) continue;
            seen.add(key);
            seen.add(dirKey);
            const rel = path.relative(srcDir, file).split(path.sep).join('/');
            fs.mkdirSync(path.dirname(path.join(outDir, rel)), { recursive: true });
            fs.copyFileSync(file, path.join(outDir, rel));
            const req = readRequirements(findReadme(path.dirname(file), repoDir));
            index.push({
                file: rel,
                name: String(data.name),
                category,
                description: String(data.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
                uuid: String(data.uuid ?? key),
                minMemory: req.memory,
                minDisk: req.disk,
                source: `pelican-eggs/${repo}`,
            });
        }
    }
    index.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index));
    return index.length;
};

if (process.argv[1]?.endsWith('eggs.ts')) {
    const [src, out] = process.argv.slice(2);
    if (!src || !out) {
        console.error('Usage: tsx scripts/build/eggs.ts <repos dir> <out dir>');
        process.exit(1);
    }
    console.log(`[eggs] ${buildEggLibrary(path.resolve(src), path.resolve(out))} games`);
}
