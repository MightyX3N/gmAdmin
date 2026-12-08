#!/bin/sh
# gmAdmin container entrypoint.
# Starts as root, makes sure the volumes belong to the user gmAdmin runs as (PUID/PGID, default 1000),
# then runs gmAdmin as that user. Bind-mounted folders created by Docker or other tools are owned by root,
# which gmAdmin can't write to otherwise.
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
    for dir in /data /server /opt/steamcmd /home/node; do
        mkdir -p "$dir"
        if [ "$(stat -c '%u:%g' "$dir")" != "$PUID:$PGID" ]; then
            echo "[gmadmin-entrypoint] Giving $dir to $PUID:$PGID"
            chown -R "$PUID:$PGID" "$dir"
        fi
    done
    # The folder shared with Wings on this machine (gmAdmin writes Wings' config.yml there)
    if [ -n "$GMADMIN_LOCAL_NODE_DIR" ]; then
        mkdir -p "$GMADMIN_LOCAL_NODE_DIR"
        chown "$PUID:$PGID" "$GMADMIN_LOCAL_NODE_DIR"
        if [ -f "$GMADMIN_LOCAL_NODE_DIR/config.yml" ]; then chown "$PUID:$PGID" "$GMADMIN_LOCAL_NODE_DIR/config.yml"; fi
    fi
    # Files of game servers on this machine: Wings makes this folder for root only, so gmAdmin (another user)
    # couldn't get into it to reach each server's folder (those belong to gmAdmin's user)
    if [ -d /var/lib/pelican/volumes ]; then chmod 711 /var/lib/pelican/volumes; fi
    export HOME=/home/node
    exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi

# Already running as a normal user (eg. `user:` set in compose)
for dir in /data /server; do
    if [ ! -w "$dir" ]; then
        echo "[gmadmin-entrypoint] $dir is not writable by uid $(id -u). Run the container as root (the default) so it can fix this, or chown the folder to $(id -u)." >&2
        exit 1
    fi
done
exec "$@"
