/**
 * gmAdmin's agent on a machine (agent/ in the repository, it started as ZeroOS): runs apps with Docker Compose as
 * they are written, connects NAS shares, makes playit.gg tunnels, gives apps their own home-network address, backs
 * them up. It runs on the machine itself (a system service, next to Docker), and gmAdmin speaks to it over its API.
 *
 * The machine gmAdmin runs on: the agent at 127.0.0.1:40121, its token in /etc/gmadmin/agent.token (both made by
 * install.sh). Other machines: their address and token are kept on the node.
 */
import fs from 'node:fs';
import { all, one } from './db';
import { UserError } from './servers';
import type { NodeRow } from './wings';

export class AgentError extends Error {
    constructor(message: string, public status: number) {
        super(message);
    }
}

/** The agent said no to something asked (a 4xx answer): its words are for the person */
export class AgentUserError extends UserError {
    constructor(message: string, public status: number) {
        super(message);
    }
}

const localUrl = () => (process.env.GMADMIN_AGENT_URL || 'http://127.0.0.1:40121').replace(/\/+$/, '');
const localToken = () => {
    if (process.env.GMADMIN_AGENT_TOKEN) return process.env.GMADMIN_AGENT_TOKEN.trim();
    try {
        return fs.readFileSync(process.env.GMADMIN_AGENT_TOKEN_FILE || '/etc/gmadmin/agent.token', 'utf8').trim();
    } catch {
        return '';
    }
};

/** Where a node's agent is, and its token (null: this node has no agent) */
export const agentOf = (node: NodeRow) => {
    //another machine: its agent is on port 40121 of the node's address (agent_url only when it is somewhere else)
    if (node.agent_token) return { url: (node.agent_url || `http://${node.fqdn.includes(':') ? `[${node.fqdn}]` : node.fqdn}:40121`).replace(/\/+$/, ''), token: node.agent_token };
    if (node.local) {
        const token = localToken();
        return token ? { url: localUrl(), token } : null;
    }
    return null;
};

/** The node a machine-wide thing (NAS shares, sharing online) is about: the asked one, or gmAdmin's own machine */
export const agentNode = (nodeId?: number | null) => {
    const node = nodeId
        ? one<NodeRow>('SELECT * FROM nodes WHERE id = ?', nodeId)
        : one<NodeRow>('SELECT * FROM nodes WHERE local = 1') ?? all<NodeRow>('SELECT * FROM nodes ORDER BY id').find((n) => agentOf(n));
    if (!node) throw new UserError('There is no machine with gmAdmin\'s agent yet.');
    return node;
};

export const agentRequest = async <T = any>(node: NodeRow, method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> => {
    const agent = agentOf(node);
    if (!agent) {
        throw new UserError(node.local
            ? 'gmAdmin\'s agent isn\'t installed on this machine yet (apps, network folders and sharing online need it). The host can install it from the panel: Install the agent.'
            : `${node.name} has no gmAdmin agent. Join it again with the command from Host area → Nodes → Add a machine.`);
    }
    let resp: Response;
    try {
        resp = await fetch(`${agent.url}${path}`, {
            method,
            headers: { 'Authorization': `Bearer ${agent.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        throw new AgentError(`gmAdmin's agent on ${node.name} doesn't answer (${(error as Error).message}). Is it running? (sudo systemctl status gmadmin-agent)`, 0);
    }
    const text = await resp.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!resp.ok) {
        const msg = data?.error ?? `The agent on ${node.name} answered ${resp.status}.`;
        throw resp.status >= 500 ? new AgentError(msg, resp.status) : new AgentUserError(msg, resp.status);
    }
    return data as T;
};

/** A file from the agent as it is (app icons, backups to download) */
export const agentRaw = async (node: NodeRow, path: string) => {
    const agent = agentOf(node);
    if (!agent) throw new UserError('No agent on that machine.');
    return fetch(`${agent.url}${path}`, { headers: { Authorization: `Bearer ${agent.token}` }, signal: AbortSignal.timeout(120_000) });
};
