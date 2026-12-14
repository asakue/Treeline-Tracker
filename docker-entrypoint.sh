#!/bin/sh
# ==============================================================================
# Container entrypoint: make the mounted volume usable, then drop privileges.
#
# Railway (and any Docker volume) mounts the volume root owned by root:root, which replaces the
# directory the image created at build time. A non-root application user therefore cannot write to
# /app/.data — the account store fails and /api/health reports "data-directory: not writable".
# This script runs as root only long enough to fix ownership, then hands over to `nextjs`.
# ==============================================================================
set -e

DATA_DIR="${TREELINE_DATA_DIR:-/app/.data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R nextjs:nodejs "$DATA_DIR" 2>/dev/null || true
  echo "[entrypoint] ${DATA_DIR} готов, запуск от пользователя nextjs"
  exec su -s /bin/sh nextjs -c 'exec node server.js'
fi

echo "[entrypoint] запуск от пользователя $(id -un)"
exec node server.js
