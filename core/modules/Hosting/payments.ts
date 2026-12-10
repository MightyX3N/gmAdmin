/**
 * What payment extensions (global extensions, like Ko-fi) can do: find the account a payment is for, give credits
 * or a plan, and put payments gmAdmin can't match in the host's "Unmatched payments" list.
 */
import { formatMoney } from './currency';
import { serverContext } from '@lib/serverContext';
import { one, run } from './db';
import { UserError, type UserRow } from './servers';
import {
    addCredits, creditSettings, creditsForMoney, extendExternal, getPlan, inHostCurrency, listPlans, subscribe, type SubRow,
} from './billing';

const userPublicMin = (u: UserRow) => ({ id: u.id, username: u.username });

/** The account of a Discord user (linked on their gmAdmin login) */
const byDiscord = (discordId: string) => {
    const admin = (txCore.adminStore.getAdminsList() as any[]).find((a) => a.providers?.discord?.id === discordId);
    return admin ? one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', admin.name) : undefined;
};

export const findAccountFor = (by: { email?: string | null, discordId?: string | null, code?: string | null, text?: string | null }) => {
    if (by.email) {
        const u = one<UserRow>('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND email NOT LIKE \'%@admins.gmadmin\'', by.email.trim());
        if (u) return u;
    }
    if (by.discordId && /^\d{5,25}$/.test(by.discordId)) {
        const u = byDiscord(by.discordId);
        if (u) return u;
    }
    //an account code, on its own or anywhere in a message
    const code = by.code ?? /\bGM-[A-Z2-9]{4}\b/i.exec(by.text ?? '')?.[0];
    if (code) {
        const u = one<UserRow>('SELECT * FROM users WHERE code = ? COLLATE NOCASE', code.toUpperCase());
        if (u) return u;
    }
    return undefined;
};

export type UnmatchedInput = {
    source: string;
    from?: string;
    contact?: string;
    paid?: string;
    reason?: string;
    /** what it would have given: credits, or a plan until a time */
    gives?: { credits?: number, planId?: number, until?: number };
    /** the payment's id at the payment service: the same payment isn't listed twice */
    ref?: string;
};
export const addUnmatched = (p: UnmatchedInput) => {
    if (p.ref && one('SELECT id FROM payments_unmatched WHERE ref = ?', p.ref)) return false;
    run(`INSERT INTO payments_unmatched (source, from_name, contact, paid, reason, gives, ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        p.source, String(p.from ?? '').slice(0, 120), String(p.contact ?? '').slice(0, 300), String(p.paid ?? '').slice(0, 120),
        String(p.reason ?? '').slice(0, 300), JSON.stringify({ ...(p.gives ?? {}), ref: p.ref }), p.ref ?? null, Date.now());
    return true;
};

/**
 * A plan paid elsewhere until a time: the same membership (ref) is extended, else a new one starts.
 */
export const givePlanUntil = (user: UserRow, planId: number, until: number, ref: string, source: string) => {
    const plan = getPlan(planId);
    if (!plan) throw new UserError('No such plan.');
    const existing = one<SubRow>('SELECT * FROM subscriptions WHERE user_id = ? AND source = ? AND ref = ?', user.id, source, ref);
    if (existing) {
        extendExternal(existing, until);
        return existing.id;
    }
    return subscribe(user, plan, { source, until, ref }).id;
};

/** How accounts pay with an extension (shown on their Credits & billing page) */
export type HowToPay = { name: string, url: string, button?: string, steps?: ('email' | 'discord' | 'code')[], note?: string };
const payInfos = new Map<string, () => HowToPay | null>();
export const clearPayInfo = (pluginId: string) => payInfos.delete(pluginId);
export const howToPayList = () => [...payInfos.values()].map((fn) => {
    try { return fn(); } catch { return null; }
}).filter((x): x is HowToPay => !!x && typeof x.url === 'string' && /^https:\/\//.test(x.url));

/** The object global extensions get as api.payments */
export const paymentsApi = (pluginId: string) => Object.freeze({
    /** What accounts see under "Get credits": the payment page and how their payment finds their account */
    howToPay: (fn: () => HowToPay | null) => { payInfos.set(pluginId, fn); },
    /** What credits are called, and the host's rates */
    settings: () => {
        const s = creditSettings();
        return { name: s.name, currency: s.currency, rates: { ...s.rates } };
    },
    /** The host's plans */
    plans: () => listPlans().map((p) => ({ id: p.id, name: p.name })),
    /** Finds the account of a payment: by email, then Discord id, then an account code (on its own or in a message) */
    findAccount: (by: { email?: string, discordId?: string, code?: string, text?: string }) => {
        const u = findAccountFor(by);
        return u ? userPublicMin(u) : null;
    },
    /** Credits for an amount of money, at the host's rate (null: no rate for that currency) */
    creditsFor: (amount: number, currency: string) => creditsForMoney(amount, currency),
    /** An amount as text: "£5.00", and in the host's currency next to it when it's another one: "£5.00 (DKK 44.60)" */
    money: async (amount: number, currency: string) => {
        const text = formatMoney(amount, currency.toUpperCase());
        const host = creditSettings().currency;
        if (currency.toUpperCase() === host) return text;
        const conv = await inHostCurrency(amount, currency);
        return conv ? `${text} (${formatMoney(conv.amount, host)})` : text;
    },
    /** The host's currency */
    currency: () => creditSettings().currency,
    /**
     * Gives paid credits. ref: the payment's id at the payment service, so the same payment never counts twice
     * (returns false when it already did).
     */
    addCredits: (accountId: number, amount: number, opts: { what: string, ref: string }) => {
        if (!opts?.ref) throw new Error('addCredits needs a ref (the payment\'s id)');
        return addCredits(accountId, Math.floor(amount), 'paid', String(opts.what ?? 'Payment'), `${pluginId}:${opts.ref}`);
    },
    /** Gives a plan until a time (a membership): each payment of the same membership (ref) extends it */
    givePlan: (accountId: number, planId: number, opts: { until: number, ref: string }) => {
        const user = one<UserRow>('SELECT * FROM users WHERE id = ?', accountId);
        if (!user) throw new Error('No such account.');
        return givePlanUntil(user, planId, opts.until, `${pluginId}:${opts.ref}`, pluginId);
    },
    /** A payment that couldn't be matched to an account: the host gives it to one by hand */
    unmatched: (p: Omit<UnmatchedInput, 'source'>) => addUnmatched({ ...p, source: pluginId, ref: p.ref ? `${pluginId}:${p.ref}` : undefined }),
});

/** Global extensions' pages for a place in the Host area (from the main context, where global extensions run) */
export const pluginPlaces = (place: 'credits') => {
    const main = serverContext.main();
    const pm = main?.modules?.pluginManager;
    return pm ? pm.pagesFor(place) : [];
};
