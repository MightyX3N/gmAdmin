/**
 * gmAdmin build: panel (vite) + core (esbuild bundle) + static files, into ./dist
 * Usage: npx tsx scripts/build/gmadmin.ts [--skip-panel]
 * The version comes from GMADMIN_VERSION or the root package.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import esbuild from 'esbuild';

const root = process.cwd();
const dist = path.join(root, 'dist');
const skipPanel = process.argv.includes('--skip-panel');
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = (process.env.GMADMIN_VERSION || rootPkg.version).replace(/^v/, '');
console.log(`Building gmAdmin v${version}`);

//Clean, but keep the panel if it is not being rebuilt
if (fs.existsSync(dist)) {
    for (const entry of fs.readdirSync(dist)) {
        if (skipPanel && entry === 'panel') continue;
        fs.rmSync(path.join(dist, entry), { recursive: true, force: true });
    }
}
fs.mkdirSync(dist, { recursive: true });

//Panel
if (!skipPanel) {
    console.log('Building panel...');
    if (!fs.existsSync(path.join(root, '.env'))) fs.writeFileSync(path.join(root, '.env'), '');
    execSync('npx vite build', { cwd: path.join(root, 'panel'), stdio: 'inherit' });
}

//Core
console.log('Bundling core...');
const licenseText = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8').trim();
const banner = `/*!\n * gmAdmin v${version} - https://github.com/MightyX3N/gmAdmin\n * Based on txAdmin by André Tabarra (https://github.com/tabarra/txAdmin)\n *\n * ${licenseText.split('\n').join('\n * ')}\n */`;
const result = esbuild.buildSync({
    entryPoints: ['./core'],
    bundle: true,
    outfile: './dist/core/index.js',
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    minifyWhitespace: true,
    charset: 'utf8',
    sourcemap: 'linked',
    define: { TX_PRERELEASE_EXPIRATION: '"0"' },
    banner: { js: banner },
    legalComments: 'none',
    logLevel: 'warning',
});
if (result.errors.length) {
    console.error(`Core bundle failed with ${result.errors.length} errors.`);
    process.exit(1);
}

//Static files
const copy = (src: string, dest = src) => {
    const from = path.join(root, src);
    if (!fs.existsSync(from)) return;
    fs.cpSync(from, path.join(dist, dest), { recursive: true });
};
copy('web');
copy('gmod');
copy('recipes');
copy('plugins');
copy('docs');
copy('locale');
copy('README.md');
copy('scripts/hub-runtime', 'hub-runtime');
copy('LICENSE');
fs.writeFileSync(path.join(dist, 'package.json'), JSON.stringify({
    name: 'gmadmin',
    version,
    type: 'commonjs',
    private: true,
}, null, 2));
//Stamp the version into the companion addon
const addonInfo = path.join(dist, 'gmod', 'gmadmin', 'lua', 'gmadmin', 'sh_version.lua');
fs.writeFileSync(addonInfo, `GMADMIN = GMADMIN or {}\nGMADMIN.AddonVersion = "${version}"\n`);
console.log('Done: ./dist');
