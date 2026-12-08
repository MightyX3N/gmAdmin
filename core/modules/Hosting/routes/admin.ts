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
import { buildNodeConfig, nodeBaseUrl, wingsRequest, type NodeRow } from '../wings';
import { gamePublic, handle } from './client';
import { hostingConfig } from '../config';
import { checkPlayerAddress, createLocalNode, localNodeState, nodeMachine } from '../localNode';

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
        daemonPort: num(b.daemonPort, existing?.daemon_port ?? 8080, 'Wings port'),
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
    //MARK: Users
    r.get('/users', handle(() => listUsers().map(userPublic)));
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
    r.get('/nodes/:id', handle((ctx) => {
        const n = getNodeOr404(ctx);
        return {
            ...nodePublic(n),
            allocations: all<any>(`SELECT a.id, a.ip, a.port, a.server_id AS serverId, s.name AS serverName
                FROM allocations a LEFT JOIN servers s ON s.id = a.server_id WHERE a.node_id = ? ORDER BY a.port`, n.id),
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
            return { online: false, error: (error as Error).message, url: nodeBaseUrl(n) };
        }
    }));
    r.patch('/nodes/:id', handle((ctx) => {
        const existing = getNodeOr404(ctx);
        const n = nodeInput(body(ctx), existing);
        run(`UPDATE nodes SET name = ?, fqdn = ?, scheme = ?, daemon_port = ?, sftp_port = ?, public_ip = ?, memory = ?,
            disk = ?, accepts_new = ? WHERE id = ?`, n.name, n.fqdn, n.scheme, n.daemonPort, n.sftpPort, n.publicIp,
        n.memory, n.disk, n.acceptsNew ? 1 : 0, existing.id);
        return nodePublic(getNodeOr404(ctx));
    }));
    r.delete('/nodes/:id', handle((ctx) => {
        const n = getNodeOr404(ctx);
        const count = one<any>('SELECT COUNT(*) AS c FROM servers WHERE node_id = ?', n.id).c;
        if (count) throw new UserError(`Move or delete the ${count} server(s) on this node first.`);
        run('DELETE FROM nodes WHERE id = ?', n.id);
        return { success: true };
    }));
    r.post('/nodes/:id/allocations', handle((ctx) => {
        const n = getNodeOr404(ctx);
        const b = body(ctx);
        const ip = String(b.ip ?? '0.0.0.0').trim();
        if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) throw new UserError('The IP must look like 0.0.0.0 or 203.0.113.5.');
        const ports = parsePorts(b.ports);
        let added = 0;
        tx(() => {
            for (const port of ports) {
                const res = run('INSERT OR IGNORE INTO allocations (node_id, ip, port) VALUES (?, ?, ?)', n.id, ip, port);
                added += Number(res.changes);
            }
            //a port list: servers there only get ports from it
            run('UPDATE nodes SET auto_ports = 0 WHERE id = ?', n.id);
        });
        return { added };
    }));
    r.delete('/nodes/:id/allocations/:allocId', handle((ctx) => {
        const n = getNodeOr404(ctx);
        const a = one<any>('SELECT * FROM allocations WHERE id = ? AND node_id = ?', Number(ctx.params.allocId), n.id);
        if (!a) throw new UserError('Port not found.');
        if (a.server_id) throw new UserError('A server is using that port.');
        run('DELETE FROM allocations WHERE id = ?', a.id);
        //no free ports listed anymore: back to picking them automatically
        if (!one<any>('SELECT COUNT(*) AS n FROM allocations WHERE node_id = ? AND server_id IS NULL', n.id).n) {
            run('UPDATE nodes SET auto_ports = 1 WHERE id = ?', n.id);
        }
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

    r.get('/settings', handle(() => ({
        hostingEnabled: getSetting('hosting_enabled', '0') === '1',
        publicUrl: hostingConfig.publicUrl(),
        allowSignup: getSetting('allow_signup', '0') === '1',
        defaultLimits: JSON.parse(getSetting('default_limits', '{}')),
    })));
    r.patch('/settings', handle((ctx) => {
        const b = body(ctx);
        if (b.hostingEnabled !== undefined) setSetting('hosting_enabled', b.hostingEnabled ? '1' : '0');
        if (b.publicUrl !== undefined) {
            try {
                const u = new URL(String(b.publicUrl));
                setSetting('public_url', u.toString().replace(/\/+$/, ''));
            } catch {
                throw new UserError('The public address must be a full link, like https://panel.example.com.');
            }
        }
        if (b.allowSignup !== undefined) setSetting('allow_signup', b.allowSignup ? '1' : '0');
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
