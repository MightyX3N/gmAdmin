import countryToCurrency from 'country-to-currency';
import { getSetting, setSetting } from './db';

/**
 * The host's one currency (Host area → Credits & payments): every price, payment and cost shows in it.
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
