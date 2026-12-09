#!/usr/bin/env bash
# Runs ON THE VDS after Plesk's Git has deployed new code into httpdocs
# (its "post deployment actions" call it on every push; you can also run
# it by hand):
#
#   ENV_FILE=/var/www/vhosts/justinteractive.co.uk/k9-data/.env \
#     bash httpdocs/apps/k9/scripts/deploy.sh
#
#   1. installs dependencies (only when package-lock.json or Node changed)
#   2. backs up the database (migrations run when the app restarts)
#   3. restarts the PM2 process "k9", or starts it the first time
#   4. checks the app answers on its port (401 = up, behind Basic Auth)
#
# Settings (port, data folder, keys, login) live in $ENV_FILE, outside the
# deployed folder, so deploys never overwrite them.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PM2_NAME="${PM2_NAME:-k9}"
ENV_FILE="${ENV_FILE:-$APP_DIR/.env}"
export ENV_FILE
cd "$APP_DIR"

# Non-interactive shells may not have Node on PATH.
if ! command -v node >/dev/null 2>&1; then
  for dir in /opt/plesk/node/24/bin /opt/plesk/node/22/bin /opt/plesk/node/20/bin; do
    if [ -x "$dir/node" ]; then PATH="$dir:$PATH"; break; fi
  done
fi
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh"
fi
for cmd in node npm pm2; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "[deploy] '$cmd' not found on PATH" >&2; exit 1; }
done
if [ ! -f "$ENV_FILE" ]; then
  echo "[deploy] Settings file $ENV_FILE is missing (copy .env.example there and fill it in)." >&2
  exit 1
fi
echo "[deploy] $APP_DIR (node $(node -v), settings $ENV_FILE)"

# Only reinstall when package-lock.json or the Node version changed (saves
# rebuilding better-sqlite3 on every deploy).
LOCK_HASH="$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync("package-lock.json")).digest("hex") + process.version)')"
STAMP="node_modules/.deploy-lock-hash"
if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$LOCK_HASH" ]; then
  echo "[deploy] Dependencies unchanged."
else
  echo "[deploy] Installing dependencies…"
  npm ci --omit=dev --no-audit --no-fund
  printf '%s' "$LOCK_HASH" > "$STAMP"
fi

echo "[deploy] Backing up the database…"
node scripts/backup-db.js deploy

if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  echo "[deploy] Restarting ${PM2_NAME}…"
  pm2 restart "$PM2_NAME"
else
  echo "[deploy] Starting ${PM2_NAME} for the first time…"
  pm2 start server/index.js --name "$PM2_NAME" --cwd "$APP_DIR"
  pm2 save
fi

# Health check on the app's own port.
PORT="$(grep -E '^PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2 | tr -d '"'"'"' \r')"
PORT="${PORT:-4100}"
for _ in $(seq 1 20); do
  code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://127.0.0.1:${PORT}/" || true)"
  if [ "$code" = "401" ] || [ "$code" = "200" ]; then
    echo "[deploy] Up on port ${PORT} (HTTP ${code})."
    exit 0
  fi
  sleep 1
done
echo "[deploy] App didn't answer on port ${PORT}. Recent logs:" >&2
pm2 logs "$PM2_NAME" --lines 30 --nostream >&2 || true
exit 1
