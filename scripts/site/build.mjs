/**
 * gmAdmin's own website (GitHub Pages): the home page, Install & docs, every file in docs/ as a page,
 * and install.sh + docker-compose.yml so the install command can come from the site.
 * Run: node scripts/site/build.mjs [outDir]   (default: _site)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { gfmHeadingId } from 'marked-gfm-heading-id';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '_site'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
//https://github.com/MightyX3N/gmAdmin, from package.json
const repoUrl = (pkg.homepage || pkg.repository?.url || '').replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/$/, '');
const [, owner, repo] = new URL(repoUrl).pathname.split('/');
const siteUrl = `https://${owner.toLowerCase()}.github.io/${repo}`;
const installCmd = `curl -fsSL ${siteUrl}/install.sh | sudo bash`;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const icon = (paths, size = 22) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#93c5fd" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
    gamepad: '<path d="M6 12h4M8 10v4"/><circle cx="15" cy="13" r=".8"/><circle cx="18" cy="11" r=".8"/><rect x="2" y="6" width="20" height="12" rx="6"/>',
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
    users: '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="M16 4a4 4 0 0 1 0 8M22 21c0-3-1.5-5-4-5.7"/>',
};

/** A whole page. base: the way back to the site's top ('' or '../') */
const page = ({ title, description, base, active, body }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="${base}style.css">
</head>
<body>
<div class="page">
<header class="top">
<a href="${base}./" class="brand" aria-label="gmAdmin home"><span>gm</span>Admin</a>
<div style="flex:1"></div>
<nav class="sm" aria-label="Site">
<a href="${base}./"${active === 'home' ? ' aria-current="page"' : ''}>Features</a>
<a href="${base}docs/"${active === 'docs' ? ' aria-current="page"' : ''}>Docs</a>
<a href="${repoUrl}">GitHub</a>
</nav>
<a href="${base}docs/" class="btn btn-p">Install</a>
</header>
<main>
${body}
</main>
<footer class="foot xs mut">
<span>gmAdmin · MIT licence · a fork of txAdmin</span><span style="flex:1"></span><a href="${repoUrl}">GitHub</a><a href="${base}docs/">Docs</a>
</footer>
</div>
${body.includes('data-copy') ? `<script>
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const text = document.getElementById(b.dataset.copy).textContent;
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Select it and copy'; }
    setTimeout(() => { b.textContent = 'Copy'; }, 2000);
}));
</script>` : ''}
</body>
</html>
`;

//MARK: Home
const col = (title, items, ic) => `<article class="card" style="display:flex;flex-direction:column;gap:10px;padding:22px"><div style="display:flex;gap:10px;align-items:center">${icon(ICONS[ic])}<h2 style="font-size:18px;margin:0">${title}</h2></div><ul class="sm" style="margin:0;padding-left:18px;color:#d4d4d8">${items.map((t) => `<li style="padding:4px 0">${t}</li>`).join('')}</ul></article>`;
const hasShot = fs.existsSync(path.join(root, 'site/assets/panel.png'));
const home = page({
    title: 'gmAdmin: game servers and your home server, in one panel',
    description: 'gmAdmin runs game servers, home-server apps with network folders, and can host other people too. Free and open source.',
    base: '',
    active: 'home',
    body: `<section class="wrap" style="max-width:1100px;padding-top:72px;padding-bottom:40px;display:flex;flex-direction:column;gap:18px">
<h1 style="margin:0;font-size:clamp(34px,5vw,52px);line-height:1.08;max-width:820px">Game servers and your home server, in one panel.</h1>
<p style="margin:0;font-size:18px;color:#d4d4d8;max-width:680px">gmAdmin runs game servers for you and your friends, apps like Jellyfin with network folders for the big files, and can host other people too: pools, credits and a website of your own. One command on a Debian or Ubuntu machine.</p>
<div class="cmd"><code id="install-cmd">${esc(installCmd)}</code><button class="btn btn-p" type="button" data-copy="install-cmd">Copy</button></div>
<span class="xs mut">Free and open source. Read the script first: <a href="install.sh" class="link">install.sh</a></span>
</section>
<section class="wrap" style="max-width:1100px;padding-bottom:40px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:16px">
${col('Game servers', ['Any game from a library of hundreds (Pterodactyl and Pelican eggs)', 'A live console, players, bans, an allowlist and admins in the game', 'Garry\'s Mod: an in-game admin menu, the Workshop, addons', 'Minecraft: plugins and mods from Modrinth', 'Recipes: a game set up a certain way, in one click, with your shared folders (a modpack, maps) read-only', 'Friends join from anywhere through playit.gg or port forwarding, by a name on your domain'], 'gamepad')}
${col('Your home server', ['Apps in one click from the Runtipi and CasaOS stores, or your own docker-compose.yml', 'Ready-made setups like Jellyfin with your media', 'Network folders for the big files (a NAS, a PC or a server)', 'Nightly backups to a network folder, updates you can undo', 'Each app on your home network like any device', 'Apps reachable from anywhere through playit.gg too'], 'home')}
${col('Hosting other people', ['Upgrade tiers or per-unit pricing, credits, node classes', 'Ko-fi payments become credits', 'Your own website: pages, pricing, sign-up', 'More machines join with one command', 'Accounts share their servers with others'], 'users')}
</section>
${hasShot ? `<section class="wrap" style="max-width:1100px;padding-bottom:64px"><img class="shot" src="assets/panel.png" width="2180" height="670" alt="gmAdmin's panel: the home page with game servers"></section>` : ''}`,
});

//MARK: Docs
//the docs, from docs/: their title is their first heading
const docFiles = fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).sort();
const docTitle = (file) => (fs.readFileSync(path.join(root, 'docs', file), 'utf8').match(/^#\s+(.+)$/m)?.[1] ?? file).replace(/[`*]/g, '');
const docLink = (file, hash = '') => `${file.replace(/\.md$/, '.html')}${hash}`;
const CARDS = [
    ['Servers, nodes and hosting', 'Machines, node classes, pricing and accounts', 'hosting.md'],
    ['Apps and network folders', 'Stores, network folders, backups, addresses', 'apps.md'],
    ['Moving from ZeroOS', 'Take over your apps where they are', 'apps.md', '#moving-from-zeroos'],
    ['Recipes', 'A game set up a certain way', 'recipe.md'],
    ['Extensions', 'Add features to gmAdmin itself', 'plugins.md'],
    ['Command line', 'status, doctor, update, revert', 'apps.md', '#the-command-line'],
];
for (const [, , f] of CARDS) if (!docFiles.includes(f)) throw new Error(`docs/${f} is missing`);
const others = docFiles.filter((f) => !CARDS.some((c) => c[2] === f));
const docsIndex = page({
    title: 'Install gmAdmin · Docs',
    description: 'Install gmAdmin with one command on Debian or Ubuntu, and read how it works.',
    base: '../',
    active: 'docs',
    body: `<section class="wrap" style="max-width:900px;padding-top:56px;padding-bottom:56px;display:flex;flex-direction:column;gap:20px">
<h1 style="margin:0;font-size:36px">Install</h1>
<p style="margin:0;color:#d4d4d8">On a fresh Debian or Ubuntu machine (64-bit), one command. It installs Docker if it isn't there, starts gmAdmin from <code>/opt/gmadmin</code> and prints the address to open.</p>
<div class="cmd"><code id="install-cmd">${esc(installCmd)}</code><button class="btn btn-p" type="button" data-copy="install-cmd">Copy</button></div>
<div class="term" aria-label="What the install shows"><div>$ ${esc(installCmd)}</div><div> </div><div><b style="color:#67e8f9">Step 1 of 5: Checking this computer</b></div><div>✓ Debian GNU/Linux 13 (trixie), x86_64</div><div>…</div><div>  Open  <b style="color:#fff">http://192.168.1.10:40120</b></div></div>
<h2 style="margin:12px 0 0;font-size:22px">By hand</h2>
<ol class="sm" style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:8px;color:#d4d4d8">
<li>Install the small tools: <code>sudo apt install ca-certificates curl</code></li>
<li>Install Docker with the Compose plugin (<a href="https://docs.docker.com/engine/install/" class="link">Docker's guide</a>).</li>
<li>Put <a href="../docker-compose.yml" class="link"><code>docker-compose.yml</code></a> in <code>/opt/gmadmin</code> and run <code>docker compose up -d</code> there.</li>
<li>Open <code>http://&lt;this machine&gt;:40120</code> and make your owner account within 15 minutes.</li>
</ol>
<p class="xs mut" style="margin:0">Apps, network folders and playit.gg need gmAdmin's agent on the machine too: the install command sets it up; installed by hand, click <b>Install the agent</b> in the panel.</p>
<h2 style="margin:12px 0 0;font-size:22px">Docs</h2>
<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,250px),1fr));gap:12px">
${CARDS.map(([t, d, f, h]) => `<a href="${docLink(f, h)}" class="card" style="display:flex;flex-direction:column;gap:6px"><b>${t}</b><span class="sm mut">${d}</span></a>`).join('\n')}
</div>
<p class="sm mut" style="margin:0">More: ${others.map((f) => `<a href="${docLink(f)}" class="link">${esc(docTitle(f))}</a>`).join(' · ')}</p>
</section>`,
});

//a link in a doc: another doc becomes its page, anything else in the repository opens on GitHub
const fixLink = (href) => {
    if (!href || /^(https?:|mailto:|#)/.test(href)) return href;
    const [p, hash = ''] = href.split('#');
    const resolved = path.posix.normalize(path.posix.join('docs', p));
    const h = hash ? `#${hash}` : '';
    if (resolved.startsWith('docs/') && resolved.endsWith('.md') && docFiles.includes(resolved.slice(5))) return docLink(resolved.slice(5), h);
    const isDir = fs.existsSync(path.join(root, resolved)) && fs.statSync(path.join(root, resolved)).isDirectory();
    return `${repoUrl}/${isDir ? 'tree' : 'blob'}/main/${resolved.replace(/\/$/, '')}${h}`;
};
const renderDoc = (file) => {
    const marked = new Marked(gfmHeadingId());
    marked.use({
        walkTokens(token) {
            if (token.type === 'link' || token.type === 'image') token.href = fixLink(token.href);
        },
    });
    const html = marked.parse(fs.readFileSync(path.join(root, 'docs', file), 'utf8'));
    return page({
        title: `${docTitle(file)} · gmAdmin docs`,
        description: `gmAdmin's documentation: ${docTitle(file)}`,
        base: '../',
        active: 'docs',
        body: `<article class="wrap doc">${html}<p class="xs mut" style="margin-top:40px"><a href="${repoUrl}/blob/main/docs/${file}">This page on GitHub</a> · <a href="./">All docs</a></p></article>`,
    });
};

//MARK: Write
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'docs'), { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), home);
fs.writeFileSync(path.join(out, 'docs/index.html'), docsIndex);
for (const f of docFiles) fs.writeFileSync(path.join(out, 'docs', docLink(f)), renderDoc(f));
fs.copyFileSync(path.join(root, 'site/style.css'), path.join(out, 'style.css'));
if (fs.existsSync(path.join(root, 'site/assets'))) fs.cpSync(path.join(root, 'site/assets'), path.join(out, 'assets'), { recursive: true });
//the install command downloads these from the site
fs.copyFileSync(path.join(root, 'install.sh'), path.join(out, 'install.sh'));
fs.copyFileSync(path.join(root, 'docker-compose.yml'), path.join(out, 'docker-compose.yml'));
console.log(`Site written to ${out}: ${docFiles.length} docs, install command: ${installCmd}`);
