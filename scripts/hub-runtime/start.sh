#!/bin/sh
# Startup command of servers made by the gmAdmin Hub. Wings runs it inside the game's
# container, with this folder mounted read-only at /gmadmin. It starts gmAdmin, which
# runs the game. If gmAdmin can't run in this image, the game is started directly.
cd /home/container || exit 1

if [ -n "$GMADMIN_PANEL_PORT" ] && /gmadmin/node --version >/dev/null 2>&1; then
    export TXHOST_DATA_PATH=/home/container/.gmadmin
    export TXHOST_TXA_PORT="$GMADMIN_PANEL_PORT"
    export TXHOST_FXS_PORT="$SERVER_PORT"
    export TXHOST_INTERFACE=0.0.0.0
    export GMADMIN_INSTALL_PATH=/gmadmin/app
    export HOME=/home/container
    exec /gmadmin/node --enable-source-maps --disable-warning=ExperimentalWarning /gmadmin/bootstrap.cjs
fi

echo "[gmAdmin] The gmAdmin panel can't run in this image, starting the game directly."
STARTUP_CMD=$(printf '%s' "$GMADMIN_GAME_STARTUP" | sed -e 's/{{/${/g' -e 's/}}/}/g')
eval "exec $STARTUP_CMD"
