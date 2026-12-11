/**
 * The Plans & pricing block of the host's website: the tiers (or prices per unit) and node classes.
 */
import { setPlansRenderer } from './sitePages';
import { creditSettings, parsePrices, PERIODS, type Period } from './billing';
import { listClasses, listTiers, pricing, sizeText, timeText } from './pools';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
const num = (n: number) => n.toLocaleString('en-US');
const PER: Record<Period, string> = { hour: 'hour', day: 'day', week: 'week', month: 'month', year: 'year' };

/** The price shown big: monthly when offered, else the longest period offered */
const mainPeriod = (prices: Partial<Record<Period, number>>): Period | undefined => {
    if (prices.month !== undefined) return 'month';
    return [...PERIODS].reverse().find((p) => prices[p] !== undefined);
};
const priceHtml = (prices: Partial<Record<Period, number>>, name: string, free: string) => {
    const main = mainPeriod(prices);
    if (!main) return `<span class="gm-price">${esc(free)}</span>`;
    const rest = PERIODS.filter((x) => x !== main && prices[x] !== undefined).map((x) => `${num(prices[x]!)} / ${PER[x]}`);
    return `<span class="gm-price">${num(prices[main]!)}</span> <span class="gm-small">${esc(name)} / ${PER[main]}</span>${rest.length ? `<div class="gm-small">or ${esc(rest.join(', '))}</div>` : ''}`;
};

/**
 * The Plans & pricing block: the tiers of the upgrade path (or the prices per unit), and the node classes
 */
export const renderPlansBlock = (opts: { preview?: boolean, loggedIn?: boolean }) => {
    const name = creditSettings().name;
    const href = opts.loggedIn ? '/billing' : '/login';
    const p = pricing();
    let cards = '';
    if (p.mode === 'units') {
        const per = PER[p.period];
        const lines = [
            p.units.memory && `${num(p.units.memory)} ${name} per GB of RAM`, p.units.disk && `${num(p.units.disk)} ${name} per GB of storage`,
            p.units.cpu && `${num(p.units.cpu)} ${name} per CPU core`, p.units.server && `${num(p.units.server)} ${name} per server or app`,
            p.units.port && `${num(p.units.port)} ${name} per extra port`,
        ].filter(Boolean).map((l) => `<li>${esc(l)} / ${per}</li>`).join('');
        cards = `<div class="gm-card gm-plan"><b class="gm-plan-name">Free</b><div><span class="gm-price">Free</span></div><ul><li>${esc(sizeText({ ...p.free, cpu: p.free.cpu || null }))}</li></ul><a class="gm-btn gm-btn-p" href="${href}">Get it</a></div>`
            + `<div class="gm-card gm-plan"><b class="gm-plan-name">Bigger</b><div><span class="gm-small">Pick your size, up to ${esc(sizeText({ ...p.max, cpu: p.max.cpu || null }))}</span></div><ul>${lines}</ul><a class="gm-btn gm-btn-p" href="${href}">Get it</a></div>`;
    } else {
        const tiers = listTiers().filter((t) => t.public);
        if (!tiers.length) return opts.preview ? '<p class="gm-note">No tiers on the website yet. Add them in Host area → Pricing.</p>' : '';
        const first = listTiers()[0];
        cards = tiers.map((t) => {
            const prices = t.id === first?.id ? {} : parsePrices(t);
            const time = timeText(t);
            const gives = sizeText({ memory: t.memory, disk: t.disk, cpu: t.cpu || null, ports: t.ports ?? null, servers: t.servers }).split(' · ').map((g) => `<li>${esc(g)}</li>`).join('');
            return `<div class="gm-card gm-plan"><b class="gm-plan-name">${esc(t.name)}</b><div>${priceHtml(prices, name, 'Free')}</div><ul>${gives}${time ? `<li>${esc(time)}</li>` : ''}</ul><a class="gm-btn gm-btn-p" href="${href}">Get it</a></div>`;
        }).join('');
    }
    const classes = listClasses().filter((c) => Object.keys(parsePrices(c)).length);
    const classCards = classes.map((c) => `<div class="gm-card gm-plan"><b class="gm-plan-name">${esc(c.name)} nodes</b>${c.description ? `<div class="gm-small">${esc(c.description)}</div>` : ''}<div>${priceHtml(parsePrices(c), name, 'Included')}</div><a class="gm-btn" href="${href}">Get it</a></div>`).join('');
    return `<div class="gm-plans">${cards}</div>${classCards ? `<div class="gm-plans" style="margin-top:16px">${classCards}</div>` : ''}`;
};

export const initSitePlans = () => setPlansRenderer(renderPlansBlock);
