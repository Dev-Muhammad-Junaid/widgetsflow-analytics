-- Reports: research and audit reports per product, and the fix list they feed.
-- agent_tokens.scopes: 'read' (default, every existing token) or 'read,write'.
--   Only a write token can POST reports or change a finding's status.
-- reports: one Markdown report (stored as text, rendered without raw HTML).
--   source is who wrote it: 'seo-agent' (imported from a Managed Agent run),
--   'grok-bot', 'manual', ... external_ref makes an import or a bot's re-post
--   idempotent (the Managed Agent session id for imports).
-- findings: the living fix list per product, one row per issue (finding_key,
--   e.g. 'legacy_url_404:https://example.com/x'). status open/fixed/ignored.
-- report_findings: which findings each report listed, for week-over-week
--   (new and fixed since the previous report from the same source).
-- Mirrors Migration 29 in src/lib/migrations.js.

ALTER TABLE agent_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT 'read';

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  report_date TEXT NOT NULL,
  body_md TEXT NOT NULL,
  cost_usd REAL,
  external_ref TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE (site_id, external_ref),
  FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL,
  finding_key TEXT NOT NULL,
  source TEXT NOT NULL,
  check_name TEXT,
  url TEXT,
  severity TEXT NOT NULL DEFAULT 'medium',
  detail TEXT,
  fix TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  status_note TEXT,
  status_by TEXT,
  status_at TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  last_report_id INTEGER,
  UNIQUE (site_id, finding_key),
  FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS report_findings (
  report_id INTEGER NOT NULL,
  finding_id INTEGER NOT NULL,
  severity TEXT,
  reported_status TEXT,
  PRIMARY KEY (report_id, finding_id),
  FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE,
  FOREIGN KEY (finding_id) REFERENCES findings(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reports_site_date ON reports(site_id, report_date);
CREATE INDEX IF NOT EXISTS idx_findings_site_status ON findings(site_id, status);
CREATE INDEX IF NOT EXISTS idx_report_findings_finding ON report_findings(finding_id);
