# gmAdmin: the web panel, with Wings (Pelican, MIT) inside to run every game server in its own Docker container.
# Volume: /data (gmAdmin settings, databases, logs). Needs Docker's socket, see docker-compose.yml.

#### Wings ####
FROM ghcr.io/pelican/wings:latest AS wings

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

# 32-bit libraries for SteamCMD (Workshop downloads), procps for the memory stats, tini as PID 1
RUN dpkg --add-architecture i386 \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl tini procps util-linux \
        lib32gcc-s1 lib32stdc++6 libc6-i386 lib32z1 libncurses6:i386 libtinfo6:i386 \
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

# Starts as root: fixes the volume owners, starts Wings (as root, it needs Docker), then runs gmAdmin as PUID/PGID (default 1000)
USER root
COPY --chmod=755 scripts/docker/entrypoint.sh /usr/local/bin/gmadmin-entrypoint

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
