-- BEST WEATHER — Tabellen des Push-Relays (Cloudflare D1)
-- Keine Konten und keine Namen. Vom Geheimnis des Geräts wird nur der SHA-256-Wert gespeichert.
-- Der Worker nimmt Koordinaten nur auf 0,01° (rund 1 km) gerundet an.

CREATE TABLE IF NOT EXISTS devices (
  device_hash         TEXT PRIMARY KEY,
  platform            TEXT NOT NULL CHECK (platform IN ('apns', 'webpush')),
  push_target         TEXT NOT NULL,
  apns_env            TEXT CHECK (apns_env IN ('production', 'sandbox')),
  lat_rounded         REAL NOT NULL,
  lon_rounded         REAL NOT NULL,
  elevation_m         REAL,
  is_mountain         INTEGER NOT NULL DEFAULT 0,
  iso_country         TEXT,
  tz                  TEXT NOT NULL DEFAULT 'Europe/Berlin',
  rules_json          TEXT NOT NULL,
  pollen_profile_json TEXT,
  state_json          TEXT NOT NULL DEFAULT '{}',
  consecutive_410     INTEGER NOT NULL DEFAULT 0,
  last_checked_at     INTEGER NOT NULL DEFAULT 0,
  updated_at          INTEGER NOT NULL,
  created_at          INTEGER NOT NULL
);

-- Migration für bestehende D1-Datenbanken (manuell einmalig ausführen, falls Tabelle existiert):
-- ALTER TABLE devices ADD COLUMN elevation_m REAL;
-- ALTER TABLE devices ADD COLUMN is_mountain INTEGER NOT NULL DEFAULT 0;
-- ALTER TABLE devices ADD COLUMN iso_country TEXT;
-- ALTER TABLE devices ADD COLUMN pollen_profile_json TEXT;

CREATE INDEX IF NOT EXISTS idx_devices_location ON devices (lat_rounded, lon_rounded);
CREATE INDEX IF NOT EXISTS idx_devices_checked  ON devices (last_checked_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key   TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);
