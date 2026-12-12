/**
 * The Plans & pricing block of the host's website: the shop's products that are shown on the website, each with its
 * lowest price (per location) and what it gives.
 */
import { setPlansRenderer } from './sitePages';
import { creditsText, listProducts, productPublic, shopSettings } from './shop';
import { sizeText } from './nodePools';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[c]!);

export const renderPlansBlock = (opts: { preview?: boolean, loggedIn?: boolean }) => {
    const s = shopSettings();
    const products = s.on ? listProducts().filter((p) => p.public).map((p) => productPublic(p, { buyer: true })).filter((p) => p.locations.length) : [];
    if (!products.length) return opts.preview ? '<p class="gm-note">No products on the website yet. Add them in Host area → Shop.</p>' : '';
    const cards = products.map((p) => {
        const href = opts.loggedIn ? `/shop?product=${p.id}` : '/login';
        const price = p.from !== null ? `<span class="gm-small">From</span> <span class="gm-price">${esc(p.fromText)}</span> <span class="gm-small">/ ${p.period === 'year' ? 'year' : 'month'}</span>`
            : `<span class="gm-price">${esc(p.fromText || creditsText(p.fromCredits))}</span>`;
        const orCredits = p.from !== null && p.fromCredits !== null ? `<div class="gm-small">or ${esc(creditsText(p.fromCredits))}</div>` : '';
        const gives = sizeText(p.size).split(' · ').filter(Boolean).map((g) => `<li>${esc(g)}</li>`).join('');
        const where = p.locations.length > 1 ? `<li>${p.locations.length} locations</li>` : `<li>${esc(p.locations[0].name)}</li>`;
        return `<div class="gm-card gm-plan"><b class="gm-plan-name">${esc(p.name)}</b><div>${price}</div>${orCredits}<ul>${gives}<li>${esc(p.runsText)}</li>${where}</ul><a class="gm-btn gm-btn-p" href="${href}">Get it</a></div>`;
    }).join('');
    return `<div class="gm-plans">${cards}</div>`;
};

export const initSitePlans = () => setPlansRenderer(renderPlansBlock);
