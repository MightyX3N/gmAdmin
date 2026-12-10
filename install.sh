#!/usr/bin/env bash
# gmAdmin: install with one command, on a fresh Debian or Ubuntu machine (64-bit):
#
#   curl -fsSL https://mightyx3n.github.io/gmAdmin/install.sh | sudo bash
#
# What it does (the README lists the same steps to do by hand):
#   1. checks the machine (Debian or Ubuntu, 64-bit, run as root),
#   2. installs Docker with Docker's own script (get.docker.com) if it isn't there,
#   3. installs gmAdmin's agent (apps, network folders, playit.gg) as a system service, from gmAdmin's image,
#   4. puts gmAdmin's docker-compose.yml in /opt/gmadmin and starts it (Wings is built in: this machine is the first node),
#   5. adds the `gmadmin` command (status, doctor, update, revert...) and prints the address to open.
# Running it again updates gmAdmin and keeps its data (/opt/gmadmin/data).
set -euo pipefail

# Everything is in main(), run at the end: with `curl ... | bash` bash reads the script from the pipe, and a command
# that reads its input (docker compose) would otherwise eat the rest of it
main() {
DIR="${GMADMIN_DIR:-/opt/gmadmin}"
COMPOSE_URL="${GMADMIN_COMPOSE_URL:-https://raw.githubusercontent.com/MightyX3N/gmAdmin/main/docker-compose.yml}"
PORT="${TXHOST_TXA_PORT:-40120}"

step() { printf '\n\033[1;36m%s\033[0m\n' "$1"; }
ok() { printf '\033[32m✓\033[0m %s\n' "$1"; }
die() { printf '\033[31m✗ %s\033[0m\n' "$1" >&2; exit 1; }

step "Step 1 of 5: Checking this computer"
[ "$(id -u)" = 0 ] || die "Run it with sudo: it installs Docker and starts gmAdmin."
# shellcheck disable=SC1091
. /etc/os-release 2>/dev/null || die "Can't tell which Linux this is (no /etc/os-release)."
case " ${ID:-} ${ID_LIKE:-} " in
    *" debian "*|*" ubuntu "*) ;;
    *) die "This is ${PRETTY_NAME:-an unknown system}. This script is for Debian or Ubuntu; on others, follow the README's steps." ;;
esac
ARCH="$(uname -m)"
case "$ARCH" in x86_64|amd64|aarch64|arm64) ;; *) die "This is a $ARCH machine. gmAdmin needs 64-bit (x86_64 or arm64)." ;; esac
ok "${PRETTY_NAME:-Linux}, $ARCH"
# curl; cifs-utils: network folders (SMB); avahi-daemon: finding computers by their name; python3: the gmadmin command
NEED=""
for p in curl ca-certificates cifs-utils avahi-daemon python3; do dpkg -s "$p" >/dev/null 2>&1 || NEED="$NEED $p"; done
if [ -n "$NEED" ]; then
    # shellcheck disable=SC2086
    apt-get update -qq >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $NEED >/dev/null 2>&1 || die "Couldn't install:$NEED"
fi

step "Step 2 of 5: Installing Docker"
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
    ok "Docker is already here"
else
    curl -fsSL https://get.docker.com | sh >/tmp/gmadmin-docker-install.log 2>&1 \
        || die "Docker didn't install. See /tmp/gmadmin-docker-install.log"
fi
if ! docker info >/dev/null 2>&1; then
    systemctl enable --now docker >/dev/null 2>&1 || service docker start >/dev/null 2>&1 || (nohup dockerd >/var/log/dockerd.log 2>&1 &)
    for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
fi
docker info >/dev/null 2>&1 || die "Docker is installed but doesn't run."
ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null) is running"

step "Step 3 of 5: Installing gmAdmin's agent"
mkdir -p "$DIR" /etc/pelican /var/lib/pelican /var/log/pelican /tmp/pelican /etc/gmadmin
cd "$DIR"
curl -fsSL "$COMPOSE_URL" -o docker-compose.yml.new || die "Couldn't download docker-compose.yml from $COMPOSE_URL"
# a docker-compose.yml changed by hand is kept (the new one is next to it)
if [ -f docker-compose.yml ] && ! cmp -s docker-compose.yml docker-compose.yml.new && [ -f .compose-installed ] && ! cmp -s docker-compose.yml .compose-installed; then
    mv docker-compose.yml.new docker-compose.yml.latest
    ok "Kept your docker-compose.yml (the latest one is docker-compose.yml.latest)"
else
    mv docker-compose.yml.new docker-compose.yml
    cp docker-compose.yml .compose-installed
fi
if [ -n "${GMADMIN_IMAGE:-}" ]; then
    sed -i "s#image: ghcr.io/mightyx3n/gmadmin:latest#image: ${GMADMIN_IMAGE}#" docker-compose.yml
fi
[ -n "${GMADMIN_SKIP_PULL:-}" ] || docker compose pull -q || die "Couldn't download gmAdmin's image."
IMAGE="$(awk '/^[[:space:]]*image:/ {print $2; exit}' docker-compose.yml)"
# the agent and the gmadmin command come from the image, so they are the same version as gmAdmin
C="$(docker create "$IMAGE")" || die "Couldn't read gmAdmin's image."
docker cp "$C:/usr/local/bin/gmadmin-agent" /usr/local/bin/gmadmin-agent.new >/dev/null && chmod 755 /usr/local/bin/gmadmin-agent.new \
    && mv /usr/local/bin/gmadmin-agent.new /usr/local/bin/gmadmin-agent || { docker rm "$C" >/dev/null; die "The image has no agent."; }
docker cp "$C:/opt/gmadmin/scripts/gmadmin" /usr/local/bin/gmadmin.new >/dev/null && chmod 755 /usr/local/bin/gmadmin.new && mv /usr/local/bin/gmadmin.new /usr/local/bin/gmadmin
docker rm "$C" >/dev/null
# It runs on the machine itself, next to Docker: it mounts network folders (before Docker starts apps at boot, with
# gmadmin-nas.service, which it writes) and gives apps their own address on the home network.
cat >/etc/systemd/system/gmadmin-agent.service <<'UNIT'
[Unit]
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
UNIT
if [ -d /run/systemd/system ]; then
    systemctl daemon-reload
    systemctl enable gmadmin-agent >/dev/null 2>&1
    systemctl restart gmadmin-agent
else
    pkill -x gmadmin-agent 2>/dev/null || true
    GMADMIN_AGENT_LISTEN=127.0.0.1:40121 nohup /usr/local/bin/gmadmin-agent serve >/var/log/gmadmin-agent.log 2>&1 &
fi
for _ in $(seq 1 30); do [ -s /etc/gmadmin/agent.token ] && break; sleep 1; done
[ -s /etc/gmadmin/agent.token ] || die "The agent didn't start: journalctl -u gmadmin-agent -n 50"
ok "Agent $(/usr/local/bin/gmadmin-agent version 2>/dev/null) is running"

step "Step 4 of 5: Starting gmAdmin"
docker compose up -d >/dev/null 2>&1 || die "gmAdmin didn't start: cd $DIR && docker compose logs"
for _ in $(seq 1 90); do
    curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/" 2>/dev/null && break
    sleep 2
done
curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/" 2>/dev/null || die "gmAdmin started but doesn't answer on port ${PORT}: cd $DIR && docker compose logs"
VERSION="$(docker compose exec -T gmadmin node -e 'console.log(require("/opt/gmadmin/package.json").version)' 2>/dev/null || true)"
ok "gmAdmin ${VERSION} (with Wings)"

step "Step 5 of 5: Done"
ok "The gmadmin command: sudo gmadmin status, doctor, update, revert, reset-password <name>, apps"
IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
[ -n "$IP" ] || IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
printf '\n  Open  \033[1mhttp://%s:%s\033[0m\n' "$IP" "$PORT"
printf '  and make your owner account within 15 minutes.\n'
printf '  (Missed it? Run: sudo gmadmin restart)\n\n'
printf '  Open port %s (TCP) in your firewall for the panel, and your servers'"'"' ports (TCP and UDP).\n\n' "$PORT"
}
main </dev/null
