/**
 * gmAdmin Hub build: server (esbuild) + web page (vite) + game library, into ./dist-hub
 * Usage: npx tsx scripts/build/hub.ts
 * The game library is built from Pelican's egg repos: HUB_EGGS_SRC can point to a folder with
 * them already cloned, otherwise they are cloned into .cache/eggs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import esbuild from 'esbuild';
import { EGG_REPOS, buildEggLibrary } from './hub-eggs';

const root = process.cwd();
const dist = path.join(root, 'dist-hub');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

//Web page
console.log('Building the hub page...');
execSync(`npx vite build --config ${path.join(root, 'hub/web/vite.config.ts')}`, { cwd: root, stdio: 'inherit' });

//Server
console.log('Bundling the hub server...');
const licenseText = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8').trim();
const result = esbuild.buildSync({
    entryPoints: ['./hub/src/index.ts'],
    bundle: true,
    outfile: './dist-hub/index.js',
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    minifyWhitespace: true,
    charset: 'utf8',
    sourcemap: 'linked',
    banner: { js: `/*!\n * gmAdmin Hub - https://github.com/MightyX3N/gmAdmin\n *\n * ${licenseText.split('\n').join('\n * ')}\n */` },
    legalComments: 'none',
    logLevel: 'warning',
});
if (result.errors.length) process.exit(1);

//Game library
let eggsSrc = process.env.HUB_EGGS_SRC;
if (!eggsSrc) {
    eggsSrc = path.join(root, '.cache/eggs');
    fs.mkdirSync(eggsSrc, { recursive: true });
    for (const { repo } of EGG_REPOS) {
        const dir = path.join(eggsSrc, repo);
        if (fs.existsSync(dir)) {
            execSync('git pull -q --depth 1', { cwd: dir, stdio: 'inherit' });
        } else {
            execSync(`git clone -q --depth 1 https://github.com/pelican-eggs/${repo} ${dir}`, { stdio: 'inherit' });
        }
    }
}
const count = buildEggLibrary(path.resolve(eggsSrc), path.join(dist, 'eggs'));
console.log(`Game library: ${count} games`);

fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dist, 'LICENSE'));
fs.writeFileSync(path.join(dist, 'package.json'), JSON.stringify({ name: 'gmadmin-hub', private: true, type: 'commonjs' }, null, 2));

//Which build this is, shown in the hub (the commit comes from CI, or from git when built locally)
let commit = (process.env.HUB_COMMIT || '').trim();
if (!commit) {
    try { commit = execSync('git rev-parse HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { }
}
const hubPkg = JSON.parse(fs.readFileSync(path.join(root, 'hub', 'package.json'), 'utf8'));
const build = { version: hubPkg.version, commit: commit.slice(0, 7), builtAt: new Date().toISOString() };
fs.writeFileSync(path.join(dist, 'build.json'), JSON.stringify(build, null, 2));
console.log(`Hub built into dist-hub/ (${build.version}, ${build.commit || 'no commit'})`);
