import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import dgram from 'node:dgram';
import path from 'node:path';
import yaml from 'js-yaml';
import { getSetting, one, run, setSetting, tx } from './db';
import { randomToken } from './auth';
import { hubConfig } from './config';
import { UserError } from './servers';
import { buildNodeConfig, wingsRequest, type NodeRow } from './wings';

/**
 * "Use this machine as a node": with the all-in-one compose file, Wings runs next to the hub on the same machine.
 * The hub gives that Wings its identity and writes its config.yml into a folder both containers share,
 * so nothing has to be copied by hand. Wings connects right away; the admin then decides to use it as a node.
 */
const env = process.env;
/** Folder shared with Wings (its /etc/pelican). Local nodes are only offered when this is set. */
const configDirEnv = env.GMADMIN_LOCAL_NODE_DIR || env.HUB_LOCAL_NODE_DIR;
const configDir = configDirEnv ? path.resolve(configDirEnv) : null;
/** How the hub reaches that Wings, and how Wings reaches the hub (both use the machine's network) */
const wingsAddress = env.GMADMIN_LOCAL_NODE_ADDRESS || env.HUB_LOCAL_NODE_ADDRESS || '127.0.0.1';
export const hubAddressForWings = () => (env.GMADMIN_LOCAL_NODE_REMOTE || env.HUB_LOCAL_NODE_REMOTE || `http://127.0.0.1:${hubConfig.port}`).replace(/\/+$/, '');

/** The hub address a node's Wings was given (Wings only accepts the console from that origin) */
export const hubUrlForNode = (node: NodeRow) => node.local
    ? hubAddressForWings()
    : (node.config_remote || hubConfig.publicUrl());

type Identity = { uuid: string, token_id: string, token: string, daemonPort: number, sftpPort: number };

export const localNodeAvailable = () => !!configDir;
/** The folder shared with Wings on this machine (its config.yml) */
export const localConfigDir = () => configDir;

const getIdentity = (): Identity | null => {
    try { return JSON.parse(getSetting('local_node')) as Identity; } catch { return null; }
};

/** The node row Wings uses before the admin added the machine as a node (it gets no servers) */
export const pendingLocalNode = (): NodeRow | null => {
    const id = getIdentity();
    if (!configDir || !id) return null;
    return {
        id: -1, uuid: id.uuid, name: 'This machine', fqdn: wingsAddress, scheme: 'http', daemon_port: id.daemonPort,
        sftp_port: id.sftpPort, public_ip: '0.0.0.0', token_id: id.token_id, token: id.token, memory: 0, disk: 0, cpu: 0,
        accepts_new: 0, local: 1,
    };
};

export const getLocalNodeRow = () => one<NodeRow>('SELECT * FROM nodes WHERE local = 1 LIMIT 1');

//MARK: Ports
const tcpFree = (port: number, host = '0.0.0.0') => new Promise<boolean>((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
});
const udpFree = (port: number) => new Promise<boolean>((resolve) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', () => { sock.close(); resolve(false); });
    sock.bind(port, '0.0.0.0', () => sock.close(() => resolve(true)));
});
/** Whether a port is free on this machine right now (TCP and UDP, games use both) */
export const portFree = async (port: number) => (await tcpFree(port)) && (await udpFree(port));
const firstFreePort = async (from: number, avoid: number[] = []) => {
    for (let p = from; p < from + 200; p++) {
        if (!avoid.includes(p) && await tcpFree(p)) return p;
    }
    return from;
};

//MARK: Wings config
const writeConfig = (id: Identity) => {
    if (!configDir) return;
    fs.mkdirSync(configDir, { recursive: true });
    const file = path.join(configDir, 'config.yml');
    const node = { ...pendingLocalNode()!, daemon_port: id.daemonPort, sftp_port: id.sftpPort };
    let doc: any = yaml.load(buildNodeConfig(node, hubAddressForWings(), wingsAddress));
    if (fs.existsSync(file)) {
        //keep what Wings (or the host) added, and only set what the hub decides
        try {
            const existing: any = yaml.load(fs.readFileSync(file, 'utf8'));
            if (existing && typeof existing === 'object') {
                doc = {
                    ...existing,
                    uuid: doc.uuid,
                    token_id: doc.token_id,
                    token: doc.token,
                    remote: doc.remote,
                    api: { ...(existing.api ?? {}), host: doc.api.host, port: doc.api.port },
                    system: { ...(existing.system ?? {}), sftp: { ...(existing.system?.sftp ?? {}), bind_port: doc.system.sftp.bind_port } },
                };
            }
        } catch (error) {
            console.warn(`[local node] ${file} could not be read, writing a new one: ${(error as Error).message}`);
        }
    }
    const tmp = path.join(configDir, `.config.yml.${process.pid}.tmp`);
    fs.writeFileSync(tmp, yaml.dump(doc, { lineWidth: -1 }), { mode: 0o600 });
    fs.renameSync(tmp, file);
};

/**
 * On start: give the Wings next to the hub its identity and config (once), and refresh the config after that
 */
export const initLocalNode = async () => {
    if (!configDir) return;
    try {
        let id = getIdentity();
        if (!id) {
            //Wings isn't running yet (it waits for this config), so free ports now are free for Wings
            const daemonPort = await firstFreePort(8080, [hubConfig.port]);
            const sftpPort = await firstFreePort(2022, [hubConfig.port, daemonPort]);
            id = {
                uuid: crypto.randomUUID(),
                token_id: randomToken(12).replace(/[^A-Za-z0-9]/g, '').slice(0, 16),
                token: randomToken(48),
                daemonPort,
                sftpPort,
            };
            setSetting('local_node', JSON.stringify(id));
        }
        writeConfig(id);
        console.log(`[local node] Wings config written to ${path.join(configDir, 'config.yml')} (Wings port ${id.daemonPort})`);
    } catch (error) {
        console.error(`[local node] Could not write the Wings config into ${configDir}: ${(error as Error).message}`);
    }
};

//MARK: What the machine has
export const checkPlayerAddress = (address: string) => {
    if (!/^[A-Za-z0-9.:\[\]-]+$/.test(address)) throw new UserError('The address for players must be an IP or a domain.');
    if (/\.(local|lan|home|internal|localdomain|localhost)\.?$/i.test(address) || !address.includes('.') && !address.includes(':')) {
        throw new UserError(`"${address}" only works inside a home network, so players can't join on it. Use your public IP or a domain.`);
    }
};

/** Whether players anywhere can reach an address: a public IP, or a real domain (not .local, .lan, a bare name, ...) */
export const isPlayerAddress = (host: string) => {
    const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])];
        return !(a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224);
    }
    if (h.includes(':')) return !/^(::1?$|f[cd]|fe80)/.test(h);
    //home-network-only names (RFC 6762, 6761, 8375 and the usual router ones)
    if (!h.includes('.') || /\.(local|lan|home|internal|intranet|localdomain|localhost|home\.arpa|test|invalid|example|corp|private)$/.test(h)) return false;
    return /^[a-z0-9.-]+$/.test(h);
};

/** The machine's public IP, asked from outside (the only way to know it behind a router) */
const lookupPublicIp = async () => {
    for (const url of ['https://api.ipify.org', 'https://icanhazip.com', 'https://ipv4.icanhazip.com']) {
        try {
            const resp = await fetch(url, { signal: AbortSignal.timeout(4000) });
            const ip = (await resp.text()).trim();
            if (resp.ok && isPlayerAddress(ip)) return ip;
        } catch { }
    }
    return null;
};

/** This machine's address on the home network (the hub uses the machine's network), without Docker's bridges */
const lanIp = () => {
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
        if (/^(docker|br-|veth|virbr|cni|flannel|cali|lo)/.test(name)) continue;
        const v4 = addrs?.find((a) => a.family === 'IPv4' && !a.internal);
        if (v4) return v4.address;
    }
    return '';
};

const guessPublicIp = async (requestHost: string): Promise<{ publicIp: string, publicIpSource: 'request' | 'internet' | 'lan' }> => {
    const host = requestHost.replace(/^\[|\]$/g, '');
    if (host && isPlayerAddress(host)) return { publicIp: host, publicIpSource: 'request' };
    const ip = await lookupPublicIp();
    if (ip) return { publicIp: ip, publicIpSource: 'internet' };
    return { publicIp: lanIp(), publicIpSource: 'lan' };
};

const machineTotals = async () => {
    const pending = pendingLocalNode();
    let memoryBytes = os.totalmem();
    let diskBytes = 0;
    let reportedBy: 'wings' | 'hub' = 'hub';
    if (pending) {
        try {
            const u = await wingsRequest<any>(pending, 'GET', '/api/system/utilization', undefined, 4000);
            const data = Array.isArray(u?.disk_details) ? u.disk_details.find((d: any) => d.tags?.includes('Data')) : null;
            if (u?.memory_total) memoryBytes = u.memory_total;
            diskBytes = data?.total_space ?? u?.disk_total ?? 0;
            reportedBy = 'wings';
        } catch { }
    }
    if (!diskBytes) {
        try {
            const st = fs.statfsSync('/');
            diskBytes = st.blocks * st.bsize;
        } catch { }
    }
    //whole GB, rounded down
    const gbFloor = (bytes: number) => Math.max(1, Math.floor(bytes / 1024 ** 3)) * 1024;
    return { memory: gbFloor(memoryBytes), disk: gbFloor(diskBytes), reportedBy };
};

export const localNodeState = async (requestHost: string) => {
    if (!configDir) return { available: false as const };
    const node = getLocalNodeRow();
    const pending = pendingLocalNode();
    let online = false;
    if (pending) {
        try {
            await wingsRequest(pending, 'GET', '/api/system', undefined, 3000);
            online = true;
        } catch { }
    }
    return {
        available: true as const,
        nodeId: node?.id ?? null,
        online,
        defaults: node ? null : {
            name: os.hostname() || 'This machine',
            ...(await guessPublicIp(requestHost)),
            ports: '27015-27030',
            ...(await machineTotals()),
        },
    };
};

//MARK: Add
export const createLocalNode = async (b: any, parsePorts: (input: unknown) => number[]) => {
    if (!configDir) throw new UserError('gmAdmin was not started with Wings next to it (see the docker-compose.yml in the gmAdmin docs).');
    if (getLocalNodeRow()) throw new UserError('This machine is already a node.');
    const id = getIdentity();
    if (!id) throw new UserError('The local Wings config is not ready yet. Restart gmAdmin and try again.');
    const name = String(b.name ?? '').trim();
    if (!name) throw new UserError('Give the node a name.');
    const memory = Number(b.memory);
    const disk = Number(b.disk);
    if (!Number.isInteger(memory) || memory < 1) throw new UserError('Invalid RAM.');
    if (!Number.isInteger(disk) || disk < 1) throw new UserError('Invalid storage.');
    const publicIp = String(b.publicIp ?? '').trim();
    if (!publicIp) throw new UserError('Give the address players join on (your public IP or domain).');
    checkPlayerAddress(publicIp);
    const ports = b.ports ? parsePorts(b.ports) : [];
    //ports something else on the machine already uses would never work for a game server
    const inUse: number[] = [];
    const usable: number[] = [];
    for (const port of ports) {
        if ([id.daemonPort, id.sftpPort, hubConfig.port].includes(port) || !(await portFree(port))) inUse.push(port);
        else usable.push(port);
    }
    const nodeId = tx(() => {
        const res = run(`INSERT INTO nodes (uuid, name, fqdn, scheme, daemon_port, sftp_port, public_ip, token_id, token,
            memory, disk, accepts_new, created_at, local) VALUES (?, ?, ?, 'http', ?, ?, ?, ?, ?, ?, ?, 1, ?, 1)`,
        id.uuid, name, wingsAddress, id.daemonPort, id.sftpPort, publicIp, id.token_id, id.token, memory, disk, Date.now());
        const nid = Number(res.lastInsertRowid);
        for (const port of usable) run('INSERT OR IGNORE INTO allocations (node_id, ip, port) VALUES (?, ?, ?)', nid, '0.0.0.0', port);
        return nid;
    });
    return { nodeId, portsAdded: usable.length, portsInUse: inUse };
};

/** What Wings reports about any node's machine (to size the node from it) */
export const nodeMachine = async (node: NodeRow) => {
    const u = await wingsRequest<any>(node, 'GET', '/api/system/utilization', undefined, 5000);
    const data = Array.isArray(u?.disk_details) ? u.disk_details.find((d: any) => d.tags?.includes('Data')) : null;
    return {
        memoryTotal: Math.floor((u?.memory_total ?? 0) / 1024 ** 2),
        diskTotal: Math.floor((data?.total_space ?? u?.disk_total ?? 0) / 1024 ** 2),
    };
};
