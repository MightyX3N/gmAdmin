import { addShared, editShared, listShared, recipePlans, recipeSettings, removeShared, saveRecipeSettings, sharedPublic } from '../sharedFolders';
import { serverContext } from '@lib/serverContext';
import { hostingEnabled } from '../accounts';
import { createHostedServer, removeHostedServer } from '../hostedServers';
import crypto from 'node:crypto';
import Router from '@koa/router';
import type Koa from 'koa';
import { all, getSetting, one, run, setSetting, tx } from '../db';
import { createApiKey, randomToken, requireAuth, type AuthState } from '../auth';
import { getGame, getLibrary, importFromLibrary, listGames, parseEgg, upsertGame } from '../games';
import { UserError, createServer, deleteServer, getServer, serverPublic, setSuspended, updateServer } from '../servers';
import { createUser, deleteUser, getUser, listUsers, updateUser, userPublic } from '../users';
import { WEBHOOK_EVENTS, deliver } from '../webhooks';
import { buildNodeConfig, DEFAULT_WINGS_PORT, isGmodGame, nodeBaseUrl, nodeStarting, wingsRequest, type NodeRow } from '../wings';
import { kindsForGame } from '@routes/gmadmin/content';
import { agentOf, agentRequest } from '../agent';
import { addDomain, defaultWays, domainPublic, editDomain, listDomains, nodeWays, removeDomain, setDefaultWays, setNodeWays } from '../domains';
import { gamePublic, handle } from './client';
import { hostingConfig, machineLanIp } from '../config';
import { BUILTIN, gameSources, presetSources } from '../playerSources';
import { blocksToBbcode, blocksToHtml, cleanPagePath, listPages, renderSitePage, seedPages, siteLanding, type Block, type PageRow } from '../sitePages';
import { forgetRecipe, listRecipeIndex, loadRecipe, parseRecipe, recipeLibraryEntry, recipesOff, recipeText, type Recipe } from '../recipes';
import got from '@lib/got';
import { steamLoginEnabled } from '@routes/authentication/loginMethods';
import { txHostConfig } from '@core/globalData';
import { checkPlayerAddress, createLocalNode, localNodeState, nodeMachine } from '../localNode';
import { capacityOf, defaultGroupId, headroomOf, measuredOf, measureNodeNow } from '../nodeHealth';
import { cleanJoins, joinCommand, newJoinCode, type JoinRow } from './join';
import { addShopRoutes } from './shopAdmin';
import { addAccountRoutes, addRoleRoutes } from './rolesAdmin';
import { checkForUpdates, startUpdate, updateStatus } from '../updates';
import { builtinExtensions, setDiscordStatus } from '../builtinExtensions';
import { saveSmtp, sendTestMail, smtpSettings } from '../email';

/**
 * Host admin API. The same routes are served twice:
 * /api/admin for gmAdmin page (session) and /api/application for billing systems (application API key).
 */
const actorOf = (ctx: Koa.Context) => {
    const auth = ctx.state.auth as AuthState;
    return { user: auth.user, isAdmin: true, ip: ctx.ip };
};
const body = (ctx: Koa.Context) => (ctx.request.body ?? {}) as any;

const nodePublic = (n: NodeRow) => {
    const usage = one<any>(`SELECT COALESCE(SUM(CASE WHEN state IN ('starting','running','stopping') THEN memory ELSE 0 END), 0) AS memory,
        COALESCE(SUM(disk), 0) AS disk, COUNT(*) AS servers FROM servers WHERE node_id = ?`, n.id);
    const ports = one<any>('SELECT COUNT(*) AS total, SUM(CASE WHEN server_id IS NULL THEN 1 ELSE 0 END) AS free FROM allocations WHERE node_id = ?', n.id);
    return {
        id: n.id,
        uuid: n.uuid,
        name: n.name,
        fqdn: n.fqdn,
        scheme: n.scheme,
        daemonPort: n.daemon_port,
        sftpPort: n.sftp_port,
        publicIp: n.public_ip,
        memory: n.memory,
        disk: n.disk,
        acceptsNew: !!n.accepts_new,
        local: !!n.local,
        autoPorts: !!n.auto_ports,
        //gmAdmin's address changed since this node's config was made: Wings still calls the old one
        configOutdated: !n.local && !!n.config_remote && n.config_remote !== hostingConfig.publicUrl(),
        configRemote: n.config_remote ?? null,
        usage: { memoryRunning: usage.memory, disk: usage.disk, servers: usage.servers },
        ports: { total: ports.total ?? 0, free: ports.free ?? 0 },
        groupId: n.group_id ?? null,
        groupName: n.group_id ? one<{ name: string }>('SELECT name FROM node_groups WHERE id = ?', n.group_id)?.name ?? null : null,
        autoSize: !!n.auto_size,
        //how servers and apps on it can be reached
        ways: nodeWays(n as any),
        //gmAdmin's own ports on it (named when an app asks for one of them)
        ownPorts: {
            panel: n.local ? txHostConfig.txaPort : null,
            agent: (() => { try { const u = agentOf(n)?.url; return u ? Number(new URL(u).port) || null : null; } catch { return null; } })(),
            wings: n.daemon_port, sftp: n.sftp_port,
        },
        headroomOff: !!n.headroom_off,
        wholeAllowed: !!n.whole_allowed,
        wholeUser: n.whole_user_id ? { id: n.whole_user_id, username: one<{ username: string }>('SELECT username FROM users WHERE id = ?', n.whole_user_id)?.username ?? '?', since: n.whole_since ?? null } : null,
        measured: ((m) => m && !m.online ? { ...m, starting: nodeStarting(n) } : m)(measuredOf(n)),
        headroom: headroomOf(n),
        cpu: n.cpu,
        //ports servers use here, next to each other as ranges, with the server's name
        portsInUse: (() => {
            const rows = all<{ port: number, name: string }>(`SELECT a.port, s.name FROM allocations a JOIN servers s ON s.id = a.server_id
                WHERE a.node_id = ? ORDER BY s.name, a.port`, n.id);
            const out: { ports: string, server: string }[] = [];
            for (const r of rows) {
                const last = out.at(-1);
                const end = last && last.server === r.name ? Number(last.ports.split('–').at(-1)) : NaN;
                if (last && end + 1 === r.port) last.ports = `${last.ports.split('–')[0]}–${r.port}`;
                else out.push({ ports: String(r.port), server: r.name });
            }
            return out.sort((a, b) => parseInt(a.ports) - parseInt(b.ports));
        })(),
    };
};

const parsePorts = (input: unknown) => {
    const out = new Set<number>();
    for (const part of String(input ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
        const m = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
        if (!m) throw new UserError(`"${part}" is not a port or a range like 27015-27030.`);
        const from = Number(m[1]);
        const to = Number(m[2] ?? m[1]);
        if (from < 1024 || to > 65535 || to < from) throw new UserError(`"${part}" must be between 1024 and 65535.`);
        if (to - from > 2000) throw new UserError('Add at most 2000 ports at a time.');
        for (let p = from; p <= to; p++) out.add(p);
    }
    if (!out.size) throw new UserError('Give at least one port.');
    return [...out];
};

const nodeInput = (b: any, existing?: NodeRow) => {
    //gmAdmin set up Wings on its own machine: how it reaches it is not up to the form
    if (existing?.local) b = { ...b, fqdn: existing.fqdn, scheme: existing.scheme, daemonPort: existing.daemon_port, sftpPort: existing.sftp_port };
    const name = String(b.name ?? existing?.name ?? '').trim();
    if (!name) throw new UserError('Give the node a name.');
    const fqdn = String(b.fqdn ?? existing?.fqdn ?? '').trim();
    if (!/^[A-Za-z0-9.-]+$/.test(fqdn)) throw new UserError('The address must be a domain or IP gmAdmin can reach, like node1.example.com.');
    const scheme = (b.scheme ?? existing?.scheme ?? 'http') === 'https' ? 'https' : 'http';
    const num = (v: unknown, fallback: number | undefined, label: string, min = 1) => {
        const n = Number(v ?? fallback);
        if (!Number.isInteger(n) || n < min) throw new UserError(`Invalid ${label}.`);
        return n;
    };
    return {
        name,
        fqdn,
        scheme,
        daemonPort: num(b.daemonPort, existing?.daemon_port ?? DEFAULT_WINGS_PORT, 'Wings port'),
        sftpPort: num(b.sftpPort, existing?.sftp_port ?? 2022, 'SFTP port'),
        publicIp: (() => {
            const ip = String(b.publicIp ?? existing?.public_ip ?? '0.0.0.0').trim() || '0.0.0.0';
            if (ip !== '0.0.0.0') checkPlayerAddress(ip);
            return ip;
        })(),
        memory: num(b.memory, existing?.memory, 'RAM'),
        disk: num(b.disk, existing?.disk, 'storage'),
        acceptsNew: b.acceptsNew !== undefined ? !!b.acceptsNew : (existing ? !!existing.accepts_new : true),
    };
};

const webhookPublic = (w: any) => ({
    id: w.id,
    url: w.url,
    description: w.description,
    events: JSON.parse(w.events),
    enabled: !!w.enabled,
    lastStatus: w.last_status,
    createdAt: w.created_at,
});

export const addRoutes = (r: Router) => {
    addShopRoutes(r);
    addRoleRoutes(r);
    addAccountRoutes(r);
    //MARK: Users
    r.get('/users', handle(() => listUsers().map(userPublic)));

    /**
     * Everything for the host's overview: each node's live usage (from its Wings) and each server's,
     * with its owner, node and ports
     */
    r.get('/overview', handle(async () => {
        const nodes = all<NodeRow>('SELECT * FROM nodes ORDER BY local DESC, name COLLATE NOCASE');
        const nodeOut = await Promise.all(nodes.map(async (n) => {
            const pub = nodePublic(n);
            try {
                const u = await wingsRequest<any>(n, 'GET', '/api/system/utilization', undefined, 5000);
                return {
                    ...pub, online: true,
                    live: {
                        cpuPercent: Number(u?.cpu_percent) || 0,
                        memoryUsed: Math.round((u?.memory_used ?? 0) / 1024 ** 2), memoryTotal: Math.round((u?.memory_total ?? 0) / 1024 ** 2),
                        diskUsed: Math.round((u?.disk_used ?? 0) / 1024 ** 2), diskTotal: Math.round((u?.disk_total ?? 0) / 1024 ** 2),
                    },
                };
            } catch (error) {
                return { ...pub, online: false, starting: nodeStarting(n), live: null, error: (error as Error).message };
            }
        }));
        const servers = all<any>('SELECT id, uuid, node_id, owner_id, memory, disk, cpu FROM servers ORDER BY name COLLATE NOCASE');
        const byNode = new Map(nodes.map((n) => [n.id, n]));
        const serverOut = await Promise.all(servers.map(async (srv) => {
            const node = byNode.get(srv.node_id);
            const ports = all<{ port: number }>('SELECT port FROM allocations WHERE server_id = ? ORDER BY port', srv.id).map((a) => a.port);
            let live: any = null;
            if (node) {
                try {
                    const d = await wingsRequest<any>(node, 'GET', `/api/servers/${srv.uuid}`, undefined, 5000);
                    const u = d?.utilization ?? {};
                    live = { cpu: Number(u.cpu_absolute) || 0, memoryUsed: Math.round((u.memory_bytes ?? 0) / 1024 ** 2), diskUsed: Math.round((u.disk_bytes ?? 0) / 1024 ** 2) };
                } catch { }
            }
            return {
                ...serverPublic(srv.id),
                ports, live,
            };
        }));
        return {
            nodes: nodeOut,
            servers: serverOut,
            accounts: one<{ c: number }>('SELECT COUNT(*) AS c FROM users')?.c ?? 0,
        };
    }));
    r.get('/users/external/:externalId', handle((ctx) => {
        const u = one<any>('SELECT * FROM users WHERE external_id = ?', ctx.params.externalId);
        if (!u) throw new UserError('User not found.');
        return userPublic(u);
    }));
    r.get('/users/:id', handle((ctx) => {
        const u = getUser(Number(ctx.params.id));
        if (!u) throw new UserError('User not found.');
        return userPublic(u);
    }));
    r.post('/users', handle(async (ctx) => userPublic(await createUser(body(ctx)))));
    r.patch('/users/:id', handle(async (ctx) => {
        const u = getUser(Number(ctx.params.id));
        if (!u) throw new UserError('User not found.');
        const b = body(ctx);
        const auth = ctx.state.auth as AuthState;
        if (u.id === auth.user.id && b.isAdmin === false) throw new UserError('You can\'t remove your own admin access.');
        return userPublic(await updateUser(u, b));
    }));
    r.delete('/users/:id', handle((ctx) => {
        const u = getUser(Number(ctx.params.id));
        if (!u) throw new UserError('User not found.');
        if (u.id === (ctx.state.auth as AuthState).user.id) throw new UserError('You can\'t delete yourself.');
        deleteUser(u);
        return { success: true };
    }));

    //MARK: Nodes
    r.get('/local-node', handle((ctx) => localNodeState(ctx.hostname)));
    r.post('/local-node', handle((ctx) => createLocalNode(body(ctx), parsePorts)));
    r.get('/nodes', handle(() => all<NodeRow>('SELECT * FROM nodes ORDER BY name COLLATE NOCASE').map(nodePublic)));
    r.post('/nodes', handle((ctx) => {
        const n = nodeInput(body(ctx));
        //until ports are added, servers there get free ports picked for them
        const res = run(`INSERT INTO nodes (uuid, name, fqdn, scheme, daemon_port, sftp_port, public_ip, token_id, token,
            memory, disk, accepts_new, created_at, auto_ports) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        crypto.randomUUID(), n.name, n.fqdn, n.scheme, n.daemonPort, n.sftpPort, n.publicIp,
        randomToken(12).replace(/[^A-Za-z0-9]/g, '').slice(0, 16), randomToken(48), n.memory, n.disk, n.acceptsNew ? 1 : 0, Date.now());
        return nodePublic(one<NodeRow>('SELECT * FROM nodes WHERE id = ?', Number(res.lastInsertRowid))!);
    }));
    const getNodeOr404 = (ctx: Koa.Context) => {
        const n = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', Number(ctx.params.id));
        if (!n) throw new UserError('Node not found.');
        return n;
    };
    r.put('/nodes/:id/ways', handle((ctx) => {
        const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', Number(ctx.params.id));
        if (!node) throw new UserError('No such node.');
        return { ways: setNodeWays(node.id, body(ctx).ways ?? {}) };
    }));
    //MARK: Domains (Settings → Domains)
    r.get('/domains', handle(() => ({ domains: listDomains().map(domainPublic), defaultWays: defaultWays() })));
    r.post('/domains', handle(async (ctx) => {
        await addDomain(body(ctx));
        return { success: true };
    }));
    r.patch('/domains/:id', handle((ctx) => {
        editDomain(Number(ctx.params.id), body(ctx));
        return { success: true };
    }));
    r.delete('/domains/:id', handle(async (ctx) => {
        await removeDomain(Number(ctx.params.id));
        return { success: true };
    }));
    r.put('/default-ways', handle((ctx) => {
        setDefaultWays(body(ctx).ways ?? {});
        return { defaultWays: defaultWays() };
    }));
    r.get('/nodes/:id', handle(async (ctx) => {
        const n = getNodeOr404(ctx);
        const allocations = all<any>(`SELECT a.id, a.ip, a.port, a.server_id AS serverId, s.name AS serverName, a.app_id AS appId, ap.name AS appName,
                a.pool_id AS poolId, p.label AS poolLabel, u.username AS poolUser, a.notes
                FROM allocations a LEFT JOIN servers s ON s.id = a.server_id LEFT JOIN apps ap ON ap.id = a.app_id
                LEFT JOIN pools p ON p.id = a.pool_id LEFT JOIN users u ON u.id = p.user_id WHERE a.node_id = ? ORDER BY a.ip, a.port`, n.id);
        //free ones something else on the machine took since they were added
        const free = allocations.filter((a) => !a.serverId && !a.appId).map((a) => a.port);
        const taken: Record<number, string> = free.length && agentOf(n)
            ? (await agentRequest<{ taken: Record<number, string> }>(n, 'POST', '/api/ports/taken', { ports: free }, 30_000).catch(() => ({ taken: {} }))).taken
            : {};
        const { nodeIps, machineIpsOf } = await import('../nodePools');
        return {
            ...nodePublic(n),
            ips: nodeIps(n, await machineIpsOf(n)),
            allocations: allocations.map((a) => ({ ...a, takenBy: !a.serverId && !a.appId ? taken[a.port] ?? null : null })),
        };
    }));
    r.get('/nodes/:id/config', handle((ctx) => {
        const n = getNodeOr404(ctx);
        //remember which address this node's Wings will call and accept the console from
        const remoteUrl = hostingConfig.publicUrl();
        run('UPDATE nodes SET config_remote = ? WHERE id = ?', remoteUrl, n.id);
        return { yaml: buildNodeConfig(n, remoteUrl) };
    }));
    r.get('/nodes/:id/machine', handle(async (ctx) => nodeMachine(getNodeOr404(ctx))));
    r.get('/nodes/:id/status', handle(async (ctx) => {
        const n = getNodeOr404(ctx);
        try {
            const info = await wingsRequest<any>(n, 'GET', '/api/system', undefined, 5000);
            return { online: true, version: info?.version, info };
        } catch (error) {
            return { online: false, starting: nodeStarting(n), error: (error as Error).message, url: nodeBaseUrl(n) };
        }
    }));
    r.patch('/nodes/:id', handle((ctx) => {
        const existing = getNodeOr404(ctx);
        const b = body(ctx);
        const n = nodeInput(b, existing);
        run(`UPDATE nodes SET name = ?, fqdn = ?, scheme = ?, daemon_port = ?, sftp_port = ?, public_ip = ?, memory = ?,
            disk = ?, accepts_new = ? WHERE id = ?`, n.name, n.fqdn, n.scheme, n.daemonPort, n.sftpPort, n.publicIp,
        n.memory, n.disk, n.acceptsNew ? 1 : 0, existing.id);
        if (b.groupId !== undefined) {
            if (!one('SELECT id FROM node_groups WHERE id = ?', Number(b.groupId))) throw new UserError('No such node class.');
            run('UPDATE nodes SET group_id = ? WHERE id = ?', Number(b.groupId), existing.id);
        }
        if (b.headroomOff !== undefined) run('UPDATE nodes SET headroom_off = ? WHERE id = ?', b.headroomOff ? 1 : 0, existing.id);
        if (b.wholeAllowed !== undefined) run('UPDATE nodes SET whole_allowed = ? WHERE id = ?', b.wholeAllowed ? 1 : 0, existing.id);
        if (b.autoSize !== undefined) run('UPDATE nodes SET auto_size = ? WHERE id = ?', b.autoSize ? 1 : 0, existing.id);
        //its size follows the new choices right away
        const fresh = getNodeOr404(ctx);
        if (fresh.auto_size && measuredOf(fresh)) {
            const cap = capacityOf(fresh);
            run('UPDATE nodes SET memory = ?, disk = ?, cpu = ? WHERE id = ?', cap.memory, cap.disk, cap.cpu, fresh.id);
        }
        return nodePublic(getNodeOr404(ctx));
    }));
    r.post('/nodes/:id/measure', handle(async (ctx) => {
        await measureNodeNow(getNodeOr404(ctx).id);
        return nodePublic(getNodeOr404(ctx));
    }));

    //MARK: Node groups
    //MARK: Node classes (node groups; their prices are set in Pricing)
    r.get('/node-groups', handle(() => all<{ id: number, name: string, prices: string }>('SELECT id, name, prices FROM node_groups ORDER BY sort, id').map((g) => ({
        id: g.id, name: g.name,
        nodes: all<{ id: number, name: string }>('SELECT id, name FROM nodes WHERE group_id = ? ORDER BY name COLLATE NOCASE', g.id),
        //what access costs (none: included for everyone)
        prices: JSON.parse(g.prices || '{}'),
    }))));
    const groupName = (v: unknown, id?: number) => {
        const name = String(v ?? '').trim().slice(0, 40);
        if (!name) throw new UserError('Give the node class a name.');
        const other = one<{ id: number }>('SELECT id FROM node_groups WHERE name = ? COLLATE NOCASE', name);
        if (other && other.id !== id) throw new UserError(`There is already a node class called ${name}.`);
        return name;
    };
    r.post('/node-groups', handle((ctx) => {
        const res = run('INSERT INTO node_groups (name, sort, created_at) VALUES (?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM node_groups), ?)', groupName(body(ctx).name), Date.now());
        return { id: Number(res.lastInsertRowid) };
    }));
    r.patch('/node-groups/:id', handle((ctx) => {
        const id = Number(ctx.params.id);
        if (!one('SELECT id FROM node_groups WHERE id = ?', id)) throw new UserError('No such node class.');
        run('UPDATE node_groups SET name = ? WHERE id = ?', groupName(body(ctx).name, id), id);
        return { success: true };
    }));
    r.delete('/node-groups/:id', handle((ctx) => {
        const id = Number(ctx.params.id);
        const count = one<{ c: number }>('SELECT COUNT(*) AS c FROM nodes WHERE group_id = ?', id)?.c ?? 0;
        if (count) throw new UserError('Put its nodes in another class first.');
        if ((one<{ c: number }>('SELECT COUNT(*) AS c FROM node_groups')?.c ?? 0) <= 1) throw new UserError('There must be at least one node class.');
        run('DELETE FROM node_groups WHERE id = ?', id);
        return { success: true };
    }));

    //MARK: Adding a machine
    r.post('/node-joins', handle((ctx) => {
        const b = body(ctx);
        const name = String(b.name ?? '').trim().slice(0, 40);
        if (!/^[\w .-]{1,40}$/.test(name)) throw new UserError('Give the node a name: letters, numbers, spaces, dots and dashes.');
        const groupId = b.groupId ? Number(b.groupId) : defaultGroupId();
        if (!one('SELECT id FROM node_groups WHERE id = ?', groupId)) throw new UserError('No such node class.');
        if (!/^https?:\/\//.test(hostingConfig.publicUrl())) throw new UserError('Set gmAdmin\'s public address in Settings first: the new machine calls it.');
        cleanJoins();
        const j = newJoinCode(name, groupId);
        return { code: j.code, expiresAt: j.expiresAt, command: joinCommand(j.code), publicUrl: hostingConfig.publicUrl() };
    }));
    r.get('/node-joins/:code', handle((ctx) => {
        const j = one<JoinRow>('SELECT * FROM node_joins WHERE code = ?', String(ctx.params.code));
        if (!j) throw new UserError('No such command.');
        if (!j.node_id) return { status: j.expires_at < Date.now() ? 'expired' : 'waiting' };
        const n = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', j.node_id);
        if (!n) return { status: 'expired' };
        const m = measuredOf(n);
        return { status: m?.online ? 'online' : 'joined', nodeId: n.id, name: n.name };
    }));
    r.delete('/nodes/:id', handle((ctx) => {
        const n = getNodeOr404(ctx);
        const count = one<any>('SELECT COUNT(*) AS c FROM servers WHERE node_id = ?', n.id).c;
        if (count) throw new UserError(`Move or delete the ${count} server(s) on this node first.`);
        run('DELETE FROM nodes WHERE id = ?', n.id);
        return { success: true };
    }));
    //allocations: the IP:ports the host gives out (to pools, and to its own servers). Ports something on the machine
    //uses already are left out, and named.
    r.post('/nodes/:id/allocations', handle(async (ctx) => {
        const n = getNodeOr404(ctx);
        const b = body(ctx);
        const ip = String(b.ip ?? '0.0.0.0').trim();
        if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) throw new UserError('The IP must look like 0.0.0.0 or 203.0.113.5.');
        const ports = parsePorts(b.ports);
        const taken: Record<number, string> = agentOf(n)
            ? (await agentRequest<{ taken: Record<number, string> }>(n, 'POST', '/api/ports/taken', { ports }, 60_000).catch(() => ({ taken: {} }))).taken
            : {};
        const known = new Set(all<{ port: number }>('SELECT port FROM allocations WHERE node_id = ?', n.id).map((a) => a.port));
        let added = 0;
        const skipped: { port: number, by: string }[] = [];
        tx(() => {
            for (const port of ports) {
                //a port gmAdmin gave out itself shows as taken by its server's container: it's already listed then
                if (taken[port] && !known.has(port)) {
                    skipped.push({ port, by: taken[port] });
                    continue;
                }
                const res = run('INSERT OR IGNORE INTO allocations (node_id, ip, port) VALUES (?, ?, ?)', n.id, ip, port);
                added += Number(res.changes);
            }
        });
        if (b.alias !== undefined && ip !== '0.0.0.0') {
            const { saveNodeIp } = await import('../nodePools');
            saveNodeIp(n.id, ip, { alias: String(b.alias) });
        }
        return { added, skipped };
    }));
    r.delete('/nodes/:id/allocations/:allocId', handle((ctx) => {
        const n = getNodeOr404(ctx);
        const a = one<any>('SELECT * FROM allocations WHERE id = ? AND node_id = ?', Number(ctx.params.allocId), n.id);
        if (!a) throw new UserError('Port not found.');
        if (a.server_id || a.app_id) throw new UserError('A server or app is using that port.');
        if (a.pool_id) throw new UserError('That port is given to a pool. Take it back from the pool first.');
        run('DELETE FROM allocations WHERE id = ?', a.id);
        return { success: true };
    }));

    //MARK: Games
    r.get('/games', handle(() => listGames().map((g) => gamePublic(g, true))));
    r.get('/games/library', handle(() => {
        const installed = new Set(all<{ uuid: string }>('SELECT uuid FROM games').map((g) => g.uuid));
        return getLibrary(hostingConfig.eggsDir).map((e) => ({ ...e, installed: installed.has(e.uuid) }));
    }));
    r.post('/games/library/import', handle((ctx) => {
        const files = body(ctx).files;
        if (!Array.isArray(files) || !files.length) throw new UserError('Pick at least one game.');
        const ids = tx(() => files.map((f: string) => importFromLibrary(hostingConfig.eggsDir, String(f))));
        return { imported: ids.length };
    }));
    r.post('/games/import', handle((ctx) => {
        const b = body(ctx);
        let egg;
        try {
            egg = parseEgg(String(b.egg ?? ''), String(b.fileName ?? 'egg.json'));
        } catch (error) {
            throw new UserError(`Could not read the egg: ${(error as Error).message}`);
        }
        const id = upsertGame(egg, { category: b.category ? String(b.category) : undefined, source: 'Uploaded' });
        return gamePublic(getGame(id)!, true);
    }));
    /** Recipes: gmAdmin's own and the host's, with whether each is offered */
    r.get('/recipes', handle(async () => {
        const off = recipesOff();
        const out = [];
        for (const entry of await listRecipeIndex()) {
            const row = one<{ yaml: string, url: string | null }>('SELECT yaml, url FROM recipes WHERE id = ?', entry.id);
            let recipe: Recipe | null = null, error: string | null = null;
            try { recipe = await loadRecipe(entry.id); } catch (e) { error = (e as Error).message; }
            const lib = recipe ? recipeLibraryEntry(recipe) : undefined;
            let text: string | null = row?.yaml ?? null;
            if (text === null) { try { text = await recipeText(entry); } catch { } }
            out.push({
                id: entry.id, name: recipe?.name ?? entry.name, description: recipe?.description ?? entry.description,
                game: recipe?.app ? `App · ${recipe.app.charAt(0).toUpperCase()}${recipe.app.slice(1)}` : lib?.name ?? recipe?.game ?? null,
                on: !off.includes(entry.id),
                //changed: gmAdmin's recipe with the host's changes
                origin: entry.base ? 'changed' : row ? (row.url ? 'link' : 'yours') : 'gmadmin',
                url: row?.url ?? null, yaml: text, error,
                //its folders and plan-only, and what the host set for them (the Edit page)
                slots: recipe?.slots ?? [], planOnly: recipe?.planOnly ?? null,
                settings: recipeSettings(entry.id), plans: recipe ? recipePlans(recipe) : null,
            });
        }
        return out;
    }));
    const saveRecipe = async (yamlText: string, url: string | null, keepId?: string) => {
        const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'recipe';
        let parsed: Recipe;
        try { parsed = parseRecipe('check', yamlText); } catch (e) { throw new UserError((e as Error).message); }
        if (parsed.pool) {
            //a pool recipe: each part's game must be in the library, and each recipe it uses must be there
            const index = await listRecipeIndex();
            for (const part of parsed.pool.parts) {
                if (part.game && !recipeLibraryEntry({ game: part.game })) throw new UserError(`The game of ${part.key} (${part.game}) isn't in the game library.`);
                if (part.recipe && !index.some((e) => e.id === part.recipe)) throw new UserError(`The recipe of ${part.key} (${part.recipe}) isn't there.`);
            }
        } else if (!parsed.app && !recipeLibraryEntry(parsed)) throw new UserError(`The recipe's game (${parsed.game}) isn't in the game library.`);
        let id = keepId ?? slug(parsed.name);
        if (!keepId) {
            let n = 2;
            const base = id;
            //never the id of another recipe, gmAdmin's included
            const taken = new Set((await listRecipeIndex()).map((e) => e.id));
            while (taken.has(id)) id = `${base}-${n++}`;
        }
        run(`INSERT INTO recipes (id, yaml, url, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET yaml = excluded.yaml, url = excluded.url`, id, yamlText, url, Date.now());
        forgetRecipe(id);
        return { id };
    };
    r.post('/recipes', handle(async (ctx) => {
        const b = body(ctx);
        if (typeof b.url === 'string' && b.url.trim()) {
            const url = b.url.trim();
            if (!/^https:\/\//.test(url)) throw new UserError('The link must start with https://.');
            const text = await got(url, { timeout: { request: 10000 } }).text().catch(() => { throw new UserError('Could not download the recipe.'); });
            return saveRecipe(text, url);
        }
        if (typeof b.yaml !== 'string' || !b.yaml.trim()) throw new UserError('The recipe is empty.');
        return saveRecipe(b.yaml, null);
    }));
    r.put('/recipes/:id', handle(async (ctx) => {
        //gmAdmin's own recipe: saved as the host's changed copy, which takes its place
        if (!(await listRecipeIndex()).some((e) => e.id === ctx.params.id)) throw new UserError('No such recipe.');
        return saveRecipe(String(body(ctx).yaml ?? ''), null, ctx.params.id);
    }));
    /** Which plans can use a recipe, and what its folders are filled with */
    r.put('/recipes/:id/settings', handle(async (ctx) => {
        const recipe = await loadRecipe(String(ctx.params.id)).catch(() => null);
        if (!recipe) throw new UserError('No such recipe.');
        saveRecipeSettings(recipe.id, body(ctx), recipe);
        return { success: true };
    }));
    //MARK: Shared folders
    r.get('/shared-folders', handle(async () => Promise.all(listShared().map(sharedPublic))));
    r.post('/shared-folders', handle(async (ctx) => sharedPublic(await addShared(body(ctx)))));
    r.patch('/shared-folders/:id', handle(async (ctx) => sharedPublic(await editShared(Number(ctx.params.id), body(ctx)))));
    r.delete('/shared-folders/:id', handle(async (ctx) => {
        await removeShared(Number(ctx.params.id));
        return { success: true };
    }));
    r.post('/recipes/:id/toggle', handle((ctx) => {
        const off = recipesOff().filter((id) => id !== ctx.params.id);
        if (!body(ctx).on) off.push(ctx.params.id);
        setSetting('recipes_off', JSON.stringify(off));
        return { success: true };
    }));
    r.delete('/recipes/:id', handle((ctx) => {
        run('DELETE FROM recipes WHERE id = ?', ctx.params.id);
        forgetRecipe(ctx.params.id);
        return { success: true };
    }));

    //MARK: Website pages
    const pagePublic = (p: PageRow) => ({ id: p.id, title: p.title, path: p.path, mode: p.mode, inMenu: !!p.in_menu, sort: p.sort });
    const cleanBlocks = (input: unknown): Block[] => {
        if (!Array.isArray(input)) return [];
        return input.slice(0, 200).map((b: any) => {
            const t = String(b?.type);
            if (t === 'heading' || t === 'text') return { type: t, text: String(b.text ?? '').slice(0, 20_000) };
            if (t === 'picture') return { type: t, url: String(b.url ?? '').slice(0, 2000), alt: String(b.alt ?? '').slice(0, 300) };
            if (t === 'button') return { type: t, label: String(b.label ?? '').slice(0, 100), href: String(b.href ?? '').slice(0, 2000) };
            if (t === 'plans' || t === 'games') return { type: t };
            if (t === 'cards') {
                const items = (Array.isArray(b.items) ? b.items : []).slice(0, 24)
                    .map((it: any) => ({ title: String(it?.title ?? '').slice(0, 200), text: String(it?.text ?? '').slice(0, 2000) }));
                return { type: t, numbered: !!b.numbered, items };
            }
            throw new UserError(`Unknown block: ${t}`);
        }) as Block[];
    };
    const pageInput = (b: any, current?: PageRow) => {
        const title = String(b.title ?? current?.title ?? '').trim().slice(0, 80);
        if (!title) throw new UserError('Give the page a title.');
        let path: string;
        try { path = cleanPagePath(b.path ?? current?.path ?? ''); } catch (e) { throw new UserError((e as Error).message); }
        const taken = one<{ id: number }>('SELECT id FROM pages WHERE path = ?', path);
        if (taken && taken.id !== current?.id) throw new UserError(`Another page is at ${path}.`);
        const mode = (['simple', 'html', 'bbcode'] as const).find((m) => m === b.mode) ?? current?.mode ?? 'simple';
        return {
            title, path, mode,
            blocks: b.blocks !== undefined ? JSON.stringify(cleanBlocks(b.blocks)) : current?.blocks ?? '[]',
            html: b.html !== undefined ? String(b.html).slice(0, 500_000) : current?.html ?? '',
            bbcode: b.bbcode !== undefined ? String(b.bbcode).slice(0, 500_000) : current?.bbcode ?? '',
            inMenu: b.inMenu !== undefined ? (b.inMenu ? 1 : 0) : current?.in_menu ?? 1,
        };
    };
    r.get('/pages', handle(() => {
        seedPages();
        return { pages: listPages().map(pagePublic), name: getSetting('site_name', ''), landing: siteLanding() };
    }));
    r.put('/site', handle((ctx) => {
        const b = body(ctx);
        if (b.name !== undefined) setSetting('site_name', String(b.name).trim().slice(0, 80));
        if (b.landing !== undefined) setSetting('site_landing', b.landing === 'login' ? 'login' : 'home');
        return { success: true };
    }));
    r.get('/pages/:id', handle((ctx) => {
        const p = one<PageRow>('SELECT * FROM pages WHERE id = ?', Number(ctx.params.id));
        if (!p) throw new UserError('No such page.');
        return { ...pagePublic(p), blocks: JSON.parse(p.blocks || '[]'), html: p.html, bbcode: p.bbcode };
    }));
    r.post('/pages', handle((ctx) => {
        const v = pageInput(body(ctx));
        const sort = (one<{ m: number }>('SELECT MAX(sort) AS m FROM pages')?.m ?? 0) + 1;
        const res = run(`INSERT INTO pages (title, path, mode, blocks, html, bbcode, in_menu, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            v.title, v.path, v.mode, v.blocks, v.html, v.bbcode, v.inMenu, sort, Date.now());
        return { id: Number(res.lastInsertRowid) };
    }));
    r.put('/pages/:id', handle((ctx) => {
        const current = one<PageRow>('SELECT * FROM pages WHERE id = ?', Number(ctx.params.id));
        if (!current) throw new UserError('No such page.');
        const v = pageInput(body(ctx), current);
        run('UPDATE pages SET title = ?, path = ?, mode = ?, blocks = ?, html = ?, bbcode = ?, in_menu = ? WHERE id = ?',
            v.title, v.path, v.mode, v.blocks, v.html, v.bbcode, v.inMenu, current.id);
        return { success: true };
    }));
    r.post('/pages/:id/move', handle((ctx) => {
        const ids = listPages().map((p) => p.id);
        const i = ids.indexOf(Number(ctx.params.id));
        const j = i + (body(ctx).up ? -1 : 1);
        if (i === -1 || j < 0 || j >= ids.length) return { success: true };
        [ids[i], ids[j]] = [ids[j], ids[i]];
        tx(() => ids.forEach((id, n) => run('UPDATE pages SET sort = ? WHERE id = ?', n, id)));
        return { success: true };
    }));
    r.delete('/pages/:id', handle((ctx) => {
        run('DELETE FROM pages WHERE id = ?', Number(ctx.params.id));
        return { success: true };
    }));
    /** The page as visitors will see it (not saved) */
    r.post('/pages/preview', handle((ctx) => {
        const b = body(ctx);
        const mode = (['simple', 'html', 'bbcode'] as const).find((m) => m === b.mode) ?? 'simple';
        let path = '/';
        try { path = cleanPagePath(b.path ?? '/'); } catch { }
        return {
            html: renderSitePage({
                title: String(b.title ?? ''), path, mode,
                blocks: JSON.stringify(cleanBlocks(b.blocks ?? [])), html: String(b.html ?? ''), bbcode: String(b.bbcode ?? ''),
            }, { preview: true }),
        };
    }));
    /** The simple editor's blocks as HTML or BBCode */
    r.post('/pages/convert', handle((ctx) => {
        const b = body(ctx);
        const blocks = cleanBlocks(b.blocks);
        return { text: b.to === 'bbcode' ? blocksToBbcode(blocks) : blocksToHtml(blocks) };
    }));

    /** A game's extras: where players, allowlist and bans come from, and its mandatory plugins/mods */
    r.get('/games/:id/extras', handle((ctx) => {
        const game = getGame(Number(ctx.params.id));
        if (!game) throw new UserError('No such game.');
        const row = one<{ player_sources: string | null, mandatory: string | null }>('SELECT player_sources, mandatory FROM games WHERE id = ?', game.id);
        return {
            game: gamePublic(game, true),
            servers: one<{ c: number }>('SELECT COUNT(*) AS c FROM servers WHERE game_id = ?', game.id)?.c ?? 0,
            //games gmAdmin runs with its own addon (Garry's Mod): its own lists
            sources: isGmodGame(game) ? BUILTIN : gameSources(game),
            custom: !!row?.player_sources,
            preset: presetSources(game),
            mandatory: JSON.parse(row?.mandatory || '[]'),
            //what can be made mandatory: Workshop addons (Garry's Mod), Modrinth plugins/mods, or nothing
            content: isGmodGame(game) ? 'workshop' : kindsForGame(game).length ? 'modrinth' : null,
            kinds: kindsForGame(game).map((k) => k.id),
        };
    }));
    r.put('/games/:id/extras', handle((ctx) => {
        const game = getGame(Number(ctx.params.id));
        if (!game) throw new UserError('No such game.');
        const b = body(ctx);
        if (b.sources !== undefined) {
            //null: back to gmAdmin's preset for the game
            run('UPDATE games SET player_sources = ? WHERE id = ?', b.sources === null ? null : JSON.stringify(b.sources), game.id);
        }
        if (b.mandatory !== undefined) {
            if (!Array.isArray(b.mandatory)) throw new UserError('Invalid list.');
            const gmod = isGmodGame(game);
            const clean = b.mandatory.map((m: any, i: number) => {
                const id = String(m?.id || `m${Date.now().toString(36)}${i}`);
                const title = String(m?.title || m?.ref || '').slice(0, 80);
                if (gmod) {
                    //Garry's Mod: Workshop items, or an addon .zip from a link
                    const from = m?.from === 'link' ? 'link' : 'workshop';
                    const ref = from === 'workshop' ? /(\d{6,12})/.exec(String(m?.ref ?? ''))?.[1] ?? '' : String(m?.ref ?? '').trim();
                    if (from === 'workshop' && !ref) throw new UserError(`${title || 'An addon'}: give its Workshop link or number.`);
                    if (from === 'link' && !/^https:\/\/\S+\.zip$/i.test(ref)) throw new UserError(`${title || 'An addon'}: the link must be https:// and end in .zip (the addon's folder, zipped).`);
                    return { id, title: title || ref, from, ref, kind: 'addons', versions: '', clientDownload: !!m?.clientDownload, type: m?.type ? String(m.type).slice(0, 40) : undefined };
                }
                const from = m?.from === 'link' ? 'link' : 'modrinth';
                const ref = String(m?.ref ?? '').trim();
                if (from === 'modrinth' && !/^[A-Za-z0-9]{8}$/.test(ref)) throw new UserError(`${m?.title || 'A plugin'}: pick it from Modrinth.`);
                if (from === 'link' && !/^https:\/\/\S+\.jar$/i.test(ref)) throw new UserError(`${m?.title || 'A plugin'}: the link must be https:// and end in .jar.`);
                return {
                    id, title: String(m?.title || ref).slice(0, 80),
                    from, ref,
                    kind: m?.kind === 'mods' ? 'mods' : 'plugins',
                    versions: String(m?.versions ?? '').slice(0, 120),
                };
            });
            run('UPDATE games SET mandatory = ? WHERE id = ?', JSON.stringify(clean), game.id);
        }
        return { success: true };
    }));
    r.patch('/games/:id', handle((ctx) => {
        const g = getGame(Number(ctx.params.id));
        if (!g) throw new UserError('Game not found.');
        const b = body(ctx);
        const optInt = (v: unknown, cur: number | null, label: string) => {
            if (v === undefined) return cur;
            if (v === null || v === '') return null;
            const n = Number(v);
            if (!Number.isInteger(n) || n < 0) throw new UserError(`Invalid ${label}.`);
            return n;
        };
        const portsNeeded = b.portsNeeded !== undefined ? Number(b.portsNeeded) : g.ports_needed;
        if (!Number.isInteger(portsNeeded) || portsNeeded < 1 || portsNeeded > 20) throw new UserError('Ports needed must be 1 to 20.');
        run(`UPDATE games SET name = ?, category = ?, enabled = ?, min_memory = ?, min_disk = ?, min_cpu = ?, ports_needed = ?,
            gmadmin_panel = ?, updated_at = ? WHERE id = ?`,
        b.name !== undefined ? String(b.name).trim() || g.name : g.name,
        b.category !== undefined ? String(b.category).trim() || 'Other' : g.category,
        b.enabled !== undefined ? (b.enabled ? 1 : 0) : g.enabled,
        optInt(b.minMemory, g.min_memory, 'minimum RAM'),
        optInt(b.minDisk, g.min_disk, 'minimum storage'),
        optInt(b.minCpu, g.min_cpu, 'minimum CPU'),
        portsNeeded,
        b.gmadminPanel !== undefined ? (b.gmadminPanel ? 1 : 0) : g.gmadmin_panel,
        Date.now(), g.id);
        //its ports: any port (most games), these exact ones (Bedrock: 19132), or several in a row (Valheim: 2456–2458)
        if (b.fixedPorts !== undefined) {
            const f = b.fixedPorts ?? { kind: 'any' };
            const kind = ['any', 'exact', 'row'].includes(f.kind) ? f.kind : 'any';
            const raw: unknown[] = Array.isArray(f.ports) ? f.ports : String(f.ports ?? '').split(/[\s,]+/);
            const ports = kind === 'exact' ? [...new Set(raw.map(Number))].filter((x) => Number.isInteger(x) && x > 0 && x < 65536) : [];
            if (kind === 'exact' && !ports.length) throw new UserError('Which ports? Type one or more, like 19132.');
            if (kind === 'row' && portsNeeded < 2) throw new UserError('Several ports in a row needs Ports needed at 2 or more.');
            const proto = ['udp', 'tcp', 'both'].includes(f.proto) ? f.proto : 'both';
            run('UPDATE games SET fixed_ports = ? WHERE id = ?', kind === 'any' ? null : JSON.stringify({ kind, ports, proto, why: String(f.why ?? '').slice(0, 200) }), g.id);
        }
        return gamePublic(getGame(g.id)!, true);
    }));
    r.delete('/games/:id', handle((ctx) => {
        const g = getGame(Number(ctx.params.id));
        if (!g) throw new UserError('Game not found.');
        const count = one<any>('SELECT COUNT(*) AS n FROM servers WHERE game_id = ?', g.id).n;
        if (count) throw new UserError(`${count} server(s) use this game. Disable it instead, or delete them first.`);
        run('DELETE FROM games WHERE id = ?', g.id);
        return { success: true };
    }));

    //MARK: Servers
    r.get('/servers', handle(() => all<{ id: number }>('SELECT id FROM servers ORDER BY name COLLATE NOCASE').map((s) => serverPublic(s.id))));
    r.get('/servers/external/:externalId', handle((ctx) => {
        const s = one<any>('SELECT id FROM servers WHERE external_id = ?', ctx.params.externalId);
        if (!s) throw new UserError('Server not found.');
        return serverPublic(s.id);
    }));
    r.get('/servers/:id', handle((ctx) => {
        const s = serverPublic(Number(ctx.params.id));
        if (!s) throw new UserError('Server not found.');
        return s;
    }));
    r.post('/servers', handle(async (ctx) => {
        const b = body(ctx);
        const owner = getUser(Number(b.userId));
        if (!owner) throw new UserError('Pick the account the server is for.');
        //a gmAdmin server that runs on a node
        const { hosted } = await createHostedServer(owner, {
            name: b.name, gameId: b.gameId, memory: b.memory, disk: b.disk, cpu: b.cpu ?? 0, image: b.image,
            environment: b.environment, nodeId: b.nodeId, externalId: b.externalId, startOnCompletion: b.startOnCompletion,
            poolId: b.poolId ?? null,
        }, actorOf(ctx));
        return serverPublic(hosted.id);
    }));
    const getServerOr404 = (ctx: Koa.Context) => {
        const s = getServer(Number(ctx.params.id));
        if (!s) throw new UserError('Server not found.');
        return s;
    };
    r.patch('/servers/:id', handle(async (ctx) => {
        const s = getServerOr404(ctx);
        const b = body(ctx);
        if (b.userId !== undefined) {
            const owner = getUser(Number(b.userId));
            if (!owner) throw new UserError('Account not found.');
            run('UPDATE servers SET owner_id = ? WHERE id = ?', owner.id, s.id);
        }
        await updateServer(getServerOr404(ctx), b, actorOf(ctx));
        return serverPublic(s.id);
    }));
    r.post('/servers/:id/suspend', handle(async (ctx) => {
        const s = getServerOr404(ctx);
        await setSuspended(s, body(ctx).suspended !== false, actorOf(ctx));
        return serverPublic(s.id);
    }));
    r.delete('/servers/:id', handle(async (ctx) => {
        //the gmAdmin server goes with it
        const srv = getServerOr404(ctx);
        if (srv.gm_server_id) await removeHostedServer(srv.gm_server_id, actorOf(ctx), ctx.query.force === '1');
        else await deleteServer(srv, actorOf(ctx), ctx.query.force === '1');
        return { success: true };
    }));

    //MARK: Webhooks
    r.get('/webhooks', handle(() => ({
        events: WEBHOOK_EVENTS,
        webhooks: all<any>('SELECT * FROM webhooks ORDER BY id').map(webhookPublic),
    })));
    const webhookInput = (b: any) => {
        let url: URL;
        try { url = new URL(String(b.url ?? '')); } catch { throw new UserError('Invalid webhook URL.'); }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UserError('The webhook URL must start with http:// or https://.');
        const events = Array.isArray(b.events) && b.events.length ? b.events.map(String) : ['*'];
        for (const e of events) {
            if (e !== '*' && !(WEBHOOK_EVENTS as readonly string[]).includes(e)) throw new UserError(`Unknown event "${e}".`);
        }
        return { url: url.toString(), events, description: String(b.description ?? '').slice(0, 200), enabled: b.enabled !== false };
    };
    r.post('/webhooks', handle((ctx) => {
        const w = webhookInput(body(ctx));
        const secret = randomToken(24);
        const res = run('INSERT INTO webhooks (url, secret, events, enabled, description, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            w.url, secret, JSON.stringify(w.events), w.enabled ? 1 : 0, w.description, Date.now());
        return { ...webhookPublic(one('SELECT * FROM webhooks WHERE id = ?', Number(res.lastInsertRowid))), secret };
    }));
    r.patch('/webhooks/:id', handle((ctx) => {
        const existing = one<any>('SELECT * FROM webhooks WHERE id = ?', Number(ctx.params.id));
        if (!existing) throw new UserError('Webhook not found.');
        const w = webhookInput({ ...webhookPublic(existing), ...body(ctx) });
        run('UPDATE webhooks SET url = ?, events = ?, enabled = ?, description = ? WHERE id = ?',
            w.url, JSON.stringify(w.events), w.enabled ? 1 : 0, w.description, existing.id);
        return webhookPublic(one('SELECT * FROM webhooks WHERE id = ?', existing.id));
    }));
    r.delete('/webhooks/:id', handle((ctx) => {
        run('DELETE FROM webhooks WHERE id = ?', Number(ctx.params.id));
        return { success: true };
    }));
    r.post('/webhooks/:id/test', handle(async (ctx) => {
        const hook = one<any>('SELECT * FROM webhooks WHERE id = ?', Number(ctx.params.id));
        if (!hook) throw new UserError('Webhook not found.');
        const status = await deliver(hook, 'test', { message: 'This is a test from your gmAdmin.' });
        return { status };
    }));

    //MARK: Activity and settings
    r.get('/activity', handle(() => all<any>(`SELECT a.id, a.event, a.details, a.ip, a.created_at AS createdAt, u.username,
        s.name AS serverName FROM activity a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN servers s ON s.id = a.server_id
        ORDER BY a.id DESC LIMIT 200`)));
    //MARK: Application API keys (for shops and scripts that manage accounts and servers)
    r.get('/api-keys', handle(() => all<any>(`SELECT k.id, k.identifier, k.description, k.last_used_at AS lastUsedAt,
        k.created_at AS createdAt, u.username FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.type = 'application'
        ORDER BY k.id DESC`)));
    r.post('/api-keys', handle((ctx) => {
        const auth = ctx.state.auth as AuthState;
        if (auth.via !== 'session') throw new UserError('Make API keys in the panel.');
        return { key: createApiKey(auth.user.id, 'application', String(body(ctx).description ?? '')) };
    }));
    r.delete('/api-keys/:id', handle((ctx) => {
        run(`DELETE FROM api_keys WHERE id = ? AND type = 'application'`, Number(ctx.params.id));
        return { success: true };
    }));

    //gmAdmin from anywhere: playit.gg's secure address, Cloudflare Tunnel or an extension's way
    r.get('/settings/reach', handle(async () => (await import('../tunnels')).reachInfo()));
    r.put('/settings/reach', handle(async (ctx) => {
        const out = await (await import('../tunnels')).setReach(body(ctx));
        (ctx as any).admin?.logAction?.(`Changed how gmAdmin is reached from anywhere: ${out.way}.`);
        return out;
    }));
    //ways extensions add (Host area → Nodes → Ways to reach it)
    r.get('/ways/extensions', handle(async () => ({ ways: (await import('../tunnels')).extensionWays() })));
    r.get('/settings', handle(() => ({
        hostingEnabled: getSetting('hosting_enabled', '0') === '1',
        publicUrl: hostingConfig.publicUrl(),
        publicAddress: hostingConfig.publicAddressRaw(),
        machineAddress: machineLanIp(),
        allowSignup: getSetting('allow_signup', '0') === '1',
        defaultLimits: JSON.parse(getSetting('default_limits', '{}')),
        panelPort: txHostConfig.txaPort,
        loginSteam: steamLoginEnabled(),
        loginDiscord: getSetting('login_discord') === '1',
        discordClientId: getSetting('discord_client_id'),
        //never sent back: only whether it is set
        discordSecretSet: !!getSetting('discord_client_secret'),
        steamApiKeySet: !!getSetting('steam_api_key'),
        smtp: smtpSettings(),
        supportContact: getSetting('support_contact'),
    })));
    //MARK: Updates (Settings → Check for updates)
    r.get('/updates', handle(async () => {
        try {
            return await checkForUpdates();
        } catch (error) {
            throw new UserError(`Couldn't check GitHub: ${(error as Error).message}`);
        }
    }));
    r.post('/updates/run', handle(() => {
        try {
            startUpdate();
        } catch (error) {
            throw new UserError((error as Error).message);
        }
        return { success: true };
    }));
    r.get('/updates/status', handle(() => updateStatus()));
    //MARK: Extensions built into gmAdmin
    r.get('/extensions/builtin', handle(() => builtinExtensions()));
    //what each extension adds to gmAdmin (Host area → Extensions): ways to pay, ways to reach, Discord things, pages
    r.get('/extensions/adds', handle(async () => {
        const { extensionWays } = await import('../tunnels');
        const { uiEntries } = await import('../extensionUi');
        const { gateways } = await import('../shop');
        const adds: Record<string, string[]> = {};
        const push = (id: string, what: string) => { (adds[id] ??= []).push(what); };
        for (const g of gateways().filter((x) => x.from === 'extension')) push(g.id.split(':')[0], `A way to pay in the shop: ${g.name}`);
        for (const w of extensionWays()) push(w.owner, `A way to reach servers and apps: ${w.name}`);
        const { discordExtrasAll } = await import('../appExtras');
        for (const x of discordExtrasAll()) push(x.from, `Something the Discord bot can send: ${x.label}`);
        for (const u of uiEntries()) push(u.from, `A page in ${u.where === 'host' ? 'Host area' : u.where === 'app' ? 'apps' : 'pools'}: ${u.label}`);
        return { adds, pages: uiEntries() };
    }));
    r.post('/extensions/builtin/discord', handle(async (ctx) => {
        await setDiscordStatus(!!body(ctx).on);
        return builtinExtensions();
    }));
    r.post('/settings/test-email', handle(async (ctx) => {
        const to = String(body(ctx).to ?? '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new UserError('Give an email address to send the test to.');
        try {
            await sendTestMail(to);
        } catch (error) {
            throw new UserError(`Sending failed: ${(error as Error).message}`);
        }
        return { success: true };
    }));
    r.patch('/settings', handle((ctx) => {
        const b = body(ctx);
        saveSmtp(b);
        if (b.hostingEnabled !== undefined) setSetting('hosting_enabled', b.hostingEnabled ? '1' : '0');
        if (b.publicUrl !== undefined) {
            //only the address: an IP or a name, https:// in front when gmAdmin is behind HTTPS; empty = this machine's network address
            const v = String(b.publicUrl ?? '').trim().replace(/\/+$/, '');
            if (v && !/^(https?:\/\/)?(\[[0-9a-f:]+\]|[a-z0-9.-]+)(:\d{1,5})?(\/[^\s]*)?$/i.test(v)) {
                throw new UserError('Write only the address: an IP or a name, like 62.198.120.120 or panel.example.com. Put https:// in front when gmAdmin is behind HTTPS.');
            }
            setSetting('public_url', v);
        }
        if (b.allowSignup !== undefined) setSetting('allow_signup', b.allowSignup ? '1' : '0');
        if (b.supportContact !== undefined) setSetting('support_contact', supportContactClean(b.supportContact));
        if (b.loginSteam !== undefined) setSetting('login_steam', b.loginSteam ? '1' : '0');
        if (b.discordClientId !== undefined) {
            const id = String(b.discordClientId ?? '').trim();
            if (id && !/^\d{15,25}$/.test(id)) throw new UserError('The Discord application ID is a long number (Discord Developer Portal → your application → OAuth2).');
            setSetting('discord_client_id', id);
        }
        if (b.discordClientSecret !== undefined) setSetting('discord_client_secret', String(b.discordClientSecret ?? '').trim().slice(0, 200));
        if (b.loginDiscord !== undefined) {
            if (b.loginDiscord && !(getSetting('discord_client_id') && getSetting('discord_client_secret'))) {
                throw new UserError('Set the Discord application\'s ID and secret first.');
            }
            setSetting('login_discord', b.loginDiscord ? '1' : '0');
        }
        if (b.steamApiKey !== undefined) {
            const key = String(b.steamApiKey ?? '').trim();
            if (key && !/^[0-9A-F]{32}$/i.test(key)) throw new UserError('A Steam Web API key is 32 letters and numbers (steamcommunity.com/dev/apikey).');
            setSetting('steam_api_key', key);
        }
        if (b.defaultLimits !== undefined) {
            const l = b.defaultLimits ?? {};
            const clean: Record<string, number | null> = {};
            for (const k of ['memory', 'disk', 'cpu', 'ports']) {
                const v = l[k];
                if (v === null || v === undefined || v === '') clean[k] = null;
                else if (Number.isInteger(Number(v)) && Number(v) >= 0) clean[k] = Number(v);
                else throw new UserError(`Invalid default ${k}.`);
            }
            setSetting('default_limits', JSON.stringify(clean));
        }
        return { success: true };
    }));
};

/** Where accounts get help: a web link (Discord, a website) or an email address; empty: none */
export const supportContactClean = (raw: unknown) => {
    const v = String(raw ?? '').trim();
    if (!v) return '';
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return v;
    try {
        const u = new URL(/^[a-z]+:\/\//i.test(v) ? v : `https://${v}`);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
        return u.toString();
    } catch {
        throw new UserError('Support is a web link (like https://discord.gg/…) or an email address.');
    }
};

export const applicationRouter = () => {
    const r = new Router({ prefix: '/api/application' });
    //the APIs are part of hosting: off until the host turns it on
    r.use(async (ctx, next) => {
        if (!hostingEnabled()) {
            ctx.status = 404;
            ctx.body = { error: 'The API is off. Turn on hosting in gmAdmin to use it.' };
            return;
        }
        await next();
    });
    r.use(requireAuth({ admin: true, application: true }));
    //the API is gmAdmin-wide, not about one server (only for these routes: a router's use() only runs when one of its routes matches)
    r.use(async (_ctx, next) => serverContext.run(serverContext.main()!, () => next()));
    addRoutes(r);
    return r;
};
