/**
 * Ways to reach servers, apps and gmAdmin itself through a tunnel gmAdmin makes outside the node's router:
 *  - Cloudflare Tunnel (built in, web pages only): one tunnel per node, run by Cloudflare's own cloudflared
 *    (Apache-2.0) as a hidden app on the node; every page reached through it is one rule of that tunnel, with a
 *    proxied name on one of the host's Cloudflare domains. The domain's API token needs "Cloudflare Tunnel: Edit"
 *    (account) besides "Edit zone DNS".
 *  - extensions: api.tunnels.register({ id, name, carries, make, remove }) adds a way (Localtonet and others). The
 *    host turns each way on per node (Host area → Nodes → Ways to reach it).
 */
import crypto from 'node:crypto';
import consoleFactory from '@lib/console';
import { all, getSetting, one, run, setSetting } from './db';
import { seal, unseal } from './secrets';
import { UserError, getNode } from './servers';
import { agentRequest } from './agent';
import { cf, nodeWays, type DomainRow } from './domains';
import type { NodeRow } from './wings';
const console = consoleFactory('Hosting:Tunnels');

export type Carries = 'tcp' | 'udp' | 'http';
/** What a tunnel goes to: a port on a node, for a server, an app or gmAdmin */
export type TunnelTarget = { key: string, nodeId: number, port: number, proto: 'tcp' | 'udp' | 'both' | 'http', name: string, hostname?: string };
export type TunnelProvider = {
    id: string, name: string, from: string, carries: Carries[], hint?: string,
    /** the extension's id */
    owner?: string,
    /** makes (or updates) the tunnel; gives back its address (https://… for a page, host:port for TCP/UDP) */
    make: (t: TunnelTarget) => Promise<{ address: string }>,
    remove: (t: TunnelTarget) => Promise<void>,
};
const providers = new Map<string, TunnelProvider>();
export const registerTunnel = (p: TunnelProvider) => {
    if (!/^[\w-]{1,64}$/.test(p.id)) throw new Error('A tunnel needs an id of letters, numbers and dashes.');
    providers.set(p.id, p);
    return () => providers.delete(p.id);
};
/** The ways extensions add, for Host area → Nodes → Ways */
export const extensionWays = () => [...providers.values()].map((p) => ({ key: `ext:${p.id}`, name: p.name, from: p.from, owner: p.owner ?? '', carries: p.carries, hint: p.hint ?? '' }));
/** Extension ways a node offers for what something needs (a game: TCP/UDP; a page: http or TCP) */
export const extWaysFor = (node: Pick<NodeRow, 'id'>, need: 'game' | 'page') => {
    const w = nodeWays(node) as Record<string, boolean>;
    return [...providers.values()].filter((p) => w[`ext:${p.id}`] && (need === 'game' ? p.carries.includes('tcp') || p.carries.includes('udp') : p.carries.includes('http') || p.carries.includes('tcp')))
        .map((p) => ({ way: `ext:${p.id}`, name: p.name, from: p.from }));
};

//MARK: Remembered tunnels (what each target has, to update and remove them)
type Kept = { way: string, address: string, target: TunnelTarget };
const keptOf = (key: string): Kept | null => { try { return JSON.parse(getSetting(`tunnel_${key}`, 'null')); } catch { return null; } };
export const tunnelOf = (key: string) => keptOf(key);

/** Puts a target on a way (removing it from the one it had); gives back its address */
export const openTunnel = async (way: string, t: TunnelTarget) => {
    const old = keptOf(t.key);
    if (old && (old.way !== way || old.target.port !== t.port || old.target.hostname !== t.hostname)) await closeTunnel(t.key);
    let address: string;
    if (way === 'cloudflare') address = (await cloudflareRoute(t)).address;
    else if (way.startsWith('ext:')) {
        const p = providers.get(way.slice(4));
        if (!p) throw new UserError('That way to reach it was from an extension that isn\'t installed any more.');
        address = (await p.make(t)).address;
    } else throw new UserError('No such way.');
    setSetting(`tunnel_${t.key}`, JSON.stringify({ way, address, target: t } satisfies Kept));
    return address;
};
export const closeTunnel = async (key: string) => {
    const k = keptOf(key);
    if (!k) return;
    try {
        if (k.way === 'cloudflare') await cloudflareUnroute(k.target);
        else if (k.way.startsWith('ext:')) await providers.get(k.way.slice(4))?.remove(k.target);
    } catch (error) {
        console.warn(`Removing a tunnel (${key}): ${(error as Error).message}`);
    }
    run('DELETE FROM settings WHERE key = ?', `tunnel_${key}`);
};

//MARK: Cloudflare Tunnel
export const CF_STORE_ID = 'gmadmin-tunnel';
type NodeTunnel = { tunnelId: string, accountId: string, domainId: number, token: string, appUuid?: string, rules: { hostname: string, service: string, key: string }[] };
const nodeTunnelOf = (nodeId: number): NodeTunnel | null => { try { return JSON.parse(getSetting(`cf_tunnel_${nodeId}`, 'null')); } catch { return null; } };
const saveNodeTunnel = (nodeId: number, t: NodeTunnel) => setSetting(`cf_tunnel_${nodeId}`, JSON.stringify(t));
/** The host's Cloudflare domain a name is on */
const domainOfName = (hostname: string) => {
    const rows = all<DomainRow>('SELECT * FROM domains WHERE provider = \'cloudflare\'');
    return rows.filter((d) => hostname === d.domain || hostname.endsWith(`.${d.domain}`)).sort((a, b) => b.domain.length - a.domain.length)[0];
};
export const cloudflareDomains = () => all<DomainRow>('SELECT * FROM domains WHERE provider = \'cloudflare\' ORDER BY domain');

/** The node's tunnel: made at Cloudflare and run on the node the first time something needs it */
const ensureNodeTunnel = async (node: NodeRow, d: DomainRow) => {
    let t = nodeTunnelOf(node.id);
    if (!t) {
        const zone = await cf<any>(d.token, 'GET', `/zones/${d.zone_id}`);
        const accountId = String(zone?.account?.id ?? '');
        if (!accountId) throw new UserError('Cloudflare didn\'t say which account the domain is in.');
        const secret = crypto.randomBytes(32).toString('base64');
        const made = await cf<any>(d.token, 'POST', `/accounts/${accountId}/cfd_tunnel`, { name: `gmadmin-${node.name}-${node.id}`.replace(/[^\w-]/g, '-').slice(0, 60), tunnel_secret: secret, config_src: 'cloudflare' })
            .catch((error) => { throw new UserError(`${(error as Error).message}. The domain's Cloudflare token needs "Cloudflare Tunnel: Edit" for the account, besides "Edit zone DNS".`); });
        const token = await cf<string>(d.token, 'GET', `/accounts/${accountId}/cfd_tunnel/${made.id}/token`);
        t = { tunnelId: made.id, accountId, domainId: d.id, token: seal(token), rules: [] };
        saveNodeTunnel(node.id, t);
    }
    if (!t.appUuid || !one('SELECT 1 FROM apps WHERE uuid = ?', t.appUuid)) {
        const { newAppUuid, saveApp } = await import('./apps');
        //Cloudflare's own image; it reaches the pages on this machine (host network) and nothing is opened
        const compose = `services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    network_mode: host
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: "${unseal(t.token)}"
`;
        const out = await agentRequest<{ job: string, appId: string }>(node, 'POST', '/api/custom', {
            name: 'Cloudflare Tunnel', compose, page: { kind: 'none' }, folders: {}, env: {}, files: {}, net: 'home', tell: [], outside: [],
            limits: { memoryMb: 128, cpuPercent: 0 }, mounts: [], account: '',
        }, 120_000);
        const host = one<{ id: number }>('SELECT id FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1');
        const app = saveApp({
            uuid: newAppUuid(), name: 'Cloudflare Tunnel', kind_name: 'cloudflared', owner_id: host?.id ?? 1, node_id: node.id, agent_id: out.appId,
            store_id: CF_STORE_ID, subscription_id: null, memory: 128, disk: 256, cpu: 0, pool_id: null, host_owned: 1,
        });
        t.appUuid = app.uuid;
        saveNodeTunnel(node.id, t);
    }
    return t;
};
const pushRules = async (node: NodeRow, t: NodeTunnel) => {
    const d = one<DomainRow>('SELECT * FROM domains WHERE id = ?', t.domainId);
    if (!d) throw new UserError('The Cloudflare domain of this node\'s tunnel isn\'t in Settings → Domains any more.');
    await cf(d.token, 'PUT', `/accounts/${t.accountId}/cfd_tunnel/${t.tunnelId}/configurations`, {
        config: { ingress: [...t.rules.map((r) => ({ hostname: r.hostname, service: r.service })), { service: 'http_status:404' }] },
    });
    saveNodeTunnel(node.id, t);
};
const cloudflareRoute = async (target: TunnelTarget) => {
    if (!target.hostname) throw new UserError('Cloudflare Tunnel needs a name: pick one below (on one of the host\'s Cloudflare domains).');
    const node = getNode(target.nodeId);
    if (!node) throw new UserError('That node isn\'t there any more.');
    if (!nodeWays(node).cloudflare) throw new UserError('Cloudflare Tunnel isn\'t offered on this node (Host area → Nodes → Ways to reach it).');
    const d = domainOfName(target.hostname);
    if (!d) throw new UserError(`${target.hostname} isn't on one of the host's Cloudflare domains (Settings → Domains).`);
    const t = await ensureNodeTunnel(node, d);
    //cloudflared runs on the node's own network: the page on its port there
    const service = `http://127.0.0.1:${target.port}`;
    t.rules = [...t.rules.filter((r) => r.key !== target.key && r.hostname !== target.hostname), { hostname: target.hostname, service, key: target.key }];
    await pushRules(node, t);
    //the name: a proxied CNAME to the tunnel (made again, replacing an address record the name had)
    const existing = await cf<any[]>(d.token, 'GET', `/zones/${d.zone_id}/dns_records?name=${encodeURIComponent(target.hostname)}`);
    for (const e of existing ?? []) await cf(d.token, 'DELETE', `/zones/${d.zone_id}/dns_records/${e.id}`);
    await cf(d.token, 'POST', `/zones/${d.zone_id}/dns_records`, { type: 'CNAME', name: target.hostname, content: `${t.tunnelId}.cfargotunnel.com`, ttl: 1, proxied: true, comment: `gmAdmin: ${target.key} (Cloudflare Tunnel)` });
    return { address: `https://${target.hostname}` };
};
const cloudflareUnroute = async (target: TunnelTarget) => {
    const node = getNode(target.nodeId);
    const t = node ? nodeTunnelOf(node.id) : null;
    if (!node || !t) return;
    t.rules = t.rules.filter((r) => r.key !== target.key);
    await pushRules(node, t);
    if (target.hostname) {
        const d = domainOfName(target.hostname);
        if (d) {
            const existing = await cf<any[]>(d.token, 'GET', `/zones/${d.zone_id}/dns_records?type=CNAME&name=${encodeURIComponent(target.hostname)}`).catch(() => []);
            for (const e of existing ?? []) if (String(e.content).endsWith('.cfargotunnel.com')) await cf(d.token, 'DELETE', `/zones/${d.zone_id}/dns_records/${e.id}`).catch(() => { });
        }
    }
};

//MARK: Reaching gmAdmin itself from anywhere (Settings → Reach gmAdmin from anywhere)
type Reach = { way: 'none' | 'playit' | 'cloudflare' | string, hostname?: string };
const reachOf = (): Reach => { try { return JSON.parse(getSetting('reach', '{"way":"none"}')); } catch { return { way: 'none' }; } };
const localNode = () => one<NodeRow>('SELECT * FROM nodes WHERE local = 1 ORDER BY id LIMIT 1');
/** What Settings shows: the way, its address, and what each way needs */
export const reachInfo = async () => {
    const { hostingConfig } = await import('./config');
    const port = hostingConfig.panelPort();
    const node = localNode();
    const playit = node ? await agentRequest<any>(node, 'GET', `/api/sharing/secure?port=${port}`, undefined, 10_000).catch(() => null) : null;
    const r = reachOf();
    return {
        way: r.way, hostname: r.hostname ?? '', address: getSetting('reach_address') || null, panelPort: port,
        playit: { linked: !!playit?.linked, premium: !!playit?.premium, secure: playit?.secure ?? null },
        cloudflare: { domains: cloudflareDomains().map((d) => ({ id: d.id, base: d.prefix ? `${d.prefix}.${d.domain}` : d.domain })), onNode: node ? nodeWays(node).cloudflare : false },
        ext: [...providers.values()].filter((p) => p.carries.includes('http')).map((p) => ({ way: `ext:${p.id}`, name: p.name, from: p.from })),
        agent: !!node,
    };
};
export const setReach = async (input: Reach) => {
    const { hostingConfig } = await import('./config');
    const node = localNode();
    const way = String(input.way ?? 'none');
    if (way === 'none') {
        await closeTunnel('gmadmin');
        setSetting('reach', JSON.stringify({ way: 'none' }));
        run('DELETE FROM settings WHERE key = ?', 'reach_address');
        return reachInfo();
    }
    if (!node) throw new UserError('gmAdmin\'s agent isn\'t installed on this machine, which this needs (Host area → Nodes).');
    let address: string;
    if (way === 'playit') {
        await closeTunnel('gmadmin');
        const p = await agentRequest<any>(node, 'GET', `/api/sharing/secure?port=${hostingConfig.panelPort()}`, undefined, 10_000);
        if (!p?.linked) throw new UserError('playit.gg isn\'t connected on this machine yet (Host area → Sharing online).');
        if (!p?.secure?.address) throw new UserError(`Make the secure address on playit.gg first: a tunnel of type Website (HTTPS), Agent: gmAdmin on this machine, Http Port ${hostingConfig.panelPort()}, TLS Termination: letsencrypt. gmAdmin finds it by itself.`);
        address = String(p.secure.address);
    } else if (way === 'cloudflare' || way.startsWith('ext:')) {
        const hostname = way === 'cloudflare' ? String(input.hostname ?? '').trim().toLowerCase() : undefined;
        if (way === 'cloudflare' && !hostname) throw new UserError('Type the name gmAdmin gets, like panel.example.com.');
        address = await openTunnel(way, { key: 'gmadmin', nodeId: node.id, port: hostingConfig.panelPort(), proto: 'http', name: 'gmAdmin', hostname });
    } else throw new UserError('No such way.');
    setSetting('reach', JSON.stringify({ way, hostname: input.hostname }));
    setSetting('reach_address', address.replace(/\/+$/, ''));
    return reachInfo();
};
