const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const DATA_DIR = path.resolve(
  __dirname,
  "..",
  process.env.DATA_DIR || "./data"
);

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, "theround.sqlite");

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function runMigrations() {
  const migrationsDir = path.join(__dirname, "migrations");
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    db.exec(sql);
  }

  ensureHasKey();
  ensureSex();
  ensureLocation();
  ensureRunKind();
}

// Run type: 'collection' (base → dogs → daycare) or 'dropoff' (daycare →
// dogs → base). Existing runs are backfilled once from their title: "PM"
// runs are drop-offs, everything else a collection.
function ensureRunKind() {
  const columns = db.pragma("table_info(runs)").map((c) => c.name);
  if (columns.includes("kind")) return;
  db.exec(
    "ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'collection' CHECK (kind IN ('collection', 'dropoff'))"
  );
  const update = db.prepare("UPDATE runs SET kind = 'dropoff' WHERE id = ?");
  db.transaction(() => {
    db.prepare("SELECT id, title FROM runs").all()
      .filter((r) => /\bpm\b/i.test(r.title))
      .forEach((r) => update.run(r.id));
  })();
}

// Map location per dog. location_source says where it came from:
// 'google' (address lookup), 'postcode' (postcode centre) or 'manual'
// (pin placed/dragged on the map, never overwritten by lookups).
function ensureLocation() {
  const columns = db.pragma("table_info(dogs)").map((c) => c.name);
  if (!columns.includes("lat")) db.exec("ALTER TABLE dogs ADD COLUMN lat REAL");
  if (!columns.includes("lng")) db.exec("ALTER TABLE dogs ADD COLUMN lng REAL");
  if (!columns.includes("location_source")) {
    db.exec("ALTER TABLE dogs ADD COLUMN location_source TEXT");
  }
  // Google place ID (may be stored indefinitely) and when the location was
  // last looked up (Google coordinates are refreshed after 30 days).
  if (!columns.includes("place_id")) db.exec("ALTER TABLE dogs ADD COLUMN place_id TEXT");
  if (!columns.includes("geocoded_at")) db.exec("ALTER TABLE dogs ADD COLUMN geocoded_at TEXT");
}

// Male/female per dog ("M" | "F", default "M"). When the column is first
// added, existing dogs are backfilled once from the best guesses recorded in
// the seed file (matched by id); after that the app owns the value.
function ensureSex() {
  const columns = db.pragma("table_info(dogs)").map((c) => c.name);
  if (columns.includes("sex")) return;

  db.exec(
    "ALTER TABLE dogs ADD COLUMN sex TEXT NOT NULL DEFAULT 'M' CHECK (sex IN ('M', 'F'))"
  );
  const seedPath = path.join(__dirname, "seed", "dogs.seed.json");
  const seedDogs = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  const update = db.prepare("UPDATE dogs SET sex = 'F' WHERE id = ?");
  db.transaction(() => {
    seedDogs.filter((d) => d.sex === "F").forEach((d) => update.run(d.id));
  })();
}

// "We have a key for this dog's house" used to be marked by a trailing "*"
// on the dog's name. It's now a proper `has_key` flag. SQLite can't
// `ADD COLUMN IF NOT EXISTS`, and the .sql migrations re-run on every boot,
// so this step lives in JS. Both parts are idempotent: the UPDATE only
// touches names that still end in "*".
function ensureHasKey() {
  const columns = db.pragma("table_info(dogs)").map((c) => c.name);
  if (!columns.includes("has_key")) {
    db.exec("ALTER TABLE dogs ADD COLUMN has_key INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    UPDATE dogs
    SET has_key = 1, name = trim(rtrim(trim(name), '*'))
    WHERE trim(name) LIKE '%*'
  `);
}

// Shared with the seed and the API so a "*" typed on a name is converted too.
function splitKeyMarker(name) {
  const trimmed = String(name || "").trim();
  if (!trimmed.endsWith("*")) return { name: trimmed, hasKey: false };
  return { name: trimmed.replace(/\*+$/, "").trim(), hasKey: true };
}

runMigrations();

module.exports = db;
module.exports.DATA_DIR = DATA_DIR;
module.exports.splitKeyMarker = splitKeyMarker;
