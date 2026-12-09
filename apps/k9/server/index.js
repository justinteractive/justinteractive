// Settings: .env next to the app, or the file named by ENV_FILE (on the
// server it lives outside the deployed folder so deploys never touch it).
require("dotenv").config({
  path: process.env.ENV_FILE || require("path").join(__dirname, "..", ".env"),
});

const path = require("path");
const crypto = require("crypto");
const express = require("express");

const db = require("./db");
const { seedIfEmpty } = require("./seed/seed");
const dogsRouter = require("./routes/dogs");
const runsRouter = require("./routes/runs");
const settingsRouter = require("./routes/settings");
const { locateDogs, googleEnabled } = require("./geocode");

const PORT = process.env.PORT || 4100;
const UPLOADS_DIR = path.resolve(
  __dirname,
  "..",
  process.env.UPLOADS_DIR || "./uploads"
);
const PUBLIC_DIR = path.join(__dirname, "..", "public");

// Seed on boot — guarded by a row-count check inside seedIfEmpty, so
// redeploying/restarting never duplicates or wipes real data.
const seedResult = seedIfEmpty(db);
if (seedResult.seeded) {
  console.log(`[k9] Seeded ${seedResult.count} dogs.`);
} else {
  console.log(`[k9] dogs table already has ${seedResult.count} row(s), skipping seed.`);
}

// Map locations (see geocode.js): fill in dogs never looked up, and refresh
// any looked up more than 30 days ago. Runs in the background at boot and
// then daily; a failure just means a retry next time. Pins placed by hand
// are never touched.
async function refreshLocations() {
  try {
    const { attempted, located, failed } = await locateDogs(db);
    if (attempted) {
      console.log(
        `[k9] Located ${located} of ${attempted} dog(s)` +
          `${googleEnabled() ? " (Google, postcode fallback)" : " by postcode"}` +
          `${failed ? `, ${failed} failed` : ""}.`
      );
    }
    await settingsRouter.locateSettingsPlaces();
  } catch (err) {
    console.warn("[k9] Location refresh skipped:", err.message);
  }
}
refreshLocations();
setInterval(refreshLocations, 24 * 60 * 60 * 1000).unref();

const app = express();
app.disable("x-powered-by");

// ---------------------------------------------------------------------------
// Basic Auth — enforced at the app level (in addition to Apache's own
// Basic Auth once deployed). This data includes home addresses and physical
// keysafe/door codes, so every route (static assets, API, uploads) must be
// behind auth with no exceptions.
// ---------------------------------------------------------------------------
const AUTH_USER = process.env.BASIC_AUTH_USER || "changeme";
const AUTH_PASS = process.env.BASIC_AUTH_PASS || "changeme";

if (process.env.NODE_ENV === "production" && (AUTH_USER === "changeme" || AUTH_PASS === "changeme")) {
  console.warn(
    "[k9] WARNING: running in production with default Basic Auth credentials. " +
      "Set BASIC_AUTH_USER / BASIC_AUTH_PASS in .env before exposing this publicly."
  );
}

function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // Still run a comparison of equal-length buffers to avoid leaking
    // length information via timing.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function basicAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const [scheme, encoded] = header.split(" ");

  if (scheme === "Basic" && encoded) {
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    const separatorIndex = decoded.indexOf(":");
    if (separatorIndex !== -1) {
      const user = decoded.slice(0, separatorIndex);
      const pass = decoded.slice(separatorIndex + 1);
      if (
        timingSafeStringEqual(user, AUTH_USER) &&
        timingSafeStringEqual(pass, AUTH_PASS)
      ) {
        return next();
      }
    }
  }

  res.set("WWW-Authenticate", 'Basic realm="K9"');
  return res.status(401).send("Authentication required.");
}

app.use(basicAuth);

// ---------------------------------------------------------------------------
// Logging — never log keysafe codes, addresses or notes. Method/path/status
// only; request bodies are never logged.
// ---------------------------------------------------------------------------
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    console.log(
      `[k9] ${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`
    );
  });
  next();
});

app.use(express.json());

// Static assets — served relative so the app works unchanged whether it's
// mounted at the root (local dev) or behind the web server's proxy at /k9/
// (production): index.html/app.js/styles.css use relative (no leading "/")
// references, and app.js's fetch() calls use relative "api/..." paths.
app.use(express.static(PUBLIC_DIR));
app.use("/uploads", express.static(UPLOADS_DIR));

app.use("/api/dogs", dogsRouter);
app.use("/api/runs", runsRouter);
app.use("/api/settings", settingsRouter);

// Google Maps JavaScript API settings for the page. The browser key is
// public by design (restricted by website in Google Cloud); it is handed out
// only after sign-in so it isn't sitting in the source. The server key never
// leaves the server.
app.get("/api/maps-config", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    browserKey: process.env.GOOGLE_MAPS_BROWSER_KEY || "",
    mapId: process.env.GOOGLE_MAPS_MAP_ID || "",
  });
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error("[k9] Unhandled error:", err.message);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`[k9] Listening on http://localhost:${PORT}`);
});
