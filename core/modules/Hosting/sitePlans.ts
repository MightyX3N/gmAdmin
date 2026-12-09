/**
 * The Plans & pricing block of the host's website: every plan that isn't hidden, with what it gives and costs.
 */
import { setPlansRenderer } from './sitePages';
import { creditSettings, freeSettings, listPlans, parsePrices, planGives, PERIODS, type Period } from './billing';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);
const num = (n: number) => n.toLocaleString('en-US');
const PER: Record<Period, string> = { hour: 'hour', day: 'day', week: 'week', month: 'month', year: 'year' };

/** The price shown big: monthly when offered, else the longest period offered */
const mainPeriod = (prices: Partial<Record<Period, number>>): Period | undefined => {
    if (prices.month !== undefined) return 'month';
    return [...PERIODS].reverse().find((p) => prices[p] !== undefined);
};

const freeTimeText = () => {
    const s = freeSettings();
    const h = s.minutes / 60;
    const amount = s.minutes % 60 === 0 ? `${h} hour${h === 1 ? '' : 's'}` : `${s.minutes} minutes`;
    return `${amount} a ${s.per}`;
};

export const renderPlansBlock = (opts: { preview?: boolean, loggedIn?: boolean }) => {
    const plans = listPlans().filter((p) => p.public);
    if (!plans.length) return opts.preview ? '<p class="gm-note">No plans on the website yet. Add them in Host area → Plans.</p>' : '';
    const name = creditSettings().name;
    const href = opts.loggedIn ? '/servers/new' : '/login';
    const cards = plans.map((p) => {
        const prices = parsePrices(p);
        const main = mainPeriod(prices);
        let price: string;
        let others = '';
        if (p.free) {
            price = '<span class="gm-price">Free</span>';
            others = `<div class="gm-small">${esc(freeTimeText())}</div>`;
        } else if (main) {
            price = `<span class="gm-price">${num(prices[main]!)}</span> <span class="gm-small">${esc(name)} / ${PER[main]}</span>`;
            const rest = PERIODS.filter((x) => x !== main && prices[x] !== undefined).map((x) => `${num(prices[x]!)} / ${PER[x]}`);
            if (rest.length) others = `<div class="gm-small">or ${esc(rest.join(', '))}</div>`;
        } else {
            price = '<span class="gm-small">Ask the host</span>';
        }
        const gives = planGives(p).map((g) => `<li>${esc(g)}</li>`).join('');
        const note = p.billed === 'running' && !p.free ? '<div class="gm-small">Billed only while running</div>' : '';
        return `<div class="gm-card gm-plan"><b class="gm-plan-name">${esc(p.name)}</b><div>${price}${others}</div><ul>${gives}</ul>${note}<a class="gm-btn gm-btn-p" href="${href}">Get it</a></div>`;
    }).join('');
    return `<div class="gm-plans">${cards}</div>`;
};

export const initSitePlans = () => setPlansRenderer(renderPlansBlock);
