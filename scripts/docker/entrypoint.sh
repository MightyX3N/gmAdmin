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
