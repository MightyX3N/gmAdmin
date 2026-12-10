#!/bin/sh
# gmAdmin container entrypoint.
# Starts as root, makes sure the volumes belong to the user gmAdmin runs as (PUID/PGID, default 1000),
# starts Wings (which runs the game servers through Docker), then runs gmAdmin as that user.
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
    for dir in /data /opt/steamcmd /home/node; do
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
    mkdir -p /var/lib/pelican/volumes && chmod 711 /var/lib/pelican/volumes
    # Wings: runs as root (it needs Docker), game servers run as PUID/PGID so gmAdmin can work with their files.
    # gmAdmin writes its config on the first start; Wings starts as soon as it's there, and again if it stops.
    # Wings runs them as the user named in its config (gmAdmin writes "gmadmin"): made here with PUID/PGID.
    WINGS_USERNAME="${WINGS_USERNAME:-gmadmin}"
    export WINGS_USERNAME
    if ! id "$WINGS_USERNAME" >/dev/null 2>&1; then
        getent group "$PGID" >/dev/null 2>&1 || groupadd -g "$PGID" "$WINGS_USERNAME"
        useradd -o -M -N -u "$PUID" -g "$PGID" -d /home/node -s /usr/sbin/nologin "$WINGS_USERNAME"
    fi
    if [ -n "$GMADMIN_LOCAL_NODE_DIR" ] && [ -x /usr/bin/wings ]; then
        (
            while true; do
                if [ -f "$GMADMIN_LOCAL_NODE_DIR/config.yml" ] && [ -S /var/run/docker.sock ]; then
                    rm -f "$GMADMIN_LOCAL_NODE_DIR/.restart"
                    /usr/bin/wings --config "$GMADMIN_LOCAL_NODE_DIR/config.yml" >/dev/null 2>&1 &
                    WINGS_PID=$!
                    # gmAdmin asks for a restart (a new port in its config) with a .restart file
                    while kill -0 "$WINGS_PID" 2>/dev/null; do
                        if [ -f "$GMADMIN_LOCAL_NODE_DIR/.restart" ]; then kill "$WINGS_PID" 2>/dev/null; wait "$WINGS_PID" 2>/dev/null; break; fi
                        sleep 2
                    done
                fi
                sleep 3
            done
        ) &
    fi
    # gmAdmin's agent on this machine (apps, NAS, playit): its token is root's; gmAdmin gets its own copy
    if [ -f /etc/gmadmin/agent.token ]; then
        install -m 600 -o "$PUID" -g "$PGID" /etc/gmadmin/agent.token /data/.agent-token
    fi
    export GMADMIN_AGENT_TOKEN_FILE=/data/.agent-token
    # "Install the agent" in the panel (for installs made without install.sh): done by this root helper, through Docker
    if [ -S /var/run/docker.sock ] && [ -f /opt/gmadmin/scripts/agent-installer.js ]; then
        PUID="$PUID" PGID="$PGID" node /opt/gmadmin/scripts/agent-installer.js >>/data/.agent-installer.log 2>&1 &
    fi
    export HOME=/home/node
    exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi

# Already running as a normal user (eg. `user:` set in compose)
for dir in /data; do
    if [ ! -w "$dir" ]; then
        echo "[gmadmin-entrypoint] $dir is not writable by uid $(id -u). Run the container as root (the default) so it can fix this, or chown the folder to $(id -u)." >&2
        exit 1
    fi
done
exec "$@"
