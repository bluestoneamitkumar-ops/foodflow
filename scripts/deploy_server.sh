#!/usr/bin/env bash
# FoodFlow — safe in-place deploy on the live Linux server (run ON the server).
#
#   bash deploy_server.sh /path/to/live/app /path/to/foodflow-release.tar.gz
#
# 1. Takes a verified, timestamped backup of the live SQLite DB under a NEW name (never overwrites).
# 2. Backs up the current code folder (without node_modules) under a new name.
# 3. Unpacks the release over the code, keeping backend/cafe.db, uploads, WhatsApp sessions, .env.
# 4. Ensures AUTH_SECRET + NODE_ENV=production exist in .env (generates a secret once).
# 5. Restarts the app (pm2 or systemd) and checks /api/health. On failure, restores the code backup.
set -euo pipefail

APP_DIR="${1:?usage: deploy_server.sh <live app dir> <release tar.gz>}"
RELEASE="${2:?usage: deploy_server.sh <live app dir> <release tar.gz>}"
STAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_DIR="${APP_DIR%/}_backups/pre_foodflow_${STAMP}"
DB="$APP_DIR/backend/${CAFE_DB_NAME:-cafe.db}"
PORT="${PORT:-5000}"

mkdir -p "$BACKUP_DIR"
echo "== 1. Backing up live database to $BACKUP_DIR"
node -e "
const D=require('$APP_DIR/node_modules/better-sqlite3');
const src=new D('$DB',{readonly:true});
src.backup('$BACKUP_DIR/cafe_live_${STAMP}.db').then(()=>{
  const b=new D('$BACKUP_DIR/cafe_live_${STAMP}.db',{readonly:true});
  const r=b.pragma('integrity_check')[0].integrity_check; b.close(); src.close();
  if(r!=='ok'){console.error('integrity_check failed:',r);process.exit(1)}
  console.log('DB backup verified: ok');
}).catch(e=>{console.error(e);process.exit(1)});"

echo "== 2. Backing up current code"
tar --exclude=node_modules --exclude='backend/backups' -czf "$BACKUP_DIR/code_${STAMP}.tar.gz" -C "$APP_DIR" .

echo "== 3. Unpacking release (data files are not in the release)"
tar -xzf "$RELEASE" -C "$APP_DIR"
(cd "$APP_DIR" && npm install --omit=dev --no-audit --no-fund)

echo "== 4. Production settings"
touch "$APP_DIR/.env"
grep -q '^AUTH_SECRET=' "$APP_DIR/.env" || echo "AUTH_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" >> "$APP_DIR/.env"
grep -q '^NODE_ENV=' "$APP_DIR/.env" || echo "NODE_ENV=production" >> "$APP_DIR/.env"
chmod 600 "$APP_DIR/.env"

echo "== 5. Restart"
if command -v pm2 >/dev/null && pm2 describe "${PM2_NAME:-townside}" >/dev/null 2>&1; then
  pm2 restart "${PM2_NAME:-townside}" --update-env
elif systemctl list-units --type=service | grep -q "${SERVICE_NAME:-townside}"; then
  sudo systemctl restart "${SERVICE_NAME:-townside}"
else
  echo "!! Could not find pm2 process or systemd service; restart the app manually."
fi

sleep 6
if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null; then
  echo "== Deploy OK. Backups: $BACKUP_DIR"
  echo "Next: node scripts/create_super_admin.js --email <you> --name \"<name>\""
else
  echo "!! Health check failed: restoring previous code"
  tar -xzf "$BACKUP_DIR/code_${STAMP}.tar.gz" -C "$APP_DIR"
  (command -v pm2 >/dev/null && pm2 restart "${PM2_NAME:-townside}") || sudo systemctl restart "${SERVICE_NAME:-townside}" || true
  exit 1
fi
