import os from 'node:os';
import path from 'node:path';
import { txEnv, txHostConfig } from '@core/globalData';
import { getSetting } from './db';

/**
 * Hosting settings (nodes, game library) inside gmAdmin
 */
const env = process.env;

/** This machine's address on its network (gmAdmin uses the machine's network), without Docker's bridges */
export const machineLanIp = () => {
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
        if (/^(docker|br-|veth|virbr|cni|flannel|cali|lo)/.test(name)) continue;
        const v4 = addrs?.find((a) => a.family === 'IPv4' && !a.internal);
        if (v4) return v4.address;
    }
    return '';
};

const isLoopback = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\]|0\.0\.0\.0)$/i.test(host);

/**
 * gmAdmin's address as people and other machines reach it.
 * The host types only the address (an IP or a name); the panel port is added by itself,
 * unless they wrote https:// (then it's behind HTTPS on its own port). Empty or localhost: this machine's network address.
 */
export const resolvePublicUrl = (raw: string, port: number, lanIp = machineLanIp()) => {
    let v = (raw || '').trim().replace(/\/+$/, '');
    const scheme = /^(https?):\/\//i.exec(v)?.[1]?.toLowerCase();
    if (scheme) v = v.slice(scheme.length + 3);
    const slash = v.indexOf('/');
    const pathPart = slash >= 0 ? v.slice(slash) : '';
    let hostPort = slash >= 0 ? v.slice(0, slash) : v;
    const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(hostPort);
    let host = m?.[1] ?? '';
    let ownPort = m?.[2];
    if (!host || isLoopback(host)) {
        host = lanIp || 'localhost';
        if (scheme !== 'https') ownPort = undefined;
    }
    if (scheme === 'https') return `https://${host}${ownPort ? `:${ownPort}` : ''}${pathPart}`;
    return `http://${host}:${ownPort ?? port}${pathPart}`;
};
export const hostingConfig = {
    get port() {
        return txHostConfig.txaPort;
    },
    /** gmAdmin's own data (hosting.sqlite, install logs) */
    get dataDir() {
        return path.join(txEnv.baseProfilePath, 'data');
    },
    /** The game library (eggs) shipped with gmAdmin */
    get eggsDir() {
        return path.resolve(env.GMADMIN_EGGS_DIR ?? path.join(txEnv.txaPath, 'eggs'));
    },
    /** The address nodes (Wings) and people use to reach gmAdmin */
    /** the port the panel listens on */
    panelPort: () => txHostConfig.txaPort,
    publicUrl: () => resolvePublicUrl(getSetting('public_url') || env.GMADMIN_PUBLIC_URL || '', txHostConfig.txaPort),
    /**
     * The address people use (sign-in on websites, emails, payment pages and webhooks): gmAdmin's address from
     * anywhere when the host set one up (Settings → Reach gmAdmin from anywhere), else the one above. Nodes keep
     * using the one above.
     */
    peopleUrl: () => getSetting('reach_address') || resolvePublicUrl(getSetting('public_url') || env.GMADMIN_PUBLIC_URL || '', txHostConfig.txaPort),
    /** what the host typed (only the address), for the Settings field */
    publicAddressRaw: () => getSetting('public_url') || env.GMADMIN_PUBLIC_URL || '',
};
