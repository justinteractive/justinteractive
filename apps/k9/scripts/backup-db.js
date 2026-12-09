#!/usr/bin/env node
// Copies the live SQLite database to data/backups/ (safe while the app is
// running: uses SQLite's online backup). Keeps the newest KEEP copies.
//
//   node scripts/backup-db.js [label]
//
// Reads DATA_DIR from the environment, ENV_FILE or .env, like the server.

const fs = require("fs");
const path = require("path");

const APP_DIR = path.resolve(__dirname, "..");
require("dotenv").config({ path: process.env.ENV_FILE || path.join(APP_DIR, ".env") });
const Database = require("better-sqlite3");

const KEEP = 20;
const DATA_DIR = path.resolve(APP_DIR, process.env.DATA_DIR || "./data");
const DB_PATH = path.join(DATA_DIR, "k9.sqlite");
const BACKUP_DIR = path.join(DATA_DIR, "backups");

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    console.log(`[backup] No database at ${DB_PATH} (set DATA_DIR?), nothing to back up.`);
    return;
  }
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const label = (process.argv[2] || "manual").replace(/[^a-z0-9-]/gi, "");
  const target = path.join(BACKUP_DIR, `k9-${stamp}-${label}.sqlite`);

  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  await db.backup(target);
  db.close();
  console.log(`[backup] Saved ${path.relative(APP_DIR, target)}`);

  const old = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => /^k9-.*\.sqlite$/.test(f))
    .sort()
    .reverse()
    .slice(KEEP);
  old.forEach((f) => fs.unlinkSync(path.join(BACKUP_DIR, f)));
  if (old.length) console.log(`[backup] Removed ${old.length} old backup(s).`);
}

main().catch((err) => {
  console.error("[backup] Failed:", err.message);
  process.exit(1);
});
