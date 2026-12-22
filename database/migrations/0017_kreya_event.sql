 -- KREYA'27 Multi-Stall Event Platform Migration (0017_kreya_event.sql)
-- Idempotent CREATE TABLE IF NOT EXISTS & CREATE INDEX IF NOT EXISTS only.

CREATE TABLE IF NOT EXISTS kreya_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  policies_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kreya_stalls (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES kreya_events(id),
  vendor_id TEXT,
  name TEXT NOT NULL,
  category TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  approval_status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_stalls_event_status ON kreya_stalls(event_id, approval_status, status);

CREATE TABLE IF NOT EXISTS kreya_menu_items (
  id TEXT PRIMARY KEY,
  stall_id TEXT NOT NULL REFERENCES kreya_stalls(id),
  name TEXT NOT NULL,
  description TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  is_available INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_menu_stall ON kreya_menu_items(stall_id, is_available);

CREATE TABLE IF NOT EXISTS kreya_orders (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES kreya_events(id),
  student_id TEXT NOT NULL,
  stall_id TEXT NOT NULL REFERENCES kreya_stalls(id),
  total INTEGER NOT NULL CHECK (total >= 0),
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL,
  order_status TEXT NOT NULL,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  ticket_code TEXT NOT NULL UNIQUE,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_orders_student ON kreya_orders(student_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kreya_orders_stall ON kreya_orders(stall_id, order_status);

CREATE TABLE IF NOT EXISTS kreya_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES kreya_orders(id),
  item_id TEXT NOT NULL REFERENCES kreya_menu_items(id),
  name TEXT NOT NULL,
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total INTEGER NOT NULL CHECK (line_total >= 0)
);

CREATE INDEX IF NOT EXISTS idx_kreya_order_items_order ON kreya_order_items(order_id);

CREATE TABLE IF NOT EXISTS kreya_tickets (
  ticket_code TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES kreya_orders(id),
  stall_id TEXT NOT NULL REFERENCES kreya_stalls(id),
  student_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_payment',
  redeemed_at INTEGER,
  redeemed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_kreya_tickets_stall_status ON kreya_tickets(stall_id, status);

CREATE TABLE IF NOT EXISTS kreya_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  order_id TEXT,
  processed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kreya_notifications (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT UNIQUE,
  recipient_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kreya_audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kreya_audit_target ON kreya_audit_logs(target_id, created_at);
