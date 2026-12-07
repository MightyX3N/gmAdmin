#!/bin/sh
# Starts as root to make /data writable for PUID/PGID (default 1000), then runs the hub as that user.
set -e
if [ "$(id -u)" = "0" ]; then
    PUID="${PUID:-1000}"
    PGID="${PGID:-1000}"
    mkdir -p /data
    if [ "$(stat -c %u:%g /data)" != "$PUID:$PGID" ]; then
        chown -R "$PUID:$PGID" /data
    fi
    exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi
if [ ! -w /data ]; then
    echo "[hub-entrypoint] /data is not writable by uid $(id -u). Run the container as root (the default) so it can fix this." >&2
    exit 1
fi
exec "$@"
