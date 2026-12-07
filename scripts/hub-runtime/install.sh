#!/bin/sh
# Copies gmAdmin and Node into a folder on the node, for Wings to mount into game servers.
# Run by the "gmadmin-runtime" service in the node's docker-compose.yml.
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
