/**
 * What shop extensions (global extensions) can do, as api.payments:
 * - add a payment gateway (a way to pay at checkout, next to Stripe, PayPal and the credits wallet);
 * - for payment services without a checkout (Ko-fi and the like): find the account a payment is for, put credits in
 *   its wallet, and list payments gmAdmin can't match in the host's "Unmatched payments".
 */
import { getSetting, one, run, setSetting } from './db';
import type { UserRow } from './servers';
import {
    balanceOf, creditsText, getOrder, getSub, money, onShopEvent, orderFailed, orderPaid, registerGateway, renewedNow, renewFailed,
    shopSettings, unregisterGateway, walletMove, type Gateway,
} from './shop';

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
    /** what it would have given: credits */
    gives?: { credits?: number };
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

//the gateways and event listeners each extension added: gone when it is turned off
const added = new Map<string, { gateways: string[], off: (() => void)[] }>();
export const clearPayInfo = (pluginId: string) => {
    const a = added.get(pluginId);
    if (!a) return;
    for (const id of a.gateways) unregisterGateway(id);
    for (const off of a.off) off();
    added.delete(pluginId);
};
const mine = (pluginId: string) => {
    if (!added.has(pluginId)) added.set(pluginId, { gateways: [], off: [] });
    return added.get(pluginId)!;
};

/** The object global extensions get as api.payments */
export const paymentsApi = (pluginId: string) => Object.freeze({
    /**
     * Adds a way to pay at checkout. Its id is made "<extension>:<id>". checkout() either says it is paid, or gives
     * an address to send the buyer to; when the payment service later says it is paid, call orderPaid(orderId, ref).
     */
    addGateway: (g: Omit<Gateway, 'from' | 'id'> & { id: string }) => {
        const id = `${pluginId}:${String(g.id).replace(/[^\w-]/g, '')}`;
        registerGateway({ ...g, id, from: 'extension' });
        mine(pluginId).gateways.push(id);
        return id;
    },
    /** The gateway's payment for an order went through (ref: the payment's id there; gatewayRef: its subscription, if it renews by itself) */
    orderPaid: (orderId: number, ref: string, gatewayRef?: string) => orderPaid(orderId, `${pluginId}:${ref}`, gatewayRef),
    orderFailed: (orderId: number, why: string) => orderFailed(orderId, String(why ?? '')),
    /** A plan that renews by itself at the gateway was paid again, or wasn't */
    renewed: async (subId: number) => { const s = getSub(subId); if (s) await renewedNow(s); },
    renewFailed: (subId: number, why: string) => { const s = getSub(subId); if (s) renewFailed(s, String(why ?? '')); },
    order: (id: number) => getOrder(id) ?? null,
    /** shop events: paid, renewed, changed, failed (a renewal), cancelled, refunded, credits */
    on: (fn: (event: string, data: any) => void) => { mine(pluginId).off.push(onShopEvent(fn)); },
    /** The shop's currency, and what credits are called (credits.on: the wallet is turned on) */
    settings: () => {
        const s = shopSettings();
        return { currency: s.currency, credits: { on: s.credits.on, name: s.credits.name } };
    },
    /** Cents as text in the shop's currency ("$5.00") */
    money: (cents: number) => money(cents),
    credits: (n: number) => creditsText(n),
    /** Finds the account of a payment: by email, then Discord id, then an account code (on its own or in a message) */
    findAccount: (by: { email?: string, discordId?: string, code?: string, text?: string }) => {
        const u = findAccountFor(by);
        return u ? userPublicMin(u) : null;
    },
    balance: (accountId: number) => balanceOf(accountId),
    /**
     * Puts paid credits in an account's wallet. ref: the payment's id at the payment service, so the same payment
     * never counts twice (returns false when it already did). Needs the credits wallet (Host area → Shop → Payments).
     */
    addCredits: async (accountId: number, amount: number, opts: { what: string, ref: string }) => {
        if (!opts?.ref) throw new Error('addCredits needs a ref (the payment\'s id)');
        if (!shopSettings().credits.on) throw new Error('The credits wallet is turned off (Host area → Shop → Payments).');
        if (!one('SELECT id FROM users WHERE id = ?', accountId)) throw new Error('No such account.');
        const key = `paid_ref_${pluginId}:${opts.ref}`;
        if (getSetting(key)) return false;
        walletMove(accountId, Math.floor(amount), 'bought', String(opts.what ?? 'Payment'), `${pluginId}:${opts.ref}`);
        setSetting(key, String(Date.now()));
        return true;
    },
    /** A payment that couldn't be matched to an account: the host gives it to one by hand */
    unmatched: (p: Omit<UnmatchedInput, 'source'>) => addUnmatched({ ...p, source: pluginId, ref: p.ref ? `${pluginId}:${p.ref}` : undefined }),
});
