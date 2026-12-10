CREATE TABLE IF NOT EXISTS person (
  id TEXT PRIMARY KEY CHECK (length(id) = 8 AND id NOT GLOB '*[^0-9]*'),
  name TEXT NOT NULL, mobile TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','audience')),
  enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session (user_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS config (
  id INTEGER PRIMARY KEY CHECK (id = 1), channel TEXT, uploads TEXT, override_video_id TEXT,
  broadcasting INTEGER NOT NULL DEFAULT 1, live_video_id TEXT, live_title TEXT,
  checked_at INTEGER NOT NULL DEFAULT 0, last_error TEXT);
INSERT OR IGNORE INTO config (id) VALUES (1);
CREATE TABLE IF NOT EXISTS login_attempt (ip TEXT PRIMARY KEY, failures INTEGER NOT NULL, window_start INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS credential (user_id TEXT PRIMARY KEY, pw_hash TEXT NOT NULL); -- no row means the password is still the default, the ITS ID
