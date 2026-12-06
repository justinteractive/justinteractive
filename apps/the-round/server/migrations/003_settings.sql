-- The Round — app-wide settings (key → JSON value).
-- Re-run on every boot, so everything here must be idempotent.
--   base, daycare   { address, postcode, lat, lng, source, placeId, geocodedAt }
--   departures      { collection: "HH:MM", dropoff: "HH:MM" }

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('base', '{"address":"","postcode":""}'),
  ('daycare', '{"address":"","postcode":""}'),
  ('departures', '{"collection":"06:30","dropoff":"15:30"}');
