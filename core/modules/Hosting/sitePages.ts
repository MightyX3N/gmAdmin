/**
 * The host's public website: pages anyone can open without logging in (Host area > Website pages).
 * A page is written in the simple editor (blocks), in HTML, or in BBCode. Blocks like "Plans & pricing"
 * and "Game list" fill themselves from gmAdmin.
 */
import fs from 'node:fs';
import path from 'node:path';
import { txEnv } from '@core/globalData';
import { all, getDb, getSetting, one, run, setSetting } from './db';
import { listGames } from './games';

export type Block =
    | { type: 'heading', text: string }
    | { type: 'text', text: string }
    | { type: 'picture', url: string, alt?: string }
    | { type: 'button', label: string, href: string }
    | { type: 'plans' }
    | { type: 'games' }
    | { type: 'cards', numbered?: boolean, items: { title: string, text: string }[] };
export type PageMode = 'simple' | 'html' | 'bbcode';
export type PageRow = {
    id: number, title: string, path: string, mode: PageMode,
    blocks: string, html: string, bbcode: string, in_menu: number, sort: number, created_at: number,
};

/** First parts of addresses the panel and gmAdmin itself use: a page can't take them */
const RESERVED = [
    'server', 'servers', 'host', 'login', 'signup', 'welcome', 'account', 'advanced', 'system', 'settings', 'insights',
    'player-crashes', 'ban-identifiers', 'auth', 'api', 'gmadmin', 'hosting', 'fxserver', 'legacy', 'nui', 'socket.io',
    'assets', 'img', 'js', 'css', 'fonts', 'favicon.ico', 'robots.txt', 'addMaster', 'players', 'history', 'allowlist',
    'whitelist', 'admins', 'nodes', 'games', 'plugins', 'intercom', 'dev', 'chartData', 'perfChartData', 'player',
    'history', 'join', 'adminManager', 'database', 'diagnostics', 'masterActions', 'cfgEditor', 'deployer', 'logs',
];

export const cleanPagePath = (input: string) => {
    let p = String(input ?? '').trim().toLowerCase();
    if (!p.startsWith('/')) p = `/${p}`;
    p = p.replace(/\/+$/, '') || '/';
    if (p !== '/' && !/^(\/[a-z0-9][a-z0-9-]*)+$/.test(p)) throw new Error('An address is letters, numbers and dashes, like /pricing or /about/rules.');
    if (p.length > 80) throw new Error('That address is too long.');
    const first = p.split('/')[1];
    if (first && RESERVED.some((r) => r.toLowerCase() === first)) throw new Error(`gmAdmin uses /${first} itself. Pick another address.`);
    return p;
};

/** What the Home page says before the host writes anything: a real page, not placeholders */
export const defaultHomeBlocks = (): Block[] => [
    { type: 'heading', text: 'Game servers, ready in a minute.' },
    { type: 'text', text: 'Pick a game and a plan, and your server is running in about a minute. You run it from your browser: the console, players, bans, files and backups, with friends as admins.' },
    { type: 'button', label: 'Get a server', href: '/login' },
    { type: 'button', label: 'See pricing', href: '#plans' },
    { type: 'heading', text: 'How it works' },
    {
        type: 'cards', numbered: true, items: [
            { title: 'Make an account', text: 'With your email, or log in with Steam.' },
            { title: 'Pick a game and a plan', text: 'Your server is installed and started for you.' },
            { title: 'Play with friends', text: 'Share the address, add friends as admins, manage it from any device.' },
        ],
    },
    { type: 'heading', text: 'What you get' },
    {
        type: 'cards', items: [
            { title: 'Live console', text: 'See and type in your server\'s console from the browser.' },
            { title: 'Players, bans, allowlist', text: 'Who\'s on, who can join, who can\'t.' },
            { title: 'Files and backups', text: 'Edit files online; backups you can put back.' },
            { title: 'Admins', text: 'Let friends help run it, with only the rights you give.' },
        ],
    },
    { type: 'heading', text: 'Plans' },
    { type: 'plans' },
    { type: 'heading', text: 'Games we host' },
    { type: 'games' },
];
/** The Home page earlier versions made, while nobody changed it: it gets the new one */
const OLD_SEED = JSON.stringify([
    { type: 'heading', text: 'Game servers, ready in a minute.' },
    { type: 'text', text: 'Write here what you offer, where your machines are and how support works.' },
    { type: 'button', label: 'Get a server', href: '/login' },
    { type: 'heading', text: 'Games we host' },
    { type: 'games' },
]);

/** The first time: a Home page for the host to change */
export const seedPages = () => {
    if (getSetting('pages_seeded') === '2') return;
    const home = one<PageRow>('SELECT * FROM pages WHERE path = \'/\'');
    //(a host who took every page away before keeps it that way)
    if (getSetting('pages_seeded') !== '1' && !one('SELECT id FROM pages LIMIT 1')) {
        run(`INSERT INTO pages (title, path, mode, blocks, html, bbcode, in_menu, sort, created_at) VALUES (?, '/', 'simple', ?, '', '', 1, 0, ?)`,
            'Home', JSON.stringify(defaultHomeBlocks()), Date.now());
    } else if (home && home.mode === 'simple' && home.blocks === OLD_SEED) {
        run('UPDATE pages SET blocks = ? WHERE id = ?', JSON.stringify(defaultHomeBlocks()), home.id);
    }
    setSetting('pages_seeded', '2');
};

/** The website is served once gmAdmin's hosting data is open */
export const hostingReady = () => !!getDb();
/** The page at an address (the trailing slash doesn't matter) */
export const sitePageFor = (urlPath: string) => {
    seedPages();
    const p = urlPath.toLowerCase().replace(/\/+$/, '') || '/';
    return pageByPath(p);
};
export const listPages = () => all<PageRow>('SELECT * FROM pages ORDER BY sort, id');
export const pageByPath = (p: string) => one<PageRow>('SELECT * FROM pages WHERE path = ?', p);
export const siteName = () => getSetting('site_name', '') || 'Game servers';
/** What visitors get at / : the Home page, or the login page */
export const siteLanding = () => getSetting('site_landing', 'home') === 'login' ? 'login' : 'home';


//MARK: Rendering
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
/** Only web links and addresses on this site */
const safeHref = (h: unknown) => {
    const s = String(h ?? '').trim();
    return /^(https?:\/\/|\/|#|mailto:)/i.test(s) ? s : '#';
};

const GAMEPAD = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/></svg>';

/** preview: the editor's preview; asTags: the blocks that fill themselves stay <gm-plans>/<gm-games> (to turn blocks into HTML) */
type RenderOpts = { preview?: boolean, asTags?: boolean, loggedIn?: boolean };
/** Plans & pricing: every plan that isn't hidden (filled in when plans exist) */
export let renderPlans: (opts: RenderOpts) => string = (opts: RenderOpts) => opts.preview ? '<p class="gm-note">No plans yet. Add them in Host area → Plans.</p>' : '';
export const setPlansRenderer = (fn: typeof renderPlans) => { renderPlans = fn; };
const renderGames = () => {
    const games = listGames(true);
    if (!games.length) return '';
    return `<div class="gm-games">${games.map((g) => `<div class="gm-card gm-game">${GAMEPAD}<b>${esc(g.name)}</b></div>`).join('')}</div>`;
};

const renderCards = (b: Extract<Block, { type: 'cards' }>) => `<div class="gm-cards">${(b.items ?? []).map((it, i) => `<div class="gm-card gm-cardrow">${b.numbered ? `<span class="gm-num">${i + 1}</span>` : ''}<div><b>${esc(it.title)}</b>${it.text ? `<div class="gm-small">${esc(it.text)}</div>` : ''}</div></div>`).join('')}</div>`;

export const renderBlocks = (blocks: Block[], opts: RenderOpts = {}) => {
    //what the self-filling blocks show (empty: no plans or no games yet, so they and their heading aren't shown)
    const filled = blocks.map((b) => b.type === 'plans' ? (opts.asTags ? '<gm-plans></gm-plans>' : renderPlans(opts))
        : b.type === 'games' ? (opts.asTags ? '<gm-games></gm-games>' : renderGames()) : null);
    const hasPlans = filled.some((f, i) => blocks[i].type === 'plans' && !!f);
    const out: string[] = [];
    let buttons: string[] = [];
    let headings = 0;
    const flush = () => { if (buttons.length) out.push(`<div class="gm-buttons">${buttons.join('')}</div>`); buttons = []; };
    blocks.forEach((b, i) => {
        if (b.type !== 'button') flush();
        if (b.type === 'heading') {
            //a heading right before an empty plans or games block goes with it
            const next = blocks[i + 1];
            if (next && (next.type === 'plans' || next.type === 'games') && !filled[i + 1]) return;
            out.push(headings++ === 0 ? `<h1>${esc(b.text)}</h1>` : `<h2>${esc(b.text)}</h2>`);
        } else if (b.type === 'text') out.push(String(b.text ?? '').split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join(''));
        else if (b.type === 'picture') out.push(`<img src="${esc(safeHref(b.url))}" alt="${esc(b.alt ?? '')}">`);
        else if (b.type === 'button') {
            //a button to the plans when there are none
            if (b.href === '#plans' && !hasPlans && !opts.asTags) return;
            buttons.push(`<a class="gm-btn${buttons.length ? '' : ' gm-btn-p'}" href="${esc(safeHref(b.href))}">${esc(b.label)}</a>`);
        } else if (b.type === 'plans') { if (filled[i]) out.push(opts.asTags ? filled[i]! : `<div id="plans">${filled[i]}</div>`); }
        else if (b.type === 'games') { if (filled[i]) out.push(filled[i]!); }
        else if (b.type === 'cards') out.push(renderCards(b));
    });
    flush();
    return out.join('\n');
};

/** BBCode: [h1] [h2] [b] [i] [u] [s] [url] [img] [list][*] [center] [quote] [code] [hr] [button=/link] and [plans] [games] */
export const renderBbcode = (text: string, opts: RenderOpts = {}) => {
    let s = esc(text);
    const simple: [string, string, string][] = [
        ['h1', '<h1>', '</h1>'], ['h2', '<h2>', '</h2>'], ['h3', '<h3>', '</h3>'], ['b', '<b>', '</b>'], ['i', '<i>', '</i>'],
        ['u', '<u>', '</u>'], ['s', '<s>', '</s>'], ['center', '<div style="text-align:center">', '</div>'],
        ['quote', '<blockquote>', '</blockquote>'], ['code', '<pre><code>', '</code></pre>'],
    ];
    for (let i = 0; i < 4; i++) {
        for (const [tag, open, close] of simple) s = s.replace(new RegExp(`\\[${tag}\\]([\\s\\S]*?)\\[\\/${tag}\\]`, 'gi'), `${open}$1${close}`);
    }
    s = s.replace(/\[url=([^\]]+)\]([\s\S]*?)\[\/url\]/gi, (_m, h, t) => `<a href="${esc(safeHref(h.replace(/&amp;/g, '&')))}">${t}</a>`);
    s = s.replace(/\[url\]([\s\S]*?)\[\/url\]/gi, (_m, h) => `<a href="${esc(safeHref(h.replace(/&amp;/g, '&')))}">${h}</a>`);
    s = s.replace(/\[button=([^\]]+)\]([\s\S]*?)\[\/button\]/gi, (_m, h, t) => `<a class="gm-btn gm-btn-p" href="${esc(safeHref(h.replace(/&amp;/g, '&')))}">${t}</a>`);
    s = s.replace(/\[img\]([\s\S]*?)\[\/img\]/gi, (_m, h) => `<img src="${esc(safeHref(h.replace(/&amp;/g, '&')))}" alt="">`);
    s = s.replace(/\[list\]([\s\S]*?)\[\/list\]/gi, (_m, body) => `<ul>${body.split(/\[\*\]/).map((x: string) => x.trim()).filter(Boolean).map((x: string) => `<li>${x}</li>`).join('')}</ul>`);
    s = s.replace(/\[hr\]/gi, '<hr>');
    //blocks that fill themselves, on their own line
    s = s.replace(/\[plans\]/gi, '\u0000plans\u0000').replace(/\[games\]/gi, '\u0000games\u0000');
    s = s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => /^<(h\d|ul|pre|blockquote|div|hr)/.test(p) || p.startsWith('\u0000') ? p.replace(/\n/g, '<br>') : `<p>${p.replace(/\n/g, '<br>')}</p>`).join('\n');
    //no line breaks next to headings, lists and the like (they are on their own lines already)
    s = s.replace(/<br>(?=<(?:h\d|ul|pre|blockquote|div|hr)\b)/g, '').replace(/(<\/(?:h\d|ul|pre|blockquote|div)>|<hr>)<br>/g, '$1');
    return s.replace(/(?:<br>)?\u0000plans\u0000(?:<br>)?/g, () => renderPlans(opts)).replace(/(?:<br>)?\u0000games\u0000(?:<br>)?/g, () => renderGames());
};

/** HTML as the host wrote it, with <gm-plans></gm-plans> and <gm-games></gm-games> filled in */
export const renderHtml = (html: string, opts: RenderOpts = {}) => String(html ?? '')
    .replace(/<gm-plans\s*(?:\/>|><\/gm-plans>)/gi, () => renderPlans(opts))
    .replace(/<gm-games\s*(?:\/>|><\/gm-games>)/gi, () => renderGames());

export const renderPageBody = (page: Pick<PageRow, 'mode' | 'blocks' | 'html' | 'bbcode'>, opts: RenderOpts = {}) => {
    if (page.mode === 'html') return renderHtml(page.html, opts);
    if (page.mode === 'bbcode') return renderBbcode(page.bbcode, opts);
    let blocks: Block[] = [];
    try { blocks = JSON.parse(page.blocks || '[]'); } catch { }
    return renderBlocks(blocks, opts);
};

/** Simple editor blocks as HTML or BBCode, when the host switches how the page is written */
export const blocksToBbcode = (blocks: Block[]) => {
    let headings = 0;
    return blocks.map((b) => {
        if (b.type === 'heading') return headings++ === 0 ? `[h1]${b.text}[/h1]` : `[h2]${b.text}[/h2]`;
        if (b.type === 'text') return b.text;
        if (b.type === 'picture') return `[img]${b.url}[/img]`;
        if (b.type === 'button') return `[button=${b.href}]${b.label}[/button]`;
        if (b.type === 'plans') return '[plans]';
        if (b.type === 'cards') return `[list]${(b.items ?? []).map((it) => `[*][b]${it.title}[/b] ${it.text}`).join('')}[/list]`;
        return '[games]';
    }).join('\n\n');
};
export const blocksToHtml = (blocks: Block[]) => renderBlocks(blocks, { asTags: true });

const STYLE = `
*{box-sizing:border-box}html{color-scheme:dark}body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#18181b;color:#fafafa;font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.5}
a{color:#93c5fd}header{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:16px clamp(16px,4vw,32px);border-bottom:1px solid #3f3f46}
header .gm-name{font-size:18px;font-weight:700;color:#fafafa;text-decoration:none}header nav{display:flex;gap:18px;flex-wrap:wrap;font-size:14px;margin-left:auto}
header nav a{color:#fafafa;text-decoration:none}header nav a[aria-current]{font-weight:700}
main{flex:1;width:100%;max-width:1100px;margin:0 auto;padding:clamp(32px,7vw,72px) clamp(16px,4vw,32px) 60px;display:flex;flex-direction:column;gap:16px}
h1{margin:0;font-size:clamp(32px,5vw,48px);line-height:1.1;max-width:760px}h2{margin:24px 0 0;font-size:22px}h3{margin:16px 0 0;font-size:18px}
p{margin:0;font-size:18px;color:#d4d4d8;max-width:680px}img{max-width:100%;border-radius:12px}ul{margin:0;padding-left:22px;color:#d4d4d8}
blockquote{margin:0;padding:8px 16px;border-left:3px solid #3f3f46;color:#d4d4d8}pre{background:#0c0c0e;border:1px solid #3f3f46;border-radius:10px;padding:12px;overflow:auto}
hr{border:0;border-top:1px solid #3f3f46;width:100%}
.gm-buttons{display:flex;gap:10px;flex-wrap:wrap}.gm-btn{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 16px;border-radius:8px;border:1px solid #52525b;color:#fafafa;text-decoration:none;font-weight:600;font-size:14px}
.gm-btn-p{background:#2563eb;border-color:#2563eb;color:#fff}
.gm-card{background:#27272a;border:1px solid #3f3f46;border-radius:12px;padding:16px}
.gm-games{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr));gap:12px}.gm-game{display:flex;gap:10px;align-items:center;font-size:14px}
.gm-note{font-size:14px;color:#a1a1aa}
.gm-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px}.gm-cardrow{display:flex;gap:12px;align-items:flex-start;font-size:15px}
.gm-num{flex:none;width:28px;height:28px;border-radius:999px;background:#1e3a8a;color:#bfdbfe;display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
.gm-plans{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:16px}.gm-plan{display:flex;flex-direction:column;gap:10px}
.gm-plan-name{font-size:18px}.gm-price{font-size:28px;font-weight:800}.gm-small{font-size:13px;color:#a1a1aa}.gm-plan ul{flex:1;font-size:14px;padding-left:18px}
footer{border-top:1px solid #3f3f46;padding:20px clamp(16px,4vw,32px);font-size:12px;color:#a1a1aa}
`;

/** A whole public page: the site's header and menu, the page, the footer */
export const renderSitePage = (page: Pick<PageRow, 'title' | 'path' | 'mode' | 'blocks' | 'html' | 'bbcode'>, opts: RenderOpts = {}) => {
    const name = siteName();
    const menu = listPages().filter((p) => p.in_menu);
    const nav = menu.map((p) => `<a href="${esc(p.path)}"${p.path === page.path ? ' aria-current="page"' : ''}>${esc(p.title)}</a>`).join('');
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.path === '/' ? name : `${page.title} · ${name}`)}</title>
<style>${STYLE}</style>
</head>
<body>
<header><a class="gm-name" href="/">${esc(name)}</a><nav aria-label="Menu">${nav}</nav>${opts.loggedIn ? '<a class="gm-btn gm-btn-p" href="/">Open the panel</a>' : '<a class="gm-btn gm-btn-p" href="/login">Log in</a>'}</header>
<main>
${renderPageBody(page, opts)}
</main>
<footer>© ${esc(name)} · Powered by gmAdmin</footer>
</body>
</html>`;
};

//MARK: Landing
/** gmAdmin's own website (GitHub Pages of its repository), from the build's package.json */
let websiteCache: string | null | undefined;
const gmadminWebsite = () => {
    if (websiteCache !== undefined) return websiteCache;
    websiteCache = null;
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(txEnv.txaPath, 'package.json'), 'utf8'));
        const m = /github\.com\/([^/]+)\/([^/#?]+)/.exec(String(pkg.homepage ?? ''));
        if (m) websiteCache = `https://${m[1].toLowerCase()}.github.io/${m[2].replace(/\.git$/, '')}/`;
    } catch { }
    return websiteCache;
};

const ICON = (paths: string) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#93c5fd" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const LANDING_COLS: [string, string, string[]][] = [
    ['Game servers', '<path d="M6 12h4M8 10v4"/><circle cx="15" cy="13" r=".8"/><circle cx="18" cy="11" r=".8"/><rect x="2" y="6" width="20" height="12" rx="6"/>',
        ['Garry\'s Mod, Minecraft and hundreds more', 'A live console, players, bans and an allowlist', 'Friends join from anywhere through playit.gg']],
    ['Your home server', '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
        ['Apps like Jellyfin in one click', 'Your NAS for the big files, nightly backups', 'Updates you can undo']],
    ['Other people', '<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="M16 4a4 4 0 0 1 0 8M22 21c0-3-1.5-5-4-5.7"/>',
        ['Admins you add to a server', 'Accounts with their own servers, if the owner wants', 'Plans, credits and a public website']],
];

/**
 * What visitors get at the panel's address while the owner doesn't host other people: what gmAdmin is and how to start
 */
export const renderLanding = () => {
    const site = gmadminWebsite();
    const cols = LANDING_COLS.map(([t, ic, items]) => `<article class="gm-card gm-col"><div class="gm-coltitle">${ICON(ic)}<b>${esc(t)}</b></div><ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></article>`).join('');
    const steps = renderCards({
        type: 'cards', numbered: true, items: [
            { title: 'Log in', text: 'With the owner account made on the first start, or an account the owner gave you.' },
            { title: 'Add a server or an app', text: 'Pick a game or an app. gmAdmin installs it and starts it.' },
            { title: 'Invite your friends', text: 'Give them the address, or make them admins of a server.' },
        ],
    });
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>gmAdmin</title>
<style>${STYLE}
.gm-brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px;color:#fafafa;text-decoration:none}.gm-brand span{background:#2563eb;color:#fff;border-radius:7px;padding:3px 7px;font-size:15px;line-height:1.3}
.gm-kicker{font-size:13px;color:#93c5fd;font-weight:600}
.gm-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:16px}.gm-col{display:flex;flex-direction:column;gap:10px;padding:22px}
.gm-coltitle{display:flex;gap:10px;align-items:center;font-size:18px}.gm-col ul{font-size:14px;padding-left:18px}.gm-col li{padding:4px 0}
.gm-foot{display:flex;gap:16px;flex-wrap:wrap}.gm-foot a{color:#a1a1aa;text-decoration:none}
</style>
</head>
<body>
<header><a class="gm-brand" href="/"><span>gm</span>Admin</a><nav aria-label="Menu">${site ? `<a href="${esc(site)}docs/">Docs</a>` : ''}</nav><a class="gm-btn gm-btn-p" href="/login">Log in</a></header>
<main>
<span class="gm-kicker">This machine runs gmAdmin</span>
<h1>Game servers and your home server, in one panel.</h1>
<p>gmAdmin runs game servers for you and your friends, apps like Jellyfin with network folders for the big files, and can host other people too. Log in to manage what runs here.</p>
<div class="gm-buttons"><a class="gm-btn gm-btn-p" href="/login">Log in</a>${site ? `<a class="gm-btn" href="${esc(site)}docs/">How it works</a>` : ''}</div>
<div class="gm-cols" style="margin-top:16px">${cols}</div>
<h2>Getting started</h2>
${steps}
<p class="gm-small">The owner can turn this page into a website for people they host: Host area → Accounts &amp; hosting.</p>
</main>
<footer class="gm-foot"><span>gmAdmin · free and open source</span><span style="flex:1"></span>${site ? `<a href="${esc(site)}">gmAdmin's website</a>` : ''}</footer>
</body>
</html>`;
};
