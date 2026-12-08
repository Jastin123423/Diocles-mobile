-- Cloudflare D1 migration: System-wide SMS Balance & Usage Ledger
-- Run once against your D1 database (does NOT modify the projects table).

CREATE TABLE IF NOT EXISTS sms_quota (
  id                 TEXT PRIMARY KEY,
  total_added        INTEGER NOT NULL DEFAULT 0,
  total_used         INTEGER NOT NULL DEFAULT 0,
  failed_not_counted INTEGER NOT NULL DEFAULT 0,
  updated_at         TEXT NOT NULL
);

INSERT OR IGNORE INTO sms_quota (id, total_added, total_used, failed_not_counted, updated_at)
VALUES ('global', 0, 0, 0, datetime('now'));

CREATE TABLE IF NOT EXISTS sms_quota_logs (
  id                TEXT PRIMARY KEY,
  entry_type        TEXT NOT NULL,
  source            TEXT NOT NULL,
  units             INTEGER NOT NULL DEFAULT 0,
  recipients_sent   INTEGER NOT NULL DEFAULT 0,
  recipients_failed INTEGER NOT NULL DEFAULT 0,
  parts_per_message INTEGER NOT NULL DEFAULT 0,
  label             TEXT,
  note              TEXT,
  user_id           TEXT,
  user_name         TEXT,
  created_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sms_quota_logs_created_at
  ON sms_quota_logs (created_at DESC);
