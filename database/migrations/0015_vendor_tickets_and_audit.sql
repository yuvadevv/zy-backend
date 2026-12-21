-- Migration 0015: Vendor Type, Unified Collection Tickets & Audit Logs
-- Non-destructive, backward-compatible migration

-- 1. Add vendor_type to vendors table if not already present
-- Note: SQLite/D1 ALTER TABLE ADD COLUMN is safe; if column exists in some envs, run idempotently via app or ignore duplicate error.
ALTER TABLE vendors ADD COLUMN vendor_type TEXT DEFAULT 'printing';

-- 2. Unified Collection Tickets (Printing, Food Canteen, College Mess)
CREATE TABLE IF NOT EXISTS collection_tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  order_public_id TEXT,
  business_type TEXT NOT NULL CHECK (business_type IN ('printing', 'food', 'mess')),
  vendor_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  manual_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'revoked', 'expired')),
  redeemed_at INTEGER,
  redeemed_by_vendor_id TEXT,
  redeemed_by_staff_id TEXT,
  verification_method TEXT CHECK (verification_method IN ('qr', 'manual')),
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_collection_tickets_order ON collection_tickets(order_id, business_type);
CREATE INDEX IF NOT EXISTS idx_collection_tickets_vendor_code ON collection_tickets(vendor_id, manual_code, status);
CREATE INDEX IF NOT EXISTS idx_collection_tickets_student ON collection_tickets(student_id, business_type);

-- 3. Collection Verification Audit Logs (tracks every success and failure)
CREATE TABLE IF NOT EXISTS collection_audit_logs (
  id TEXT PRIMARY KEY,
  ticket_id TEXT,
  order_id TEXT,
  business_type TEXT NOT NULL,
  vendor_id TEXT NOT NULL,
  staff_id TEXT,
  result TEXT NOT NULL,
  reason TEXT,
  verification_method TEXT,
  metadata TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_collection_audit_order ON collection_audit_logs(order_id);
CREATE INDEX IF NOT EXISTS idx_collection_audit_vendor ON collection_audit_logs(vendor_id, created_at DESC);
