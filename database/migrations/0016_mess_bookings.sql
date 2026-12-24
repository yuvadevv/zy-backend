-- Migration 0016: College Mess Bookings & Audit History
-- Non-destructive, backward-compatible migration

ALTER TABLE food_mess_schedules ADD COLUMN cancellation_enabled INTEGER DEFAULT 1;
ALTER TABLE food_mess_schedules ADD COLUMN cancellation_cutoff_mins INTEGER DEFAULT 60;

CREATE TABLE IF NOT EXISTS mess_bookings (
  id TEXT PRIMARY KEY,
  booking_number TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL,
  vendor_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  meal_date TEXT NOT NULL,
  meal_type TEXT NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner')),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price REAL NOT NULL,
  total_amount REAL NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('ONLINE_UPI', 'CASH_AT_COUNTER')),
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded')),
  booking_status TEXT NOT NULL DEFAULT 'payment_pending' CHECK (booking_status IN ('payment_pending', 'confirmed', 'collected', 'cancelled', 'expired')),
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  idempotency_key TEXT UNIQUE,
  cash_confirmed_by TEXT,
  cash_confirmed_at INTEGER,
  reservation_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(student_id, schedule_id, meal_date)
);

CREATE INDEX IF NOT EXISTS idx_mess_bookings_student ON mess_bookings(student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mess_bookings_vendor ON mess_bookings(vendor_id, meal_date, meal_type);
CREATE INDEX IF NOT EXISTS idx_mess_bookings_schedule ON mess_bookings(schedule_id, booking_status);

CREATE TABLE IF NOT EXISTS mess_booking_history (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mess_booking_history_booking ON mess_booking_history(booking_id, created_at DESC);
