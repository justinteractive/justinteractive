// Address → lat/lng.
//
// With GOOGLE_MAPS_SERVER_KEY set, the full address (+ postcode) is looked up
// with the Google Geocoding API. Without it, or when Google can't place the
// address precisely, the postcode is looked up on postcodes.io (free UK open
// data; only the postcode is sent). Nothing about a lookup is logged beyond
// counts and error messages: never addresses.
//
// Google's terms allow its coordinates to be cached for up to 30 days, while
// its place IDs can be kept indefinitely. So Google results store the place
// ID, and refreshStale() re-looks them up by place ID once they're 30 days
// old. Pins placed by hand ('manual') are our own data and never touched.

const POSTCODES_IO = "https://api.postcodes.io/postcodes";
const TERMINATED = "https://api.postcodes.io/terminated_postcodes";
// Overridable for local testing against a stub; never needed in production.
const GOOGLE_BASE = process.env.GOOGLE_MAPS_API_BASE || "https://maps.googleapis.com";
const BULK_LIMIT = 100; // postcodes.io bulk endpoint maximum
const TIMEOUT_MS = 8000;
const REFRESH_AFTER_DAYS = 30;

function googleKey() {
  return process.env.GOOGLE_MAPS_SERVER_KEY || "";
}

// After Google errors (bad key, quota, outage), skip it for a while instead
// of failing once per dog.
const GOOGLE_PAUSE_MS = 10 * 60 * 1000;
let googlePausedUntil = 0;
let googlePauseReason = null;

function googleAvailable() {
  return !!googleKey() && Date.now() >= googlePausedUntil;
}

function pauseGoogle(err) {
  googlePausedUntil = Date.now() + GOOGLE_PAUSE_MS;
  googlePauseReason = err;
  console.warn("[the-round] Google lookups paused for 10 minutes:", err.message);
}

function normalizePostcode(postcode) {
  return String(postcode || "").toUpperCase().replace(/\s+/g, "");
}

// ---------------------------------------------------------------------------
// postcodes.io
// ---------------------------------------------------------------------------

/**
 * Looks up many postcodes at once.
 * Resolves to a Map of normalised postcode → { lat, lng }. Postcodes that
 * postcodes.io doesn't recognise are simply absent from the map.
 */
async function lookupPostcodes(postcodes) {
  const unique = [...new Set(postcodes.map(normalizePostcode).filter(Boolean))];
  const found = new Map();

  for (let i = 0; i < unique.length; i += BULK_LIMIT) {
    const chunk = unique.slice(i, i + BULK_LIMIT);
    const res = await fetch(POSTCODES_IO, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postcodes: chunk }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`postcodes.io responded ${res.status}`);
    const body = await res.json();
    for (const item of body.result || []) {
      const r = item.result;
      if (r && typeof r.latitude === "number" && typeof r.longitude === "number") {
        found.set(normalizePostcode(item.query), { lat: r.latitude, lng: r.longitude });
      }
    }
  }

  // Retired postcodes (still on old records) aren't in the bulk lookup, but
  // postcodes.io keeps their last known position.
  for (const postcode of unique.filter((p) => !found.has(p))) {
    const res = await fetch(`${TERMINATED}/${encodeURIComponent(postcode)}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`postcodes.io responded ${res.status}`);
    const r = (await res.json()).result;
    if (r && typeof r.latitude === "number" && typeof r.longitude === "number") {
      found.set(postcode, { lat: r.latitude, lng: r.longitude });
    }
  }
  return found;
}

async function lookupPostcode(postcode) {
  if (!normalizePostcode(postcode)) return null;
  const found = await lookupPostcodes([postcode]);
  return found.get(normalizePostcode(postcode)) || null;
}

// ---------------------------------------------------------------------------
// Google Geocoding
// ---------------------------------------------------------------------------

async function googleGeocode(params) {
  const url = new URL("/maps/api/geocode/json", GOOGLE_BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("region", "uk");
  url.searchParams.set("key", googleKey());
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Google Geocoding responded ${res.status}`);
  const body = await res.json();
  if (body.status === "ZERO_RESULTS") return null;
  if (body.status !== "OK") {
    // e.g. REQUEST_DENIED (key/API not enabled), OVER_QUERY_LIMIT
    throw new Error(
      `Google Geocoding: ${body.status}${body.error_message ? ` (${body.error_message})` : ""}`
    );
  }
  const r = body.results[0];
  const postcodeComponent = (r.address_components || []).find((c) =>
    (c.types || []).includes("postal_code")
  );
  return {
    lat: r.geometry.location.lat,
    lng: r.geometry.location.lng,
    placeId: r.place_id,
    precise: r.geometry.location_type !== "APPROXIMATE",
    postcode: postcodeComponent ? postcodeComponent.long_name : "",
  };
}

/**
 * Google result for an address, or null if Google has nothing better than a
 * town-level guess. A result in a different postcode than the one we hold is
 * treated as a wrong match (common with "Car park, …" style addresses).
 */
async function googleLookupAddress(address, postcode) {
  const query = [address, postcode].map((s) => String(s || "").trim()).filter(Boolean).join(", ");
  if (!query) return null;
  const hit = await googleGeocode({ address: query, components: "country:GB" });
  if (!hit || !hit.precise) return null;
  const wanted = normalizePostcode(postcode);
  const got = normalizePostcode(hit.postcode);
  // Full-postcode mismatch → reject; a partial (outward-code only) result is fine.
  if (wanted && got.length >= 5 && got !== wanted) return null;
  return hit;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Best location for an address/postcode.
 * Resolves to { lat, lng, source: 'google'|'postcode', placeId } or null if
 * neither service could place it. Rejects only if every service errored.
 */
async function locate(address, postcode) {
  let googleError = null;
  if (googleKey() && !googleAvailable()) {
    googleError = googlePauseReason;
  } else if (googleKey()) {
    try {
      const hit = await googleLookupAddress(address, postcode);
      if (hit) return { lat: hit.lat, lng: hit.lng, source: "google", placeId: hit.placeId };
    } catch (err) {
      googleError = err;
      pauseGoogle(err);
    }
  }
  try {
    const hit = postcode ? await lookupPostcode(postcode) : null;
    // retry: Google couldn't be asked, so look again later for a better pin.
    if (hit) return { lat: hit.lat, lng: hit.lng, source: "postcode", placeId: null, retry: !!googleError };
  } catch (err) {
    throw googleError || err;
  }
  if (googleError) throw googleError;
  return null;
}

/** Same as locate(), but never rejects: undefined = lookup failed. */
async function safeLocate(address, postcode) {
  try {
    return await locate(address, postcode);
  } catch (err) {
    console.warn("[the-round] Location lookup failed:", err.message);
    return undefined;
  }
}

/** Re-fetch Google coordinates for a stored place ID (30-day refresh). */
async function refreshByPlaceId(placeId) {
  const hit = await googleGeocode({ place_id: placeId });
  return hit ? { lat: hit.lat, lng: hit.lng } : null;
}

function isStale(isoDate) {
  if (!isoDate) return true;
  return Date.now() - Date.parse(isoDate) > REFRESH_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Locates every dog that isn't hand-placed and either has never been looked
 * up, or was looked up more than 30 days ago (Google coordinates are then
 * refreshed by place ID; postcode/unfound ones are simply retried).
 */
async function locateDogs(db) {
  const rows = db
    .prepare(
      `SELECT id, address, postcode, location_source, place_id, geocoded_at
       FROM dogs WHERE coalesce(location_source, '') <> 'manual'`
    )
    .all()
    .filter((r) => isStale(r.geocoded_at));
  if (rows.length === 0) return { attempted: 0, located: 0 };

  const save = db.prepare(
    `UPDATE dogs SET lat = @lat, lng = @lng, location_source = @source,
       place_id = @placeId, geocoded_at = @now
     WHERE id = @id AND coalesce(location_source, '') <> 'manual'`
  );
  const touch = db.prepare("UPDATE dogs SET geocoded_at = ? WHERE id = ?");
  const now = () => new Date().toISOString();

  let located = 0;
  let failures = 0;
  for (const row of rows) {
    try {
      let loc = null;
      if (row.location_source === "google" && row.place_id && googleAvailable()) {
        try {
          const hit = await refreshByPlaceId(row.place_id);
          if (hit) loc = { ...hit, source: "google", placeId: row.place_id };
        } catch (err) {
          pauseGoogle(err);
        }
      }
      if (!loc) loc = await locate(row.address, row.postcode);
      if (loc) {
        save.run({
          lat: loc.lat, lng: loc.lng, source: loc.source, placeId: loc.placeId,
          now: loc.retry ? null : now(), id: row.id,
        });
        located += 1;
      } else {
        // Not found anywhere: keep any existing postcode pin, retry in 30 days.
        touch.run(now(), row.id);
      }
    } catch (err) {
      // Service down / key problem: leave the row as it is and retry next time.
      failures += 1;
      if (failures === 1) console.warn("[the-round] Location lookup failed:", err.message);
      if (failures >= 3) break; // don't hammer a failing service
    }
  }
  return { attempted: rows.length, located, failed: failures };
}

module.exports = {
  locate,
  safeLocate,
  locateDogs,
  lookupPostcode,
  lookupPostcodes,
  refreshByPlaceId,
  isStale,
  normalizePostcode,
  googleEnabled: () => !!googleKey(),
  googleAvailable,
  pauseGoogle,
};
