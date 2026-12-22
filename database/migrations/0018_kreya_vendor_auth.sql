-- KREYA'27 Vendor Authentication & Sessions (0018_kreya_vendor_auth.sql)
-- Idempotent CREATE TABLE IF NOT EXISTS & CREATE INDEX IF NOT EXISTS only.

CREATE TABLE IF NOT EXISTS kreya_vendor_accounts (
  id TEXT PRIMARY KEY,
  stall_id TEXT NOT NULL REFERENCES kreya_stalls(id),
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_vendor_accounts_stall ON kreya_vendor_accounts(stall_id, status);

CREATE TABLE IF NOT EXISTS kreya_vendor_sessions (
  token TEXT PRIMARY KEY,
  vendor_account_id TEXT NOT NULL REFERENCES kreya_vendor_accounts(id),
  stall_id TEXT NOT NULL REFERENCES kreya_stalls(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_vendor_sessions_exp ON kreya_vendor_sessions(expires_at);
