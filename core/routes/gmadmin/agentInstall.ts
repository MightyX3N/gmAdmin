const modulename = 'WebServer:AgentInstall';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { all, one } from '@modules/Hosting/db';
import { agentOf, agentRequest } from '@modules/Hosting/agent';
import type { NodeRow } from '@modules/Hosting/wings';

/**
 * "Install the agent": for gmAdmin installed with its docker-compose.yml (not install.sh), the agent isn't on the
 * machine. gmAdmin asks the root helper in its container (scripts/docker/agent-installer.js) to install it through
 * Docker, by a request file, and reads how far it is from a status file.
 */
const tokenFile = () => process.env.GMADMIN_AGENT_TOKEN_FILE || '';
export const installDir = () => process.env.GMADMIN_AGENT_INSTALL_DIR || (tokenFile() ? path.join(path.dirname(tokenFile()), '.agent-install') : '');

const readStatus = () => {
    try {
        return JSON.parse(fs.readFileSync(path.join(installDir(), 'status.json'), 'utf8')) as { state: 'running' | 'done' | 'failed', step?: string, error?: string, note?: string, at: number };
    } catch {
        return null;
    }
};

/** Whether this machine's agent answers */
const localAgentWorks = async () => {
    const node = one<NodeRow>('SELECT * FROM nodes WHERE local = 1');
    if (!node || !agentOf(node)) return false;
    try {
        await agentRequest(node, 'GET', '/api/state', undefined, 5000);
        return true;
    } catch {
        return false;
    }
};

/** GET /gmadmin/agent: is there an agent (on this machine or any node), can it be installed from here, and how far is it */
export const agentInfo = async (ctx: AuthedCtx) => {
    const local = await localAgentWorks();
    const anyNode = local || all<NodeRow>('SELECT * FROM nodes WHERE local = 0').some((n) => !!agentOf(n));
    const dir = installDir();
    const status = readStatus();
    return ctx.send({
        installed: local,
        anyNode,
        //the helper is there when gmAdmin runs in its container with Docker's socket
        canInstall: ctx.admin.isFullAdmin && !!dir && fs.existsSync(dir),
        isHost: ctx.admin.isFullAdmin,
        install: status && Date.now() - status.at < 30 * 60_000 ? status : null,
    });
};

/** POST /gmadmin/agent/install (the host) */
export const agentInstall = async (ctx: AuthedCtx) => {
    if (!ctx.admin.isFullAdmin) return ctx.send({ error: 'Only the host can install the agent.' });
    const dir = installDir();
    if (!dir || !fs.existsSync(dir)) {
        return ctx.send({ error: 'gmAdmin can\'t install it from here (it needs Docker\'s socket, as in gmAdmin\'s docker-compose.yml). Run the install command on the machine instead.' });
    }
    const status = readStatus();
    if (status?.state === 'running' && Date.now() - status.at < 5 * 60_000) return ctx.send({ success: true });
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'running', step: 'Starting', at: Date.now() }));
    fs.writeFileSync(path.join(dir, 'request'), String(Date.now()));
    ctx.admin.logAction('Asked to install gmAdmin\'s agent on this machine.');
    console.log(`${modulename}: installing the agent`);
    return ctx.send({ success: true });
};
