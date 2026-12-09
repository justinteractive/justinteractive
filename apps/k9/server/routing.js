// Driving routes for a round via the Google Routes API (server key only).
//
// Collection runs go base → dogs → daycare; drop-off runs go daycare →
// dogs → base. Stops are visited in the order given (step 4 adds an
// "optimise" mode). Traffic-aware, departing at the run's default time for
// future dates, or now. Coordinates only are sent to Google, never names.

const db = require("./db");
const { readSetting } = require("./routes/settings");

const ROUTES_BASE = process.env.GOOGLE_MAPS_ROUTES_BASE || "https://routes.googleapis.com";
const TIMEOUT_MS = 15000;
const MAX_INTERMEDIATES = 25; // Routes API limit
const SAME_STOP_METRES = 10;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map();

class RouteError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function metresBetween(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

function hasLocation(p) {
  return p && typeof p.lat === "number" && typeof p.lng === "number";
}

/** "HH:MM" on an ISO date in UK time → Date (handles GMT/BST). */
function ukTime(isoDate, hhmm) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(guess)).map((p) => [p.type, p.value])
  );
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess - (shown - guess));
}

function waypoint(p) {
  return { location: { latLng: { latitude: p.lat, longitude: p.lng } } };
}

async function callRoutes(body, fieldMask) {
  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  if (!key) throw new RouteError("Routing needs GOOGLE_MAPS_SERVER_KEY in .env", 503);
  const res = await fetch(`${ROUTES_BASE}/directions/v2:computeRoutes`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": fieldMask,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data.error && data.error.message) || `Routes API responded ${res.status}`;
    throw new RouteError(`Google Routes: ${msg}`);
  }
  if (!data.routes || !data.routes.length) throw new RouteError("Google couldn't find a driving route", 422);
  return data.routes[0];
}

const seconds = (d) => (d ? Number(String(d).replace("s", "")) : 0);

/**
 * plan({ kind, date, dogIds, optimize }) → route summary for the client.
 * Dogs without a location are left out and listed in `skipped`.
 */
async function plan({ kind, date, dogIds, optimize = false }) {
  const base = readSetting("base");
  const daycare = readSetting("daycare");
  const departures = readSetting("departures");
  const [startPlace, endPlace, startLabel, endLabel] =
    kind === "dropoff" ? [daycare, base, "Daycare", "Base"] : [base, daycare, "Base", "Daycare"];

  const rows = dogIds.length
    ? db.prepare(`SELECT id, lat, lng FROM dogs WHERE id IN (${dogIds.map(() => "?").join(",")})`).all(...dogIds)
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const unknown = dogIds.filter((id) => !byId.has(id));
  if (unknown.length) throw new RouteError(`Unknown dog id(s): ${unknown.join(", ")}`, 400);

  const skipped = dogIds.filter((id) => !hasLocation(byId.get(id)));
  // Stops in order; dogs at the same address become one stop.
  const stops = [];
  dogIds.filter((id) => hasLocation(byId.get(id))).forEach((id) => {
    const dog = byId.get(id);
    const prev = stops[stops.length - 1];
    if (prev && metresBetween(prev, dog) <= SAME_STOP_METRES) prev.dogIds.push(id);
    else stops.push({ lat: dog.lat, lng: dog.lng, dogIds: [id] });
  });

  // Ends: base/daycare when set, otherwise the first/last dog.
  const points = stops.slice();
  const origin = hasLocation(startPlace) ? startPlace : points.shift();
  const destination = hasLocation(endPlace) ? endPlace : points.pop();
  if (!origin || !destination) {
    throw new RouteError("Add base/daycare in Settings, or at least two dogs with a location", 400);
  }
  if (points.length > MAX_INTERMEDIATES) {
    throw new RouteError(`Google can route at most ${MAX_INTERMEDIATES} stops at once`, 400);
  }

  // Departure: the run's default time on its date, or now if that's passed.
  const defaultTime = kind === "dropoff" ? departures.dropoff || "15:30" : departures.collection || "06:30";
  const planned = ukTime(date, defaultTime);
  const leavingNow = planned.getTime() < Date.now() + 60 * 1000;

  const body = {
    origin: waypoint(origin),
    destination: waypoint(destination),
    intermediates: points.map(waypoint),
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_AWARE",
    polylineEncoding: "GEO_JSON_LINESTRING",
    regionCode: "GB",
    units: "IMPERIAL",
    optimizeWaypointOrder: !!optimize && points.length > 1,
  };
  if (!leavingNow) body.departureTime = planned.toISOString();

  const cacheKey = JSON.stringify(body);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;

  const route = await callRoutes(
    body,
    [
      "routes.distanceMeters", "routes.duration", "routes.staticDuration",
      "routes.polyline", "routes.legs.distanceMeters", "routes.legs.duration",
      "routes.optimizedIntermediateWaypointIndex",
    ].join(",")
  );

  // Which dogs end up in which order (optimised or as given).
  const order = optimize && route.optimizedIntermediateWaypointIndex && route.optimizedIntermediateWaypointIndex.length
    ? route.optimizedIntermediateWaypointIndex.map((i) => points[i])
    : points;
  const firstDogIsOrigin = !hasLocation(startPlace) ? [stops[0]] : [];
  const lastDogIsDestination = !hasLocation(endPlace) && stops.length > 1 ? [stops[stops.length - 1]] : [];
  const orderedDogIds = [...firstDogIsOrigin, ...order, ...lastDogIsDestination].flatMap((s) => s.dogIds);

  const result = {
    distanceMeters: route.distanceMeters || 0,
    durationSeconds: seconds(route.duration),
    staticDurationSeconds: seconds(route.staticDuration),
    path: (route.polyline && route.polyline.geoJsonLinestring && route.polyline.geoJsonLinestring.coordinates) || [],
    legs: (route.legs || []).map((l) => ({ distanceMeters: l.distanceMeters || 0, durationSeconds: seconds(l.duration) })),
    start: hasLocation(startPlace) ? startLabel : "First dog",
    end: hasLocation(endPlace) ? endLabel : "Last dog",
    departure: leavingNow ? null : planned.toISOString(),
    orderedDogIds: [...orderedDogIds, ...skipped],
    skipped,
  };

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, { at: Date.now(), result });
  return result;
}

module.exports = { plan, RouteError, ukTime };
