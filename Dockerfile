# gmAdmin: the web panel, with Wings (Pelican, MIT) inside to run every game server in its own Docker container.
# Volume: /data (gmAdmin settings, databases, logs). Needs Docker's socket, see docker-compose.yml.

#### Wings ####
FROM ghcr.io/pelican/wings:latest AS wings

#### gmAdmin's agent (agent/: runs apps, NAS shares, playit.gg; it runs on the machine itself, see install.sh) ####
# The image carries the binary so install.sh and joining machines take it from here: one version for both.
FROM golang:1.26-bookworm AS agent
WORKDIR /src/agent
COPY agent/go.mod agent/go.sum ./
RUN go mod download
COPY agent/ ./
ARG GMADMIN_VERSION
# both kinds of 64-bit machine: other machines that join take theirs from gmAdmin
RUN for arch in amd64 arm64; do \
        CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -trimpath \
        -ldflags "-s -w -X github.com/MightyX3N/gmAdmin/agent/internal/core.Version=${GMADMIN_VERSION:-dev}" \
        -o /out/gmadmin-agent-linux-$arch ./cmd/gmadmin-agent || exit 1; \
    done

#### Build ####
FROM node:22-bookworm-slim AS build
# git: the build clones Pelican's egg collections for the game library
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY package.json package-lock.json ./
COPY core/package.json core/package.json
COPY panel/package.json panel/package.json
COPY shared/package.json shared/package.json
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY . .
ARG GMADMIN_VERSION
ARG GMADMIN_COMMIT
RUN GMADMIN_VERSION=${GMADMIN_VERSION} GMADMIN_COMMIT=${GMADMIN_COMMIT} npx tsx scripts/build/gmadmin.ts


#### Runtime ####
FROM node:22-bookworm-slim

# the 32-bit libc6 must be the very version of the installed 64-bit one (Debian's mirrors can be a step apart)
# 32-bit libraries for SteamCMD (Workshop downloads), procps for the memory stats, tini as PID 1
RUN dpkg --add-architecture i386 \
    && apt-get update \
    && LIBC="$(dpkg-query -W -f='${Version}' libc6)" \
    && apt-get install -y --no-install-recommends \
        "libc6:i386=$LIBC" "libc6-i386=$LIBC" ca-certificates curl tini procps util-linux \
        lib32gcc-s1 lib32stdc++6 lib32z1 libncurses6:i386 libtinfo6:i386 \
    && rm -rf /var/lib/apt/lists/*

# The node image already has a user with uid 1000 ("node"), used to install SteamCMD
ENV HOME=/home/node
RUN mkdir -p /opt/steamcmd /opt/gmadmin /data \
    && chown -R node:node /opt/steamcmd /opt/gmadmin /data
USER node

# SteamCMD (updates itself on first run)
# (the first self-update often exits non-zero even when it worked, so only that step may fail)
RUN \
    curl -fsSL https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz -o /tmp/steamcmd.tar.gz \
    && tar -xzf /tmp/steamcmd.tar.gz -C /opt/steamcmd && rm /tmp/steamcmd.tar.gz \
    && (/opt/steamcmd/steamcmd.sh +quit || true) \
    && test -x /opt/steamcmd/linux32/steamcmd

COPY --from=build --chown=node:node /src/dist /opt/gmadmin
COPY --from=wings /usr/bin/wings /usr/bin/wings
COPY --from=agent /out/ /opt/gmadmin/agent/

# Starts as root: fixes the volume owners, starts Wings (as root, it needs Docker), then runs gmAdmin as PUID/PGID (default 1000)
USER root
RUN cp "/opt/gmadmin/agent/gmadmin-agent-linux-$(dpkg --print-architecture)" /usr/local/bin/gmadmin-agent
COPY --chmod=755 scripts/docker/entrypoint.sh /usr/local/bin/gmadmin-entrypoint
# the machine's `gmadmin` command: install.sh and `gmadmin update` take it from here
COPY --chmod=755 scripts/gmadmin /opt/gmadmin/scripts/gmadmin
COPY scripts/docker/agent-installer.js /opt/gmadmin/scripts/agent-installer.js

ENV PUID=1000 \
    PGID=1000 \
    TXHOST_DATA_PATH=/data \
    TXHOST_SERVER_PATH=/data/server \
    GMADMIN_LOCAL_NODE_DIR=/data/wings \
    TXHOST_STEAMCMD=/opt/steamcmd/steamcmd.sh \
    TXHOST_TXA_PORT=40120 \
    GMADMIN_INSTALL_PATH=/opt/gmadmin

VOLUME ["/data"]
EXPOSE 40120/tcp

WORKDIR /opt/gmadmin
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/gmadmin-entrypoint"]
CMD ["node", "--enable-source-maps", "core/index.js"]
