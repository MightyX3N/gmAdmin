/** The shop: what the panel gets from /gmadmin/shop and friends */
export type ShopOption = { id: number, kind: 'own_ip' | 'ports' | 'memory' | 'disk' | 'questions', amount: number, label: string, price: number | null, credits: number | null, most: number, sold: boolean };
export type ShopLocation = { nodeId: number, name: string, price: number | null, credits: number | null, moving: string, sold: boolean };
export type Product = {
    id: number; name: string; kind: string;
    size: { memory: number | null, disk: number | null, cpu: number | null, servers: number | null, ports: number | null };
    sql: boolean; questions: number | null; runs: any; runsText: string; recipe: string | null; period: string; yearlyOff: number; trialDays: number; public: boolean; sort: number;
    from: number | null; fromText: string; fromCredits: number | null; locations: ShopLocation[]; options: ShopOption[]; active: number;
};
export type Gateway = { id: string, name: string, takes: 'money' | 'credits' };
export type Pack = { i: number, credits: number, price: number, priceText: string };
export type SubPublic = {
    id: number; status: 'active' | 'failed' | 'cancelled' | 'ended'; pay: string; payName: string; period: string;
    product: { id: number, name: string } | null; options: string[]; picked: Record<string, number>;
    location: { id: number, name: string } | null; pool: { id: number, label: string, status: string } | null;
    price: number | null; credits: number | null; priceText: string; paidUntil: number | null; failedAt: number | null; coupon: string | null; portal: boolean;
};
export type ShopResp = { on: boolean, currency: string, credits: { balance: number, name: string, packs: Pack[] } | null, products: Product[], pay: Gateway[], plans: SubPublic[] };
export type Quote = {
    lines: { what: string, money: number | null, credits: number | null, moneyText: string, creditsText: string }[];
    size: Product['size']; money: number | null; credits: number | null; moneyText: string; creditsText: string; coupon: { code: string, off: string } | null;
};

/** 8,00 € in the shop's currency (cents in) */
export const money = (cents: number | null | undefined, currency: string) => (cents === null || cents === undefined ? '' : new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100));
export const creditsText = (n: number | null | undefined, name = 'credits') => (n === null || n === undefined ? '' : `${n.toLocaleString('en-US')} ${name}`);
/** "8 € or 800 credits", "100 credits only", "Free" */
export const priceOr = (price: number | null, credits: number | null, currency: string, name = 'credits') => {
    if (price === null && credits === null) return 'Free';
    if (price === 0 && !credits) return 'Free';
    if (price === null) return `${creditsText(credits, name)} only`;
    return credits !== null ? `${money(price, currency)} or ${creditsText(credits, name)}` : money(price, currency);
};
export const gbText = (mb: number | null) => (mb === null ? '' : mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
/** What a plan includes, as lines: "Games and apps", "8 GB memory · 50 GB disk", "6 servers or apps", "10 ports · SQL server" */
export const includes = (p: Pick<Product, 'size' | 'runsText' | 'sql' | 'questions'>) => [
    p.runsText,
    [p.size.memory !== null ? `${gbText(p.size.memory)} memory` : 'Any memory', p.size.disk !== null ? `${gbText(p.size.disk)} disk` : null].filter(Boolean).join(' · '),
    p.size.servers !== null ? `${p.size.servers} server${p.size.servers === 1 ? '' : 's'} or apps` : 'Any number of servers and apps',
    [p.size.ports !== null ? `${p.size.ports} port${p.size.ports === 1 ? '' : 's'}` : null, p.sql ? 'SQL server' : null].filter(Boolean).join(' · '),
    p.questions === null ? 'Unlimited assistant questions' : p.questions > 0 ? `${p.questions} assistant questions a month` : null,
].filter(Boolean) as string[];
/** "a month", "every 3 months", "a year" */
export const perPeriod = (p: string) => (p === 'year' ? 'a year' : p === 'quarter' ? 'every 3 months' : 'a month');
/** "Each month", "Every 3 months", "Each year" */
export const eachPeriod = (p: string) => (p === 'year' ? 'Each year' : p === 'quarter' ? 'Every 3 months' : 'Each month');
/** "month", "3 months", "year" */
export const periodNoun = (p: string) => (p === 'year' ? 'year' : p === 'quarter' ? '3 months' : 'month');
