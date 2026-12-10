const modulename = 'WebServer:ServerAddress';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { serverContext } from '@lib/serverContext';
import { all, one, run } from '@modules/Hosting/db';
import { agentOf, agentRequest } from '@modules/Hosting/agent';
import { getNode, getServer, getPoolUsage, setServerPorts, UserError } from '@modules/Hosting/servers';
import { wingsRequest, type NodeRow } from '@modules/Hosting/wings';
import { portFree } from '@modules/Hosting/localNode';
import { syncGmPort } from '@modules/Hosting/hostedServers';
import { getGame } from '@modules/Hosting/games';
import { checkWay, domainPublic, domainsFor, nameOf, namePublic, nodeIpOf, nodeWays, removeName, setHostName, setOwnName, type NameTarget } from '@modules/Hosting/domains';
import consoleFactory from '@lib/console';
const console = consoleFactory(modulename);

/**
 * A game server's Address page: how players reach it (the local network, playit.gg or port forwarding, as its machine
 * offers), its ports (the game's, and extra ones for plugins), and a name (on one of the host's domains, or its own).
 */
type Hosted = { id: number, uuid: string, name: string, node_id: number, owner_id: number, game_id: number, gm_server_id: string, net: string };
const currentHosted = () => {
    const id = serverContext.current()?.id;
    return id ? one<Hosted>('SELECT id, uuid, name, node_id, owner_id, game_id, gm_server_id, net FROM servers WHERE gm_server_id = ?', id) : undefined;
};
const portsOf = (h: Hosted) => all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY id', h.id).map((a) => a.port);
/** Minecraft Java reads the port from an SRV record, so players only type the name */
const srvOf = (h: Hosted) => {
    const game = getGame(h.game_id);
    return game && JSON.parse(game.features || '[]').includes('eula') ? '_minecraft._tcp' : null;
};
const isManager = (ctx: AuthedCtx, h: Hosted) => ctx.admin.isFullAdmin
    || one<{ username: string }>('SELECT username FROM users WHERE id = ?', h.owner_id)?.username?.toLowerCase() === ctx.admin.name.toLowerCase();
const planIdsOf = (userId: number) => all<{ plan_id: number }>('SELECT DISTINCT plan_id FROM subscriptions WHERE user_id = ?', userId).map((r) => r.plan_id);

/** What playit.gg and the router say for this server's ports */
const sharingOf = async (node: NodeRow, ports: number[]) => {
    const [sharing, router] = await Promise.all([
        agentRequest<any>(node, 'GET', '/api/sharing', undefined, 10_000).catch(() => null),
        agentRequest<any>(node, 'GET', '/api/router', undefined, 20_000).catch(() => null),
    ]);
    const tunnels = ((sharing?.tunnels ?? []) as any[]).filter((t) => !t.appId && ports.includes(t.localPort));
    const forwards = ((router?.forwards ?? []) as any[]).filter((f) => ports.includes(f.port));
    return {
        playitLinked: !!sharing?.playit?.linked,
        tunnels: tunnels.map((t) => ({ id: t.id, port: t.localPort, address: t.address as string })),
        forwards: forwards.map((f) => ({ port: f.port, ok: !!f.ok, error: f.error as string | undefined })),
        router: router?.router ?? null,
    };
};

/** Where players connect: the name, playit's address, or the machine's address and port */
const connectOf = (h: Hosted, node: NodeRow, ports: number[], s: Awaited<ReturnType<typeof sharingOf>>) => {
    const main = ports[0];
    const name = nameOf(`server:${h.uuid}`)?.fqdn;
    const tunnel = s.tunnels.find((t) => t.port === main)?.address;
    const direct = h.net === 'forward' && s.router?.external ? `${s.router.external}:${main}` : `${node.public_ip || node.fqdn}:${main}`;
    const way = h.net === 'playit' && tunnel ? tunnel : direct;
    if (!name) return { main: way, also: null };
    //Minecraft finds the port in the SRV record; other games need it after the name
    const port = way.split(':').pop();
    return { main: srvOf(h) ? name : `${name}:${port}`, also: way };
};

/** GET /gmadmin/server-address */
export const serverAddressGet = async (ctx: AuthedCtx) => {
    const h = currentHosted();
    if (!h) return ctx.send({ error: 'This server doesn\'t run on a node.' });
    const node = getNode(h.node_id)!;
    const ports = portsOf(h);
    const s = agentOf(node) ? await sharingOf(node, ports) : { playitLinked: false, tunnels: [], forwards: [], router: null };
    const owner = one<{ id: number }>('SELECT id FROM users WHERE id = ?', h.owner_id);
    return ctx.send({
        way: h.net || 'local',
        ways: nodeWays(node),
        agent: !!agentOf(node),
        ports: ports.map((port, i) => ({ port, main: i === 0 })),
        playitLinked: s.playitLinked,
        tunnels: s.tunnels,
        forwards: s.forwards,
        router: s.router ? { way: s.router.way, external: s.router.external } : null,
        connect: connectOf(h, node, ports, s),
        machineAddress: node.public_ip || node.fqdn,
        name: namePublic(nameOf(`server:${h.uuid}`)),
        domains: domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: owner ? planIdsOf(owner.id) : [] }).map(domainPublic),
        srv: srvOf(h),
        canManage: isManager(ctx, h),
    });
};

/** Applies a way: playit.gg tunnels or router forwards for each port, the ones of the other ways (and old ports) removed */
const applyWay = async (h: Hosted, node: NodeRow, way: string, ports: number[], oldPorts: number[]) => {
    if (!agentOf(node)) {
        if (way !== 'local') throw new UserError('This machine has no gmAdmin agent, which playit.gg and port forwarding need.');
        return;
    }
    const s = await sharingOf(node, [...new Set([...ports, ...oldPorts])]);
    //tunnels: only with playit, only for the current ports
    for (const t of s.tunnels) {
        if (way !== 'playit' || !ports.includes(t.port)) await agentRequest(node, 'DELETE', `/api/sharing/tunnels/${t.id}`).catch(() => { });
    }
    for (const f of s.forwards) {
        if (way !== 'forward' || !ports.includes(f.port)) await agentRequest(node, 'DELETE', `/api/router/forwards/${f.port}`, undefined, 30_000).catch(() => { });
    }
    if (way === 'playit') {
        if (!s.playitLinked) throw new UserError('playit.gg isn\'t connected on this machine yet (Host area → Sharing online).');
        for (const [i, port] of ports.entries()) {
            if (s.tunnels.some((t) => t.port === port)) continue;
            await agentRequest(node, 'POST', '/api/sharing/ports', { name: ports.length > 1 ? `${h.name} (${i + 1})` : h.name, port, proto: 'both' }, 60_000);
        }
    } else if (way === 'forward') {
        for (const port of ports) {
            if (s.forwards.some((f) => f.port === port && f.ok)) continue;
            await agentRequest(node, 'POST', '/api/router/forwards', { name: h.name, port, proto: 'both' }, 30_000);
        }
    }
};

/** What a name points to now: playit's address (CNAME) or the machine (A), with the game's port */
const nameTarget = async (h: Hosted, node: NodeRow, ports: number[]): Promise<NameTarget> => {
    const main = ports[0];
    if (h.net === 'playit' && agentOf(node)) {
        const s = await sharingOf(node, ports);
        const addr = s.tunnels.find((t) => t.port === main)?.address;
        if (addr) {
            const [host, port] = addr.split(':');
            return { cname: host, port: Number(port) || main, srv: srvOf(h) ?? undefined };
        }
    }
    const ip = await nodeIpOf(node);
    if (!ip) throw new UserError('The machine\'s address isn\'t known yet (Host area → Nodes → its address for players).');
    return { ip, port: main, srv: srvOf(h) ?? undefined };
};

/**
 * PUT /gmadmin/server-address { way?, ports?: number[], name?: { kind: 'none' | 'host' | 'own', domainId?, label?, fqdn? } }
 */
export const serverAddressSave = async (ctx: AuthedCtx) => {
    const h = currentHosted();
    if (!h) return ctx.send({ error: 'This server doesn\'t run on a node.' });
    if (!isManager(ctx, h)) return ctx.send({ error: 'Only the server\'s owner (and the host) can change how it is reached.' });
    const b = (ctx.request.body ?? {}) as any;
    const node = getNode(h.node_id)!;
    try {
        const oldPorts = portsOf(h);
        let ports = oldPorts;
        //ports: the game's first, then extra ones; each free on the machine
        if (Array.isArray(b.ports)) {
            ports = b.ports.map(Number);
            if (!ports.length) throw new UserError('The server needs its game port.');
            if (new Set(ports).size !== ports.length) throw new UserError('A port is in the list twice.');
            for (const p of ports) if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new UserError(`${p} isn't a port a server can have (1024 to 65535).`);
            if (ports.join(',') !== oldPorts.join(',')) {
                const owner = one<any>('SELECT * FROM users WHERE id = ?', h.owner_id);
                if (!ctx.admin.isFullAdmin && owner?.limit_ports !== null && owner?.limit_ports !== undefined) {
                    const used = getPoolUsage(owner.id, h.id).ports;
                    if (used + ports.length > owner.limit_ports) throw new UserError(`Not enough ports left: ${Math.max(0, owner.limit_ports - used)} free of ${owner.limit_ports}.`);
                }
                for (const p of ports) {
                    if (oldPorts.includes(p)) continue;
                    if (node.local && !await portFree(p)) throw new UserError(`Port ${p} is used by something else on this machine.`);
                }
                setServerPorts(getServer(h.id)!, ports);
                syncGmPort(h.gm_server_id, ports[0]);
                //Wings gets the new ports (the server uses them from its next start)
                await wingsRequest(node, 'POST', `/api/servers/${h.uuid}/sync`, {}).catch(() => { });
                if (!txCore.fxRunner.isIdle) txCore.fxRunner.restartServer('the ports changed', ctx.admin.name).catch(() => { });
                ctx.admin.logAction(`Changed the ports: ${ports.join(', ')}.`);
            }
        }
        const before = h.net || 'local';
        const way = ['local', 'playit', 'forward'].includes(b.way) ? b.way : before;
        if (way !== before || ports.join(',') !== oldPorts.join(',')) {
            if (way !== before) checkWay(node, way);
            await applyWay(h, node, way, ports, oldPorts);
            run('UPDATE servers SET net = ? WHERE id = ?', way, h.id);
            h.net = way;
            if (way !== before) ctx.admin.logAction(`Changed how players reach it: ${way === 'local' ? 'the local network' : way === 'playit' ? 'playit.gg' : 'port forwarding'}.`);
        }
        //the name: made (or made again, since the address or port may have changed)
        const target = `server:${h.uuid}`;
        const ways = nodeWays(node);
        if (b.name?.kind === 'none') {
            await removeName(target);
        } else if (b.name?.kind === 'host') {
            if (!ways.hostDomains) throw new UserError('Names on the host\'s domains aren\'t offered on this machine.');
            const owner = one<{ id: number }>('SELECT id FROM users WHERE id = ?', h.owner_id);
            const allowed = domainsFor({ isHost: ctx.admin.isFullAdmin, planIds: owner ? planIdsOf(owner.id) : [] });
            if (!allowed.some((d) => d.id === Number(b.name.domainId))) throw new UserError('That domain isn\'t offered to you.');
            const fqdn = await setHostName(target, Number(b.name.domainId), b.name.label, await nameTarget(h, node, ports));
            ctx.admin.logAction(`Named it ${fqdn}.`);
        } else if (b.name?.kind === 'own') {
            if (!ways.ownDomains) throw new UserError('Own domains aren\'t offered on this machine.');
            const fqdn = await setOwnName(target, b.name.fqdn, await nameTarget(h, node, ports));
            ctx.admin.logAction(`Named it ${fqdn}.`);
        } else if (nameOf(target)?.domain_id && (Array.isArray(b.ports) || b.way)) {
            //the way or the ports changed: the records follow
            const n = nameOf(target)!;
            const label = n.fqdn.split('.')[0];
            await setHostName(target, n.domain_id!, label, await nameTarget(h, node, ports));
        }
        return ctx.send({ success: true });
    } catch (error) {
        if (!(error instanceof UserError)) console.warn(`Address of ${h.name}: ${(error as Error).message}`);
        return ctx.send({ error: (error as Error).message });
    }
};

/**
 * GET /gmadmin/ports/check?port=&proto=&app=<app id> (else this server): who has a port on the machine, and a free
 * one near it (for the number filled in when adding a port)
 */
export const portCheck = async (ctx: AuthedCtx) => {
    const q = ctx.query as Record<string, string | undefined>;
    const proto = q.proto === 'udp' ? 'udp' : 'tcp';
    const port = Number(q.port) || 0;
    let node: NodeRow | undefined, agentApp = '', self = 0;
    if (q.app) {
        const { getApp, appPermsFor } = await import('@modules/Hosting/apps');
        const app = getApp(String(q.app));
        if (!app || !(await appPermsFor(app, { name: ctx.admin.name, isFullAdmin: ctx.admin.isFullAdmin })).includes('app.settings')) return ctx.send({ error: 'No such app.' });
        node = getNode(app.node_id);
        agentApp = app.agent_id;
    } else {
        const h = currentHosted();
        if (!h || !isManager(ctx, h)) return ctx.send({ error: 'No such server.' });
        node = getNode(h.node_id);
        self = h.id;
    }
    if (!node) return ctx.send({ error: 'No such machine.' });
    //a game server's port (also while it is stopped)
    const serverOn = (p: number) => one<{ name: string, id: number }>('SELECT s.name, s.id FROM allocations a JOIN servers s ON s.id = a.server_id WHERE a.node_id = ? AND a.port = ?', node!.id, p);
    const ask = async (p: number, near: number) => agentOf(node!)
        ? agentRequest<{ by: string, free: number }>(node!, 'GET', `/api/ports/check?${new URLSearchParams({ port: String(p), near: String(near), proto, app: agentApp })}`, undefined, 10_000)
        : { by: '', free: near };
    try {
        const out = await ask(port, port || Number(q.near) || 25565);
        const s = port ? serverOn(port) : undefined;
        let by = out.by;
        if (s && s.id !== self) by = `the game server ${s.name}`;
        //the free one: not a game server's either
        let free = out.free;
        for (let i = 0; i < 50 && free && serverOn(free) && serverOn(free)!.id !== self; i++) free = (await ask(0, free + 1)).free;
        return ctx.send({ by, free });
    } catch (error) {
        return ctx.send({ error: (error as Error).message });
    }
};
