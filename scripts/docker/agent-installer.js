/**
 * Installs gmAdmin's agent on the machine gmAdmin's container runs on, when gmAdmin asks for it
 * ("Install the agent" in the panel). Runs as root inside the container, started by the entrypoint; gmAdmin itself
 * runs as a normal user and can't use Docker, so it only drops a request file and reads the status file.
 *
 * It does what install.sh does in its agent step, through Docker: a short-lived helper container from gmAdmin's own
 * image (so the agent is the same version as gmAdmin) copies the agent and the gmadmin command onto the machine,
 * writes the agent's service and starts it, then hands its token to gmAdmin.
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const DIR = process.env.GMADMIN_AGENT_INSTALL_DIR || '/data/.agent-install';
const REQUEST = path.join(DIR, 'request');
const STATUS = path.join(DIR, 'status.json');
const TOKEN_OUT = process.env.GMADMIN_AGENT_TOKEN_FILE || '/data/.agent-token';
const SOCKET = '/var/run/docker.sock';
const PUID = Number(process.env.PUID || 1000);
const PGID = Number(process.env.PGID || 1000);

const writeStatus = (s) => {
    fs.writeFileSync(STATUS + '.tmp', JSON.stringify({ ...s, at: Date.now() }));
    fs.renameSync(STATUS + '.tmp', STATUS);
    fs.chownSync(STATUS, PUID, PGID);
};

/** One call to Docker's API */
const docker = (method, p, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ socketPath: SOCKET, method, path: p, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode >= 400) return reject(new Error(`Docker: ${res.statusCode} ${text.slice(0, 300)}`));
            try { resolve(text ? JSON.parse(text) : null); } catch { resolve(text); }
        });
    });
    req.on('error', reject);
    req.setTimeout(15 * 60_000, () => req.destroy(new Error('Docker didn\'t answer in time.')));
    if (data) req.write(data);
    req.end();
});

/** This container's id (Docker mounts its own files from /var/lib/docker/containers/<id>/) */
const ownContainerId = () => {
    const info = fs.readFileSync('/proc/self/mountinfo', 'utf8');
    const m = /\/containers\/([0-9a-f]{64})\//.exec(info);
    if (!m) throw new Error('Can\'t tell which container gmAdmin is.');
    return m[1];
};

const UNIT = `[Unit]
Description=gmAdmin agent (apps, network folders, playit.gg)
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
Environment=GMADMIN_AGENT_LISTEN=127.0.0.1:40121
ExecStart=/usr/local/bin/gmadmin-agent serve
Restart=always
RestartSec=3
# Apps keep running when the agent restarts or updates.
KillMode=process

[Install]
WantedBy=multi-user.target
`;

//runs in a helper container: the machine's files are at /host
const SCRIPT = `set -e
echo "STEP Copying the agent"
cp /usr/local/bin/gmadmin-agent /host/usr/local/bin/gmadmin-agent.new && chmod 755 /host/usr/local/bin/gmadmin-agent.new && mv /host/usr/local/bin/gmadmin-agent.new /host/usr/local/bin/gmadmin-agent
cp /opt/gmadmin/scripts/gmadmin /host/usr/local/bin/gmadmin.new && chmod 755 /host/usr/local/bin/gmadmin.new && mv /host/usr/local/bin/gmadmin.new /host/usr/local/bin/gmadmin
mkdir -p /host/etc/gmadmin
echo "STEP Installing what network folders need"
if [ -x /host/usr/bin/dpkg ]; then
    NEED=""
    for p in cifs-utils avahi-daemon python3; do chroot /host dpkg -s "$p" >/dev/null 2>&1 || NEED="$NEED $p"; done
    if [ -n "$NEED" ]; then
        (chroot /host apt-get update -qq && chroot /host env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $NEED) >/dev/null 2>&1 || echo "NOTE Could not install:$NEED (network folders may not work)"
    fi
fi
echo "STEP Starting the agent"
# a machine with systemd: a service, like the install command makes (started before Docker's apps at boot)
if [ -d /host/run/systemd/system ] && nsenter -t 1 -m -- true 2>/dev/null; then
    printf '%s' "$UNIT" > /host/etc/systemd/system/gmadmin-agent.service
    nsenter -t 1 -m -- systemctl daemon-reload
    nsenter -t 1 -m -- systemctl enable gmadmin-agent >/dev/null 2>&1
    nsenter -t 1 -m -- systemctl restart gmadmin-agent
    echo "MODE systemd"
else
    echo "MODE container"
fi
`;

//after the agent started: its token (it makes one on its first start)
const WAIT = `for i in $(seq 1 45); do [ -s /host/etc/gmadmin/agent.token ] && break; sleep 1; done
[ -s /host/etc/gmadmin/agent.token ] || { echo "FAIL The agent didn't start."; exit 1; }
echo "TOKEN $(cat /host/etc/gmadmin/agent.token)"
`;

/** Runs a script in a short-lived helper from gmAdmin's own image, with the machine's files at /host; returns its output */
/** The image gmAdmin's container runs, for helpers. Its ID can be gone after a download moved the tag (Docker's
 * containerd image store drops untagged images), then the image by name is the same gmAdmin or a newer one. */
const ownImage = async (self) => {
    const byId = await docker('GET', `/images/${encodeURIComponent(self.Image)}/json`).then(() => true, () => false);
    return byId || !self.Config?.Image ? self.Image : self.Config.Image;
};

const helper = async (image, script, onLine) => {
    const created = await docker('POST', '/containers/create', {
        Image: image,
        User: 'root',
        Entrypoint: ['/bin/sh', '-c', script],
        Env: [`UNIT=${UNIT}`],
        Tty: true,
        Labels: { 'gmadmin.helper': 'agent-install' },
        HostConfig: { Privileged: true, PidMode: 'host', NetworkMode: 'host', Binds: ['/:/host'] },
    });
    const id = created.Id;
    try {
        await docker('POST', `/containers/${id}/start`);
        let done = false;
        const watch = (async () => {
            while (!done) {
                await new Promise((r) => setTimeout(r, 1000));
                const log = String(await docker('GET', `/containers/${id}/logs?stdout=1&stderr=1`).catch(() => ''));
                if (!done && onLine) onLine(log);
            }
        })();
        const result = await docker('POST', `/containers/${id}/wait`);
        done = true;
        await watch;
        const log = String(await docker('GET', `/containers/${id}/logs?stdout=1&stderr=1`));
        if (result?.StatusCode !== 0) {
            const fail = /FAIL (.+)/.exec(log)?.[1] ?? log.trim().split(/\r?\n/).filter((l) => !/^(STEP|NOTE) /.test(l)).slice(-3).join(' ');
            throw new Error(fail || 'The install stopped.');
        }
        return log;
    } finally {
        await docker('DELETE', `/containers/${id}?force=1`).catch(() => { });
    }
};

/**
 * A machine without systemd (or where gmAdmin can't reach it): the agent runs in its own always-restarting container
 * that works on the machine itself (its files, network and processes); the NAS shares it mounts reach Docker's apps.
 */
const agentContainer = async (image) => {
    await docker('DELETE', '/containers/gmadmin-agent?force=1').catch(() => { });
    const create = (binds) => docker('POST', '/containers/create?name=gmadmin-agent', {
        Image: image,
        User: 'root',
        Entrypoint: ['chroot', '/host', '/usr/local/bin/gmadmin-agent', 'serve'],
        Env: ['GMADMIN_AGENT_LISTEN=127.0.0.1:40121', ...(process.env.GMADMIN_STORE_URL ? [`GMADMIN_STORE_URL=${process.env.GMADMIN_STORE_URL}`] : [])],
        Labels: { 'gmadmin.agent': '1' },
        HostConfig: {
            Privileged: true, PidMode: 'host', NetworkMode: 'host', RestartPolicy: { Name: 'always' },
            Binds: binds,
        },
    });
    //shared, so NAS shares it mounts are seen by Docker's apps (a machine whose / isn't shared: without)
    try {
        await create(['/:/host:rshared']);
        await docker('POST', '/containers/gmadmin-agent/start');
    } catch {
        await docker('DELETE', '/containers/gmadmin-agent?force=1').catch(() => { });
        await create(['/:/host']);
        await docker('POST', '/containers/gmadmin-agent/start');
    }
};

const install = async () => {
    writeStatus({ state: 'running', step: 'Starting' });
    const self = await docker('GET', `/containers/${ownContainerId()}/json`);
    const steps = (log) => {
        const s = log.split(/\r?\n/).filter((l) => l.startsWith('STEP '));
        if (s.length) writeStatus({ state: 'running', step: s[s.length - 1].slice(5).trim() });
    };
    const log = await helper(await ownImage(self), SCRIPT, steps);
    const note = log.split(/\r?\n/).filter((l) => l.startsWith('NOTE ')).map((l) => l.slice(5).trim()).join(' ');
    if (/MODE container/.test(log)) await agentContainer(await ownImage(self));
    const wait = await helper(await ownImage(self), WAIT);
    const token = /TOKEN (\S+)/.exec(wait)?.[1];
    if (!token) throw new Error('The agent didn\'t give its key.');
    fs.writeFileSync(TOKEN_OUT, token.trim() + '\n', { mode: 0o600 });
    fs.chownSync(TOKEN_OUT, PUID, PGID);
    writeStatus({ state: 'done', note: note || undefined });
};

/*
 * Keeping the agent the same version as gmAdmin. Only "Install the agent" (and `gmadmin update`) copied the agent onto
 * the machine, so updating gmAdmin any other way (Update now with a compose file, docker compose pull, an app manager)
 * left the old agent running. Now, whenever gmAdmin starts, the agent on the machine is compared with the one in
 * gmAdmin's image; when they differ it is copied over and restarted. A machine without an agent is left alone. Apps
 * keep running while the agent restarts.
 */
const AGENT_UPDATE = path.join(DIR, 'agent-update.json');
const UPDATE_AGENT = `set -e
[ -x /host/usr/local/bin/gmadmin-agent ] || { echo "NONE"; exit 0; }
NEW="$(sha256sum /usr/local/bin/gmadmin-agent | cut -d' ' -f1)"
OLD="$(sha256sum /host/usr/local/bin/gmadmin-agent | cut -d' ' -f1)"
[ "$NEW" = "$OLD" ] && { echo "SAME"; exit 0; }
cp /usr/local/bin/gmadmin-agent /host/usr/local/bin/gmadmin-agent.new && chmod 755 /host/usr/local/bin/gmadmin-agent.new && mv /host/usr/local/bin/gmadmin-agent.new /host/usr/local/bin/gmadmin-agent
cp /opt/gmadmin/scripts/gmadmin /host/usr/local/bin/gmadmin.new && chmod 755 /host/usr/local/bin/gmadmin.new && mv /host/usr/local/bin/gmadmin.new /host/usr/local/bin/gmadmin
if [ -f /host/etc/systemd/system/gmadmin-agent.service ] && nsenter -t 1 -m -- true 2>/dev/null; then
    nsenter -t 1 -m -- systemctl restart gmadmin-agent
    echo "UPDATED systemd"
else
    echo "UPDATED container"
fi
`;
const updateAgent = async () => {
    const self = await docker('GET', `/containers/${ownContainerId()}/json`);
    const log = await helper(await ownImage(self), UPDATE_AGENT);
    if (/UPDATED container/.test(log)) {
        //the agent's own container runs the machine's copy: a restart starts the new one
        const has = await docker('GET', '/containers/gmadmin-agent/json').then(() => true, () => false);
        if (has) await docker('POST', '/containers/gmadmin-agent/restart');
    }
    const state = /UPDATED/.test(log) ? 'updated' : /SAME/.test(log) ? 'same' : 'none';
    writeJson(AGENT_UPDATE, { state });
    console.log(state === 'updated' ? 'The agent on this machine was updated to the one in this gmAdmin.'
        : state === 'same' ? 'The agent on this machine is up to date.' : 'No agent on this machine yet.');
};

/*
 * Updating gmAdmin ("Check for updates" → Update now in the panel).
 * The update runs in a helper container on the machine that outlives gmAdmin's own container (which gets replaced):
 * with gmAdmin's command (install.sh) it is `gmadmin update` (keeps the version before, goes back if the new one
 * doesn't start); with only a compose file, `docker compose pull` and `up -d` in that folder.
 * The helper writes how it went into gmAdmin's data folder, so the new gmAdmin can tell.
 */
const UPDATE_REQUEST = path.join(DIR, 'update-request');
const PROBE_REQUEST = path.join(DIR, 'update-probe-request');
const UPDATE_STATUS = path.join(DIR, 'update.json');
const PROBE = path.join(DIR, 'update-probe.json');
const writeJson = (file, data) => {
    fs.writeFileSync(file + '.tmp', JSON.stringify({ ...data, at: Date.now() }));
    fs.renameSync(file + '.tmp', file);
    fs.chownSync(file, PUID, PGID);
};
const sh = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

/** How this gmAdmin can be updated: 'command' (gmadmin update), 'compose' (its compose folder) or 'none' */
const probeUpdate = async () => {
    const self = await docker('GET', `/containers/${ownContainerId()}/json`);
    const wd = self.Config?.Labels?.['com.docker.compose.project.working_dir'] ?? '';
    if (!wd) return { how: 'none', why: 'gmAdmin wasn\'t started with Docker Compose.' };
    const log = await helper(await ownImage(self), `[ -x /host/usr/local/bin/gmadmin ] && [ -f /host${wd}/docker-compose.yml ] && grep -q '^DIR="\${GMADMIN_DIR:-' /host/usr/local/bin/gmadmin && echo "HAS command"
chroot /host docker compose version >/dev/null 2>&1 && echo "HAS compose"
true`);
    if (/HAS command/.test(log)) return { how: 'command', dir: wd };
    if (/HAS compose/.test(log)) return { how: 'compose', dir: wd };
    return { how: 'none', dir: wd, why: 'Docker Compose isn\'t on the machine.' };
};

const runUpdate = async () => {
    const self = await docker('GET', `/containers/${ownContainerId()}/json`);
    const probe = await probeUpdate();
    writeJson(PROBE, probe);
    if (probe.how === 'none') throw new Error(probe.why);
    const dataMount = (self.Mounts ?? []).find((m) => m.Destination === '/data');
    if (!dataMount?.Source) throw new Error('Can\'t tell where gmAdmin keeps its data on the machine.');
    const out = `/host${dataMount.Source}/.agent-install/update.json`;
    let from = '';
    try { from = String(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'build.json'), 'utf8')).commit ?? '').replace(/[^0-9a-f]/g, ''); } catch { }
    //w <state> <error>: the status file, written on the machine (gmAdmin's /data) so the new gmAdmin reads it
    const writer = `w() { printf '{"state":"%s","from":"${from}","at":%s000,"error":"%s"}' "$1" "$(date +%s)" "$2" > ${sh(out)}.tmp && chown ${PUID}:${PGID} ${sh(out)}.tmp && mv ${sh(out)}.tmp ${sh(out)}; }`;
    //the project name, files and folder gmAdmin was started with, so Compose replaces this container instead of making
    //a second one with the same name (a folder name, -p or a .env file can make the name differ from the folder's), and
    //./ paths stay the same (with -f, Compose would take the compose file's folder; an app manager can run it elsewhere)
    const labels = self.Config?.Labels ?? {};
    const project = labels['com.docker.compose.project'] ?? '';
    const files = String(labels['com.docker.compose.project.config_files'] ?? '').split(',').filter(Boolean);
    const composeEnv = [
        project ? `COMPOSE_PROJECT_NAME=${sh(project)}` : '',
        files.length && !files.some((f) => f.includes(':')) ? `COMPOSE_FILE=${sh(files.join(':'))}` : '',
    ].filter(Boolean).join(' ');
    //settings files: Compose reads only the project folder's .env by itself, but an app manager (ZeroOS, gmAdmin's
    //agent) can run gmAdmin from a folder under its own and give it the .env next to the compose file as well.
    //Which of them are there is looked at on the machine (EF, in the helper below), the project folder's first.
    const envCandidates = [...new Set([probe.dir, files[0] ? path.posix.dirname(files[0]) : ''].filter(Boolean)
        .map((d) => path.posix.join(d, '.env')))].filter((f) => !/[\s,'"$`\\]/.test(f));
    const findEnv = `EF=""; for f in ${envCandidates.map(sh).join(' ')}; do [ -f "/host$f" ] && EF="\${EF:+$EF,}$f"; done`;
    const composeEnvFiles = ' ${EF:+COMPOSE_ENV_FILES=$EF}';
    const cmd = probe.how === 'command'
        ? `chroot /host env HOME=/root ${composeEnv}${composeEnvFiles} GMADMIN_DIR=${sh(probe.dir)} /usr/local/bin/gmadmin update`
        : `chroot /host env HOME=/root ${composeEnv}${composeEnvFiles} sh -c ${sh(`cd ${sh(probe.dir)} && docker compose --project-directory . pull -q && docker compose --project-directory . up -d`)}`;
    writeJson(UPDATE_STATUS, { state: 'running', from, how: probe.how });
    //started, not waited for: gmAdmin (and this process) is replaced while it runs
    const created = await docker('POST', '/containers/create', {
        Image: await ownImage(self),
        User: 'root',
        Entrypoint: ['/bin/sh', '-c', `${writer}
${findEnv}
if OUT="$(${cmd} 2>&1)"; then w done ""; else w failed "$(printf '%s' "$OUT" | tail -n 3 | tr -d '"\\\\' | tr '\\n' ' ')"; fi`],
        Labels: { 'gmadmin.helper': 'update' },
        HostConfig: { Privileged: true, PidMode: 'host', NetworkMode: 'host', Binds: ['/:/host'], AutoRemove: true },
    });
    await docker('POST', `/containers/${created.Id}/start`);
};

fs.mkdirSync(DIR, { recursive: true });
fs.chownSync(DIR, PUID, PGID);
//first: the agent the same version as this gmAdmin (nothing else runs until that's done)
let busy = true;
updateAgent()
    .catch((error) => {
        console.log(`The agent couldn't be updated: ${error.message}`);
        try { writeJson(AGENT_UPDATE, { state: 'failed', error: error.message }); } catch { }
    })
    .finally(() => { busy = false; });
setInterval(async () => {
    if (busy) return;
    const job = fs.existsSync(REQUEST) ? 'agent' : fs.existsSync(UPDATE_REQUEST) ? 'update' : fs.existsSync(PROBE_REQUEST) ? 'probe' : null;
    if (!job) return;
    busy = true;
    try { fs.unlinkSync({ agent: REQUEST, update: UPDATE_REQUEST, probe: PROBE_REQUEST }[job]); } catch { }
    try {
        if (job === 'agent') await install();
        else if (job === 'update') await runUpdate();
        else writeJson(PROBE, await probeUpdate());
    } catch (error) {
        if (job === 'agent') writeStatus({ state: 'failed', error: error.message });
        else if (job === 'update') writeJson(UPDATE_STATUS, { state: 'failed', error: error.message });
        else writeJson(PROBE, { how: 'none', why: error.message });
    }
    busy = false;
}, 1000);
