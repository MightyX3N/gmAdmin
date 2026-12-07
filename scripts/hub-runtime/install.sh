#!/bin/sh
# Copies gmAdmin and Node into a folder on the node, for Wings to mount into game servers.
# Run by the "gmadmin-runtime" service in the node's docker-compose.yml.
# With --stay it keeps running quietly afterwards, so app managers don't see a stopped container as a crash.
set -e
TARGET="${1:-/runtime}"
mkdir -p "$TARGET"
rm -rf "$TARGET/app.new"
cp -a /opt/gmadmin "$TARGET/app.new"
rm -rf "$TARGET/app"
mv "$TARGET/app.new" "$TARGET/app"
cp "$(command -v node)" "$TARGET/node"
cp /opt/gmadmin/hub-runtime/start.sh /opt/gmadmin/hub-runtime/bootstrap.cjs "$TARGET/"
chmod -R a+rX "$TARGET"
chmod 755 "$TARGET/start.sh" "$TARGET/node"
echo "gmAdmin runtime installed in $TARGET ($(cat /opt/gmadmin/VERSION 2>/dev/null || echo dev))"

if [ "$2" = "--stay" ]; then
    trap 'exit 0' TERM INT
    while :; do sleep 86400 & wait $!; done
fi
