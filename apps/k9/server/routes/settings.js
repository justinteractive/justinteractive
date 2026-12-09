const express = require("express");
const db = require("../db");
const {
  safeLocate, refreshByPlaceId, isStale, googleEnabled, googleAvailable, pauseGoogle,
} = require("../geocode");

const router = express.Router();

const PLACES = ["base", "daycare"];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const getStmt = db.prepare("SELECT value FROM settings WHERE key = ?");
const putStmt = db.prepare(
  "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
);

function read(key) {
  const row = getStmt.get(key);
  try {
    return row ? JSON.parse(row.value) : {};
  } catch {
    return {};
  }
}

function write(key, value) {
  putStmt.run(key, JSON.stringify(value));
}

function placeToApi(p) {
  return {
    address: p.address || "",
    postcode: p.postcode || "",
    lat: typeof p.lat === "number" ? p.lat : null,
    lng: typeof p.lng === "number" ? p.lng : null,
    locationSource: p.source || null,
  };
}

function settingsToApi() {
  const departures = read("departures");
  return {
    base: placeToApi(read("base")),
    daycare: placeToApi(read("daycare")),
    departures: {
      collection: departures.collection || "06:30",
      dropoff: departures.dropoff || "15:30",
    },
    googleGeocoding: googleEnabled(),
  };
}

function validLatLng(lat, lng) {
  return (
    typeof lat === "number" && typeof lng === "number" &&
    Number.isFinite(lat) && Number.isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  );
}

// GET /api/settings
router.get("/", (_req, res) => {
  res.json(settingsToApi());
});

// PATCH /api/settings
//   { base?: { address?, postcode?, lat?, lng? }, daycare?: {...},
//     departures?: { collection?: "HH:MM", dropoff?: "HH:MM" } }
// A changed address/postcode is looked up again; lat/lng = pin placed by hand.
router.patch("/", async (req, res, next) => {
  try {
    const body = req.body || {};

    if (body.departures) {
      const current = read("departures");
      for (const key of ["collection", "dropoff"]) {
        if (body.departures[key] === undefined) continue;
        if (!TIME_RE.test(body.departures[key])) {
          return res.status(400).json({ error: `${key} must be a time like 06:30` });
        }
        current[key] = body.departures[key];
      }
      write("departures", current);
    }

    for (const key of PLACES) {
      const patch = body[key];
      if (!patch) continue;
      const current = read(key);
      const next = { ...current };
      if (patch.address !== undefined) next.address = String(patch.address || "").trim();
      if (patch.postcode !== undefined) next.postcode = String(patch.postcode || "").trim();

      if (patch.lat !== undefined) {
        if (!validLatLng(patch.lat, patch.lng)) {
          return res.status(400).json({ error: "lat and lng must be valid numbers" });
        }
        Object.assign(next, { lat: patch.lat, lng: patch.lng, source: "manual", placeId: null });
      } else if (next.address !== current.address || next.postcode !== current.postcode) {
        const loc = next.address || next.postcode ? await safeLocate(next.address, next.postcode) : null;
        if (loc) {
          Object.assign(next, { lat: loc.lat, lng: loc.lng, source: loc.source, placeId: loc.placeId });
        } else if (loc === null) {
          Object.assign(next, { lat: null, lng: null, source: null, placeId: null });
        }
        next.geocodedAt = loc === undefined || (loc && loc.retry) ? null : new Date().toISOString();
      }
      write(key, next);
    }

    res.json(settingsToApi());
  } catch (err) {
    next(err);
  }
});

/**
 * Background refresh for base/daycare, alongside the dogs: Google
 * coordinates older than 30 days are re-fetched by place ID; places that
 * have an address but no location yet are retried.
 */
async function locateSettingsPlaces() {
  for (const key of PLACES) {
    const p = read(key);
    if (!p.address && !p.postcode) continue;
    if (p.source === "manual" || !isStale(p.geocodedAt)) continue;
    let loc = null;
    if (p.source === "google" && p.placeId && googleAvailable()) {
      try {
        const hit = await refreshByPlaceId(p.placeId);
        if (hit) loc = { ...hit, source: "google", placeId: p.placeId };
      } catch (err) {
        pauseGoogle(err);
      }
    }
    if (!loc) loc = await safeLocate(p.address, p.postcode);
    if (loc === undefined) continue; // services down, try again later
    write(key, {
      ...p,
      lat: loc ? loc.lat : p.lat ?? null,
      lng: loc ? loc.lng : p.lng ?? null,
      source: loc ? loc.source : p.source ?? null,
      placeId: loc ? loc.placeId : p.placeId ?? null,
      geocodedAt: loc && loc.retry ? null : new Date().toISOString(),
    });
  }
}

module.exports = router;
module.exports.locateSettingsPlaces = locateSettingsPlaces;
module.exports.settingsToApi = settingsToApi;
module.exports.readSetting = read;
