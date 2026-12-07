#!/bin/sh
# Starts as root to make /data (and the Wings config folder, if used) writable for PUID/PGID (default 1000), then runs the hub as that user.
set -e
if [ "$(id -u)" = "0" ]; then
    PUID="${PUID:-1000}"
    PGID="${PGID:-1000}"
    mkdir -p /data
    if [ "$(stat -c %u:%g /data)" != "$PUID:$PGID" ]; then
        chown -R "$PUID:$PGID" /data
    fi
    # The folder shared with Wings on this machine (the hub writes Wings' config.yml there)
    if [ -n "$HUB_LOCAL_NODE_DIR" ]; then
        mkdir -p "$HUB_LOCAL_NODE_DIR"
        chown "$PUID:$PGID" "$HUB_LOCAL_NODE_DIR"
        if [ -f "$HUB_LOCAL_NODE_DIR/config.yml" ]; then chown "$PUID:$PGID" "$HUB_LOCAL_NODE_DIR/config.yml"; fi
    fi
    exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi
if [ ! -w /data ]; then
    echo "[hub-entrypoint] /data is not writable by uid $(id -u). Run the container as root (the default) so it can fix this." >&2
    exit 1
fi
exec "$@"
