-- BEST WEATHER — Zero-Knowledge Push-Relay D1 SQLite Schema
-- Stores NO personal identifiers, NO accounts, NO raw secrets (SHA-256 hash only).
-- Coordinates are enforced to 0.01° (~1.1 km) rounding in worker validation.

CREATE TABLE IF NOT EXISTS devices (
  device_hash       TEXT PRIMARY KEY,
  platform          TEXT NOT NULL CHECK (platform IN ('apns', 'webpush')),
  push_target       TEXT NOT NULL,
  apns_env          TEXT CHECK (apns_env IN ('production', 'sandbox')),
  lat_rounded       REAL NOT NULL,
  lon_rounded       REAL NOT NULL,
  tz                TEXT NOT NULL DEFAULT 'Europe/Berlin',
  rules_json        TEXT NOT NULL,
  state_json        TEXT NOT NULL DEFAULT '{}',
  consecutive_410   INTEGER NOT NULL DEFAULT 0,
  last_checked_at   INTEGER NOT NULL DEFAULT 0,
  updated_at        INTEGER NOT NULL,
  created_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_devices_location ON devices (lat_rounded, lon_rounded);
CREATE INDEX IF NOT EXISTS idx_devices_checked  ON devices (last_checked_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key   TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);
