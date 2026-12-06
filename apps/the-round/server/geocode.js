// Postcode → lat/lng via postcodes.io (free UK open data, no API key).
// Only the postcode is ever sent, never the street address, and nothing
// about the lookup is logged beyond counts.

const POSTCODES_IO = "https://api.postcodes.io/postcodes";
const TERMINATED = "https://api.postcodes.io/terminated_postcodes";
const BULK_LIMIT = 100; // postcodes.io bulk endpoint maximum
const TIMEOUT_MS = 8000;

function normalizePostcode(postcode) {
  return String(postcode || "").toUpperCase().replace(/\s+/g, "");
}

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

/**
 * Fills in lat/lng for every dog that has a postcode but no location yet.
 * Pins placed by hand (location_source = 'manual') are never touched.
 */
async function geocodeMissing(db) {
  const rows = db
    .prepare(
      `SELECT id, postcode FROM dogs
       WHERE lat IS NULL AND postcode IS NOT NULL AND trim(postcode) <> ''
         AND coalesce(location_source, '') <> 'manual'`
    )
    .all();
  if (rows.length === 0) return { attempted: 0, located: 0 };

  const found = await lookupPostcodes(rows.map((r) => r.postcode));
  const update = db.prepare(
    "UPDATE dogs SET lat = ?, lng = ?, location_source = 'postcode' WHERE id = ? AND lat IS NULL"
  );
  let located = 0;
  db.transaction(() => {
    for (const row of rows) {
      const hit = found.get(normalizePostcode(row.postcode));
      if (hit) {
        update.run(hit.lat, hit.lng, row.id);
        located += 1;
      }
    }
  })();
  return { attempted: rows.length, located };
}

module.exports = { lookupPostcode, lookupPostcodes, geocodeMissing, normalizePostcode };
