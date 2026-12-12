/**
 * How servers and apps are reached, and names for them:
 *  - the ways each machine (node) offers: the local network, playit.gg, port forwarding, a web address with HTTPS
 *    (apps), names on the host's domains, own domains. The host turns them on or off per node.
 *  - the host's domains (Settings → Domains): gmAdmin makes and removes their DNS records itself, through the DNS
 *    provider's API (Cloudflare), for names like mc.play.example.com.
 *  - an owner's own domain: they make the record; gmAdmin checks that it points to the machine.
 */
import dns from 'node:dns/promises';
import { all, getSetting, one, run, setSetting } from './db';
import { UserError } from './servers';
import type { NodeRow } from './wings';
import consoleFactory from '@lib/console';
const console = consoleFactory('Hosting:Domains');

//MARK: Ways per node
export const WAYS = ['local', 'playit', 'forward', 'https', 'cloudflare', 'hostDomains', 'ownDomains'] as const;
export type Way = typeof WAYS[number];
export type Ways = Record<Way, boolean>;
const ALL_ON: Ways = { local: true, playit: true, forward: true, https: true, cloudflare: true, hostDomains: true, ownDomains: true };

const parseWays = (raw: string | null | undefined, fallback: Ways): Ways => {
    try {
        const v = raw ? JSON.parse(raw) : null;
        //extensions' ways are kept as ext:<id>
        if (v && typeof v === 'object') {
            return Object.fromEntries([...WAYS.map((w) => [w, v[w] === undefined ? fallback[w] : !!v[w]]),
                ...Object.entries(v).filter(([k]) => k.startsWith('ext:')).map(([k, on]) => [k, !!on])]) as Ways;
        }
    } catch { }
    return fallback;
};
/** What new nodes start with (Settings) */
export const defaultWays = () => parseWays(getSetting('default_ways'), ALL_ON);
export const setDefaultWays = (input: Partial<Ways>) => setSetting('default_ways', JSON.stringify({ ...defaultWays(), ...cleanWays(input) }));
/** The ways a node offers */
export const nodeWays = (node: Pick<NodeRow, 'id'> & { ways?: string | null }) => {
    const raw = node.ways !== undefined ? node.ways : one<{ ways: string | null }>('SELECT ways FROM nodes WHERE id = ?', node.id)?.ways;
    return parseWays(raw, defaultWays());
};
const cleanWays = (input: Partial<Ways>) => Object.fromEntries([...WAYS.filter((w) => input?.[w] !== undefined).map((w) => [w, !!input[w]]),
    ...Object.entries(input ?? {}).filter(([k]) => /^ext:[\w-]{1,64}$/.test(k)).map(([k, on]) => [k, !!on])]);
export const setNodeWays = (nodeId: number, input: Partial<Ways>) => {
    const now = nodeWays({ id: nodeId });
    const next = { ...now, ...cleanWays(input) };
    if (!next.local && !next.playit && !next.forward && !next.https) throw new UserError('Leave at least one way to reach servers and apps on.');
    run('UPDATE nodes SET ways = ? WHERE id = ?', JSON.stringify(next), nodeId);
    return next;
};
/** An app's or server's way, in the words the agent and servers use ('home' is the local network) */
export const wayAllowed = (node: Pick<NodeRow, 'id'>, way: string) => {
    const w = nodeWays(node);
    if (way.startsWith('ext:')) return !!(w as any)[way];
    const key: Way | undefined = ({ home: 'local', local: 'local', playit: 'playit', forward: 'forward', domain: 'https', cloudflare: 'cloudflare' } as Record<string, Way>)[way];
    return !key || w[key];
};
const WAY_NAMES: Record<string, string> = { home: 'Local network', local: 'Local network', playit: 'playit.gg', forward: 'Port forwarding', domain: 'A web address with HTTPS', cloudflare: 'Cloudflare Tunnel' };
export const checkWay = (node: Pick<NodeRow, 'id'>, way: string) => {
    if (!wayAllowed(node, way)) throw new UserError(`${WAY_NAMES[way] ?? way} isn't offered on this machine (the host decides that).`);
};

//MARK: The host's domains
export type DomainRow = { id: number, domain: string, prefix: string, who: 'everyone' | 'host' | 'plans', plan_ids: string, provider: string, token: string, zone_id: string, created_at: number };
const cleanDomain = (raw: unknown) => {
    const d = String(raw ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
    if (!/^(?=.{3,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) throw new UserError('Type a domain, like example.com.');
    return d;
};
const cleanLabel = (raw: unknown, what = 'The name') => {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v) return '';
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(v)) throw new UserError(`${what} can have letters, numbers and dashes.`);
    return v;
};
/** The base names are made under: "play.example.com" for prefix "play" */
export const domainBase = (d: Pick<DomainRow, 'domain' | 'prefix'>) => d.prefix ? `${d.prefix}.${d.domain}` : d.domain;

//Cloudflare's API: https://developers.cloudflare.com/api/
export const cf = async <T = any>(token: string, method: string, path: string, body?: unknown): Promise<T> => {
    const resp = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    }).catch((error) => { throw new UserError(`Cloudflare didn't answer: ${(error as Error).message}`); });
    const d = await resp.json().catch(() => null) as any;
    if (!resp.ok || !d?.success) {
        const msg = d?.errors?.[0]?.message ?? `HTTP ${resp.status}`;
        throw new UserError(`Cloudflare: ${msg}`);
    }
    return d.result as T;
};
/** The Cloudflare zone a domain is in (the domain itself, or the one it is a part of) */
const findZone = async (token: string, domain: string) => {
    const parts = domain.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
        const name = parts.slice(i).join('.');
        const zones = await cf<any[]>(token, 'GET', `/zones?name=${encodeURIComponent(name)}`);
        if (zones?.[0]?.id) return zones[0].id as string;
    }
    throw new UserError(`That Cloudflare token can't see ${domain}. Make it with "Edit zone DNS" for this domain.`);
};

export const listDomains = () => all<DomainRow>('SELECT * FROM domains ORDER BY domain');
export const domainPublic = (d: DomainRow) => ({
    id: d.id, domain: d.domain, prefix: d.prefix, base: domainBase(d), who: d.who, planIds: JSON.parse(d.plan_ids || '[]') as number[], provider: d.provider,
    inUse: one<{ c: number }>('SELECT COUNT(*) AS c FROM domain_names WHERE domain_id = ?', d.id)?.c ?? 0,
});
export const addDomain = async (input: { domain: unknown, prefix?: unknown, who?: unknown, planIds?: unknown, token: unknown }) => {
    const domain = cleanDomain(input.domain);
    const prefix = cleanLabel(input.prefix, 'What names start with');
    const token = String(input.token ?? '').trim();
    if (!token) throw new UserError('Give a Cloudflare API token for the domain.');
    if (one('SELECT 1 FROM domains WHERE domain = ?', domain)) throw new UserError(`${domain} is added already.`);
    //the token works, and can edit the domain's DNS
    const zoneId = await findZone(token, domain);
    await cf(token, 'GET', `/zones/${zoneId}/dns_records?per_page=1`);
    const who = ['everyone', 'host', 'plans'].includes(String(input.who)) ? String(input.who) : 'everyone';
    const planIds = Array.isArray(input.planIds) ? input.planIds.map(Number).filter(Number.isInteger) : [];
    run('INSERT INTO domains (domain, prefix, who, plan_ids, provider, token, zone_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        domain, prefix, who, JSON.stringify(planIds), 'cloudflare', token, zoneId, Date.now());
};
export const editDomain = (id: number, input: { prefix?: unknown, who?: unknown, planIds?: unknown }) => {
    const d = one<DomainRow>('SELECT * FROM domains WHERE id = ?', id);
    if (!d) throw new UserError('No such domain.');
    const prefix = input.prefix !== undefined ? cleanLabel(input.prefix, 'What names start with') : d.prefix;
    if (prefix !== d.prefix && one('SELECT 1 FROM domain_names WHERE domain_id = ?', id)) throw new UserError('Names are in use on it: what they start with can\'t change now.');
    const who = input.who !== undefined && ['everyone', 'host', 'plans'].includes(String(input.who)) ? String(input.who) : d.who;
    const planIds = Array.isArray(input.planIds) ? input.planIds.map(Number).filter(Number.isInteger) : JSON.parse(d.plan_ids || '[]');
    run('UPDATE domains SET prefix = ?, who = ?, plan_ids = ? WHERE id = ?', prefix, who, JSON.stringify(planIds), id);
};
export const removeDomain = async (id: number) => {
    const d = one<DomainRow>('SELECT * FROM domains WHERE id = ?', id);
    if (!d) return;
    //its names' records go too
    for (const n of all<NameRow>('SELECT * FROM domain_names WHERE domain_id = ?', id)) await removeName(n.target).catch(() => { });
    run('DELETE FROM domains WHERE id = ?', id);
};

/** The domains someone may make names on */
export const domainsFor = (who: { isHost: boolean, planIds: number[] }) => listDomains().filter((d) => who.isHost || d.who === 'everyone'
    || (d.who === 'plans' && (JSON.parse(d.plan_ids || '[]') as number[]).some((p) => who.planIds.includes(p))));

//MARK: Names
type NameRow = { id: number, fqdn: string, domain_id: number | null, target: string, record_ids: string, created_at: number };
/** A server's or app's name (target: "server:<uuid>" or "app:<uuid>") */
export const nameOf = (target: string) => one<NameRow>('SELECT * FROM domain_names WHERE target = ?', target);
export const namePublic = (n: NameRow | undefined) => n ? { fqdn: n.fqdn, kind: n.domain_id ? 'host' as const : 'own' as const, domainId: n.domain_id } : null;

/** What the DNS should hold for a name: an A record to the machine (or a CNAME to playit's address), and the port in an SRV record when the game reads one */
export type NameTarget = { ip?: string, cname?: string, port: number, srv?: string, proxied?: boolean };

const recordsFor = (fqdn: string, t: NameTarget) => {
    const out: any[] = [];
    if (t.cname) out.push({ type: 'CNAME', name: fqdn, content: t.cname, ttl: 1, proxied: !!t.proxied });
    else if (t.ip) out.push({ type: /:/.test(t.ip) ? 'AAAA' : 'A', name: fqdn, content: t.ip, ttl: 1, proxied: false });
    if (t.srv) {
        //the SRV record points at a name with an address record: the name itself, or playit's
        out.push({ type: 'SRV', name: `${t.srv}.${fqdn}`, ttl: 1, data: { priority: 0, weight: 5, port: t.port, target: t.cname ?? fqdn } });
    }
    return out;
};

/** A name on one of the host's domains: its DNS records are made (and the old ones of the target removed) */
export const setHostName = async (target: string, domainId: number, label: unknown, to: NameTarget) => {
    const d = one<DomainRow>('SELECT * FROM domains WHERE id = ?', domainId);
    if (!d) throw new UserError('That domain isn\'t there any more.');
    //"@": the domain itself (the host's main website)
    const first = label === '@' ? '@' : cleanLabel(label);
    if (!first) throw new UserError('Type the first part of the name.');
    const fqdn = first === '@' ? domainBase(d) : `${first}.${domainBase(d)}`;
    const taken = one<NameRow>('SELECT * FROM domain_names WHERE fqdn = ?', fqdn);
    if (taken && taken.target !== target) throw new UserError(`${fqdn} is taken.`);
    const old = nameOf(target);
    //the same name pointing the same way: the records are made again (the address may have changed)
    if (old) await removeName(target);
    const ids: string[] = [];
    try {
        for (const r of recordsFor(fqdn, to)) {
            //a record left from before (made by hand, or by an earlier try) is replaced
            const existing = await cf<any[]>(d.token, 'GET', `/zones/${d.zone_id}/dns_records?type=${r.type}&name=${encodeURIComponent(r.name)}`);
            for (const e of existing ?? []) await cf(d.token, 'DELETE', `/zones/${d.zone_id}/dns_records/${e.id}`);
            const made = await cf<any>(d.token, 'POST', `/zones/${d.zone_id}/dns_records`, { ...r, comment: `gmAdmin: ${target}` });
            ids.push(made.id);
        }
    } catch (error) {
        for (const id of ids) await cf(d.token, 'DELETE', `/zones/${d.zone_id}/dns_records/${id}`).catch(() => { });
        throw error;
    }
    run('INSERT INTO domain_names (fqdn, domain_id, target, record_ids, created_at) VALUES (?, ?, ?, ?, ?)', fqdn, d.id, target, JSON.stringify(ids), Date.now());
    return fqdn;
};

/** An owner's own domain: checked that it points to the machine (or to playit's address) */
export const setOwnName = async (target: string, raw: unknown, to: NameTarget) => {
    const fqdn = cleanDomain(raw);
    const taken = one<NameRow>('SELECT * FROM domain_names WHERE fqdn = ?', fqdn);
    if (taken && taken.target !== target) throw new UserError(`${fqdn} is used by another server or app.`);
    const resolved = await resolves(fqdn);
    const ok = to.cname ? resolved.cnames.includes(to.cname.toLowerCase()) || resolved.ips.length > 0 && (await resolves(to.cname)).ips.some((ip) => resolved.ips.includes(ip))
        : !!to.ip && resolved.ips.includes(to.ip);
    if (!ok) {
        const want = to.cname ? `a CNAME record to ${to.cname}` : `an ${/:/.test(to.ip ?? '') ? 'AAAA' : 'A'} record to ${to.ip}`;
        throw new UserError(`${fqdn} doesn't point here yet. At your domain's DNS, make ${want}${to.srv ? `, and an SRV record ${to.srv}.${fqdn} with port ${to.port}` : ''}. DNS can take a few minutes.`);
    }
    if (nameOf(target)) await removeName(target);
    run('INSERT INTO domain_names (fqdn, domain_id, target, record_ids, created_at) VALUES (?, NULL, ?, ?, ?)', fqdn, target, '[]', Date.now());
    return fqdn;
};

const resolves = async (fqdn: string) => {
    const ips = [...await dns.resolve4(fqdn).catch(() => [] as string[]), ...await dns.resolve6(fqdn).catch(() => [] as string[])];
    const cnames = (await dns.resolveCname(fqdn).catch(() => [] as string[])).map((c) => c.toLowerCase().replace(/\.$/, ''));
    return { ips, cnames };
};

/** No name any more: its records on the host's domain are removed */
export const removeName = async (target: string) => {
    const n = nameOf(target);
    if (!n) return;
    if (n.domain_id) {
        const d = one<DomainRow>('SELECT * FROM domains WHERE id = ?', n.domain_id);
        if (d) {
            for (const id of JSON.parse(n.record_ids || '[]') as string[]) {
                await cf(d.token, 'DELETE', `/zones/${d.zone_id}/dns_records/${id}`).catch((error) => console.warn(`${n.fqdn}: ${(error as Error).message}`));
            }
        }
    }
    run('DELETE FROM domain_names WHERE id = ?', n.id);
};

/** The machine's address for DNS: its public IP (or what players use) */
export const nodeIpOf = async (node: NodeRow) => {
    const host = (node.public_ip || node.fqdn || '').trim();
    if (/^[\d.]+$/.test(host) || host.includes(':')) return host;
    const [ip] = await dns.resolve4(host).catch(() => [] as string[]);
    return ip;
};
