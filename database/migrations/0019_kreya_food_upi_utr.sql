-- KREYA'27 & Food Canteen Direct UPI + UTR Verification (0019_kreya_food_upi_utr.sql)
-- Preserves Printing & College Mess payment tables unchanged.

CREATE TABLE IF NOT EXISTS kreya_upi_payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES kreya_orders(id),
  student_id TEXT NOT NULL,
  amount_inr INTEGER NOT NULL CHECK (amount_inr >= 0),
  utr TEXT NOT NULL UNIQUE,
  screenshot_url TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
  verified_by TEXT,
  verified_at INTEGER,
  rejection_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_upi_status ON kreya_upi_payments(status, created_at);

CREATE TABLE IF NOT EXISTS food_upi_payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL,
  amount_inr INTEGER NOT NULL CHECK (amount_inr >= 0),
  utr TEXT NOT NULL UNIQUE,
  screenshot_url TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
  verified_by TEXT,
  verified_at INTEGER,
  rejection_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_food_upi_status ON food_upi_payments(status, created_at);
