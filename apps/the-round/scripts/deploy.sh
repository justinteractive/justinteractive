#!/usr/bin/env bash
# Runs ON THE VDS after new code has arrived (Plesk's Git "post deployment
# actions" run it on every push; you can also run it by hand):
#
#   bash apps/the-round/scripts/deploy.sh
#
#   1. installs dependencies (only when package-lock.json changed)
#   2. backs up the database (migrations run when the app restarts)
#   3. restarts the app:
#        - Plesk Node.js (Phusion Passenger): touches tmp/restart.txt
#        - PM2, if a PM2 process called $PM2_NAME exists
#   4. checks it answers, if HEALTH_URL is set (expects 401/200)
#
# Settings come from the environment Plesk gives the app, or .env.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PM2_NAME="${PM2_NAME:-the-round}"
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
for cmd in node npm; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "[deploy] '$cmd' not found on PATH" >&2; exit 1; }
done
echo "[deploy] $APP_DIR (node $(node -v))"

# Only reinstall when package-lock.json changed (saves rebuilding
# better-sqlite3 on every deploy).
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

if command -v pm2 >/dev/null 2>&1 && pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  echo "[deploy] Restarting PM2 process ${PM2_NAME}…"
  pm2 restart "$PM2_NAME" --update-env
else
  echo "[deploy] Restarting (Plesk Node.js / Passenger)…"
  mkdir -p tmp
  touch tmp/restart.txt
fi

if [ -n "${HEALTH_URL:-}" ]; then
  for _ in $(seq 1 30); do
    code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$HEALTH_URL" || true)"
    if [ "$code" = "401" ] || [ "$code" = "200" ]; then
      echo "[deploy] Up: $HEALTH_URL (HTTP ${code})."
      exit 0
    fi
    sleep 2
  done
  echo "[deploy] $HEALTH_URL didn't answer (last HTTP ${code:-none})." >&2
  exit 1
fi
echo "[deploy] Done."
