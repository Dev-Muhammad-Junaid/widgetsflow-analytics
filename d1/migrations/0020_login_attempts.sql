-- Failed sign-in and agent-token attempts, for brute-force limits.
-- Mirrors the login_attempts migration in src/lib/migrations.js.
--
-- One row per hashed key: SHA-256 of "email:<address>", "ip:<address>" or
-- "agent-ip:<address>". Raw emails and IP addresses are never stored.
-- Times are milliseconds since the epoch. Rows whose window and lock have
-- both passed are pruned when the next failure is recorded.

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL,
  locked_until INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_updated ON login_attempts(updated_at);
