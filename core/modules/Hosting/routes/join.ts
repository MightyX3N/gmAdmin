/**
 * Adding a machine with one command: the host gets `curl -fsSL <gmAdmin>/join/<code> | sudo bash` on the Nodes page.
 * GET /join/<code> is that script, POST /join/<code> is the machine calling in: it becomes a node and gets
 * its Wings config. A code works once, for an hour.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { txEnv } from '@core/globalData';
import Router from '@koa/router';
import { one, run, tx } from '../db';
import { randomToken } from '../auth';
import { hostingConfig } from '../config';
import { buildNodeConfig, DEFAULT_WINGS_PORT, type NodeRow } from '../wings';
import { defaultGroupId, measuredOf, measureNodeNow } from '../nodeHealth';

export const JOIN_TTL_MS = 60 * 60_000;
export type JoinRow = { code: string, name: string, group_id: number | null, created_at: number, expires_at: number, node_id: number | null };


export const newJoinCode = (name: string, groupId: number | null) => {
    //readable, hard to guess: 4+4 from an alphabet without look-alikes, plus a long secret part
    const abc = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
    const pick = (n: number) => Array.from(crypto.randomBytes(n), (b) => abc[b % abc.length]).join('');
    const code = `${pick(4)}-${pick(4)}-${randomToken(12).replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
    const now = Date.now();
    run('INSERT INTO node_joins (code, name, group_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', code, name, groupId, now, now + JOIN_TTL_MS);
    return { code, expiresAt: now + JOIN_TTL_MS };
};
export const joinCommand = (code: string) => `curl -fsSL ${hostingConfig.publicUrl().replace(/\/+$/, '')}/join/${code} | sudo bash`;

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const failScript = (msg: string) => `#!/bin/sh\necho ${shQuote(`gmAdmin: ${msg}`)} >&2\nexit 1\n`;

/** The script the new machine runs */
const joinScript = (panel: string, code: string, name: string) => `#!/usr/bin/env bash
# gmAdmin: makes this machine a node of ${panel}
# It installs Docker (if it isn't there), gmAdmin's agent (apps, network folders, playit.gg) as a system service, then
# runs Wings (by the Pelican project) in a container, set up to join gmAdmin.
set -euo pipefail
# everything runs in main() at the end: with curl ... | bash, a command reading its input would eat the rest of the script
main() {
PANEL=${shQuote(panel)}
CODE=${shQuote(code)}
NODE_NAME=${shQuote(name)}
WINGS_IMAGE='ghcr.io/pelican/wings:latest'
c_step() { printf '\\n\\033[1;36m%s\\033[0m\\n' "$1"; }
c_ok() { printf '\\033[32m✓\\033[0m %s\\n' "$1"; }
die() { printf '\\033[31m✗ %s\\033[0m\\n' "$1" >&2; exit 1; }

c_step "Step 1 of 5: Checking this computer"
[ "$(id -u)" = 0 ] || die "Run it with sudo (it installs Docker and starts Wings)."
. /etc/os-release 2>/dev/null || die "Can't tell which Linux this is (no /etc/os-release)."
case " \${ID:-} \${ID_LIKE:-} " in
    *" debian "*|*" ubuntu "*) ;;
    *) die "This is \${PRETTY_NAME:-an unknown system}. gmAdmin's nodes run on Debian or Ubuntu." ;;
esac
ARCH="$(uname -m)"
case "$ARCH" in x86_64|amd64|aarch64|arm64) ;; *) die "This is a $ARCH machine. gmAdmin's nodes need 64-bit (x86_64 or arm64)." ;; esac
c_ok "\${PRETTY_NAME:-Linux}, $ARCH"
NEED=""
for p in curl ca-certificates cifs-utils avahi-daemon; do dpkg -s "$p" >/dev/null 2>&1 || NEED="$NEED $p"; done
[ -z "$NEED" ] || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $NEED >/dev/null; }

c_step "Step 2 of 5: Docker"
if ! command -v docker >/dev/null; then
    curl -fsSL https://get.docker.com | sh >/tmp/gmadmin-docker-install.log 2>&1 || die "Docker didn't install. See /tmp/gmadmin-docker-install.log"
fi
if ! docker info >/dev/null 2>&1; then
    systemctl enable --now docker >/dev/null 2>&1 || service docker start >/dev/null 2>&1 || (nohup dockerd >/var/log/dockerd.log 2>&1 &)
    for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
fi
docker info >/dev/null 2>&1 || die "Docker is installed but doesn't run."
c_ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null)"

c_step "Step 3 of 5: Joining gmAdmin"
mkdir -p /etc/pelican /var/lib/pelican/volumes /var/log/pelican /tmp/pelican
if ! curl -fsS -X POST -H 'Content-Type: application/json' \\
    -d "{\\"hostname\\":\\"$(hostname)\\",\\"os\\":\\"\${PRETTY_NAME:-}\\",\\"arch\\":\\"$ARCH\\"}" \\
    -o /etc/pelican/config.yml.new "$PANEL/join/$CODE"; then
    rm -f /etc/pelican/config.yml.new
    die "gmAdmin didn't take this machine. The command works once and for one hour: make a new one on the Nodes page."
fi
mv /etc/pelican/config.yml.new /etc/pelican/config.yml
# a machine without IPv6: Wings' network for the servers without it too (Wings stops otherwise)
if [ ! -e /proc/sys/net/ipv6/conf/all/disable_ipv6 ] || [ "$(cat /proc/sys/net/ipv6/conf/all/disable_ipv6)" = 1 ]; then
    printf 'docker:\\n  network:\\n    IPv6: false\\n' >> /etc/pelican/config.yml
fi
chmod 600 /etc/pelican/config.yml
c_ok "Joined as $NODE_NAME"

c_step "Step 4 of 5: gmAdmin's agent (apps, network folders, playit.gg)"
case "$ARCH" in x86_64|amd64) GOARCH=amd64 ;; *) GOARCH=arm64 ;; esac
mkdir -p /etc/gmadmin
curl -fsS "$PANEL/join/$CODE/agent/$GOARCH" -o /usr/local/bin/gmadmin-agent.new || die "Couldn't download gmAdmin's agent."
chmod 755 /usr/local/bin/gmadmin-agent.new && mv /usr/local/bin/gmadmin-agent.new /usr/local/bin/gmadmin-agent
( umask 077; curl -fsS -X POST "$PANEL/join/$CODE/agent" -o /etc/gmadmin/agent.token ) || die "gmAdmin didn't give the agent its key."
cat >/etc/systemd/system/gmadmin-agent.service <<'UNIT'
[Unit]
Description=gmAdmin agent (apps, network folders, playit.gg)
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
Environment=GMADMIN_AGENT_LISTEN=:40121
ExecStart=/usr/local/bin/gmadmin-agent serve
Restart=always
RestartSec=3
KillMode=process

[Install]
WantedBy=multi-user.target
UNIT
if [ -d /run/systemd/system ]; then
    systemctl daemon-reload && systemctl enable gmadmin-agent >/dev/null 2>&1 && systemctl restart gmadmin-agent
else
    pkill -x gmadmin-agent 2>/dev/null || true
    GMADMIN_AGENT_LISTEN=:40121 nohup /usr/local/bin/gmadmin-agent serve >/var/log/gmadmin-agent.log 2>&1 &
fi
c_ok "Agent $(/usr/local/bin/gmadmin-agent version 2>/dev/null) is running (port 40121, for gmAdmin only)"

c_step "Step 5 of 5: Starting Wings"
docker rm -f gmadmin-wings >/dev/null 2>&1 || true
docker run -d --name gmadmin-wings --restart unless-stopped --network host --tty \\
    -v /var/run/docker.sock:/var/run/docker.sock \\
    -v /var/lib/docker/containers/:/var/lib/docker/containers/ \\
    -v /etc/pelican/:/etc/pelican/ \\
    -v /var/lib/pelican/:/var/lib/pelican/ \\
    -v /var/log/pelican/:/var/log/pelican/ \\
    -v /tmp/pelican/:/tmp/pelican/ \\
    -v /etc/ssl/certs:/etc/ssl/certs:ro \\
    -e TZ="$(cat /etc/timezone 2>/dev/null || echo UTC)" \\
    "$WINGS_IMAGE" >/dev/null || die "Wings didn't start: docker logs gmadmin-wings"
c_ok "Wings is running"
printf '\\n  Done. %s shows up on gmAdmin'"'"'s Nodes page by itself.\\n\\n' "$NODE_NAME"
}
main </dev/null
`;

/** Wings starts in a moment: measure it as soon as it answers (tries for 5 minutes) */
const watchNode = (id: number) => {
    let tries = 0;
    const check = async () => {
        const m = await measureNodeNow(id).catch(() => null);
        if (!m?.online && ++tries < 60) setTimeout(() => void check(), 5000).unref?.();
    };
    setTimeout(() => void check(), 5000).unref?.();
};

export const joinRouter = () => {
    const r = new Router({ prefix: '/join' });
    const valid = (code: string): { error?: string, join?: JoinRow, node?: NodeRow } => {
        const j = one<JoinRow>('SELECT * FROM node_joins WHERE code = ?', code);
        if (!j) return { error: 'This command is not known. Make a new one on the Nodes page.' };
        if (j.expires_at < Date.now()) return { error: 'This command expired (it works for one hour). Make a new one on the Nodes page.' };
        if (j.node_id) {
            //the machine joined but its Wings never answered (the script stopped after joining): running it again finishes it
            const node = one<NodeRow>('SELECT * FROM nodes WHERE id = ?', j.node_id);
            if (!node || measuredOf(node)?.online || node.memory > 0) return { error: 'This command was already used. Make a new one on the Nodes page.' };
            return { join: j, node };
        }
        return { join: j };
    };
    r.get('/:code', (ctx) => {
        ctx.type = 'text/x-shellscript';
        const v = valid(String(ctx.params.code));
        ctx.body = v.join ? joinScript(hostingConfig.publicUrl().replace(/\/+$/, ''), v.join.code, v.join.name) : failScript(v.error!);
    });
    //the agent for the machine's kind (amd64, arm64), from gmAdmin's image
    r.get('/:code/agent/:arch', (ctx) => {
        const v = valid(String(ctx.params.code));
        const arch = String(ctx.params.arch);
        const file = path.join(txEnv.txaPath, 'agent', `gmadmin-agent-linux-${arch}`);
        if (!v.node || !['amd64', 'arm64'].includes(arch) || !fs.existsSync(file)) {
            ctx.status = 404;
            ctx.body = v.error ?? 'There is no agent for this machine.';
            return;
        }
        ctx.type = 'application/octet-stream';
        ctx.body = fs.createReadStream(file);
    });
    //the agent's key: gmAdmin keeps it with the node, the machine in /etc/gmadmin/agent.token
    r.post('/:code/agent', (ctx) => {
        const v = valid(String(ctx.params.code));
        if (!v.node) {
            ctx.status = 403;
            ctx.body = v.error ?? 'Join first.';
            return;
        }
        const token = randomToken(48);
        //its address follows the node's (port 40121 of it)
        run('UPDATE nodes SET agent_url = NULL, agent_token = ? WHERE id = ?', token, v.node.id);
        ctx.type = 'text/plain';
        ctx.body = token;
    });
    r.post('/:code', (ctx) => {
        const v = valid(String(ctx.params.code));
        if (!v.join) {
            ctx.status = 403;
            ctx.body = v.error;
            return;
        }
        const j = v.join;
        if (v.node) {
            ctx.type = 'text/yaml';
            ctx.body = buildNodeConfig(v.node, hostingConfig.publicUrl());
            watchNode(v.node.id);
            return;
        }
        //gmAdmin reaches the machine (and players join it) where it called from: the host can change it on the node's page
        const ip = ctx.ip.replace(/^::ffff:/, '');
        let name = j.name;
        for (let n = 2; one('SELECT id FROM nodes WHERE name = ?', name); n++) name = `${j.name}-${n}`;
        const node = tx(() => {
            const res = run(`INSERT INTO nodes (uuid, name, fqdn, scheme, daemon_port, sftp_port, public_ip, token_id, token,
                memory, disk, accepts_new, created_at, auto_ports, group_id, auto_size, config_remote)
                VALUES (?, ?, ?, 'http', ?, 2022, ?, ?, ?, 0, 0, 1, ?, 1, ?, 1, ?)`,
            crypto.randomUUID(), name, ip, DEFAULT_WINGS_PORT, ip, randomToken(12).replace(/[^A-Za-z0-9]/g, '').slice(0, 16), randomToken(48),
            Date.now(), j.group_id ?? defaultGroupId(), hostingConfig.publicUrl());
            const id = Number(res.lastInsertRowid);
            run('UPDATE node_joins SET node_id = ? WHERE code = ?', id, j.code);
            return one<NodeRow>('SELECT * FROM nodes WHERE id = ?', id)!;
        });
        ctx.type = 'text/yaml';
        ctx.body = buildNodeConfig(node, hostingConfig.publicUrl());
        watchNode(node.id);
    });
    return r;
};

/** Old codes go away a day after they expired */
export const cleanJoins = () => run('DELETE FROM node_joins WHERE expires_at < ?', Date.now() - 86_400_000);

