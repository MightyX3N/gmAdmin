import countryToCurrency from 'country-to-currency';
import { getSetting, setSetting } from './db';

/**
 * The host's one currency (Host area → Payments): every price, payment and cost shows in it.
 * Until the host picks one, it's the currency of the country of the host's browser (its languages, sent with
 * every request), and else of this machine's own settings.
 */
const regionOf = (tag: string) => {
    try {
        return new Intl.Locale(tag).maximize().region ?? null;
    } catch {
        return null;
    }
};
export const currencyOfLanguages = (acceptLanguage: string | undefined | null) => {
    for (const part of String(acceptLanguage ?? '').split(',')) {
        const tag = part.split(';')[0].trim();
        if (!tag || tag === '*') continue;
        const region = regionOf(tag);
        const cur = region ? (countryToCurrency as Record<string, string>)[region] : undefined;
        if (cur) return cur;
    }
    return null;
};

let guessed = false;
/** The first time a host uses the panel: their browser's currency, as the starting point */
export const rememberHostCurrency = (acceptLanguage: string | undefined) => {
    if (guessed) return;
    try {
        if (getSetting('currency_guess')) { guessed = true; return; }
        const cur = currencyOfLanguages(acceptLanguage);
        if (cur) { setSetting('currency_guess', cur); guessed = true; }
    } catch { /* the hosting database isn't open yet */ }
};

export const defaultCurrency = () => {
    try {
        const g = getSetting('currency_guess');
        if (g) return g;
    } catch { }
    return currencyOfLanguages(Intl.DateTimeFormat().resolvedOptions().locale) ?? 'USD';
};

/** "£5.00", in a neutral way the server can write (the panel shows amounts in the viewer's own way) */
export const formatMoney = (amount: number, currency: string) => {
    try {
        return amount.toLocaleString('en', { style: 'currency', currency });
    } catch {
        return `${amount.toFixed(2)} ${currency}`;
    }
};

/** Today's exchange rates (ECB, through frankfurter.dev), kept for a day */
let fxCache: { day: string, base: string, rates: Record<string, number> }[] = [];
export const fxRate = async (from: string, to: string) => {
    const day = new Date().toISOString().slice(0, 10);
    fxCache = fxCache.filter((c) => c.day === day);
    let entry = fxCache.find((c) => c.base === from);
    if (!entry) {
        const resp = await fetch(`https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(from)}`, { signal: AbortSignal.timeout(10_000) });
        if (!resp.ok) throw new Error(`No exchange rate for ${from} (${resp.status})`);
        const data = await resp.json() as { rates: Record<string, number> };
        entry = { day, base: from, rates: data.rates };
        fxCache.push(entry);
    }
    const r = entry.rates[to];
    if (!r) throw new Error(`No exchange rate from ${from} to ${to}`);
    return r;
};
/** An amount in another currency, in the shop's (today's rate), or null when there's no rate */
export const inShopCurrency = async (amount: number, from: string, to: string) => {
    if (from.toUpperCase() === to) return { amount, currency: to };
    try {
        return { amount: amount * await fxRate(from.toUpperCase(), to), currency: to };
    } catch {
        return null;
    }
};
