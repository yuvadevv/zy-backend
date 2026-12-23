/**
 * Idempotent schema guard for the college-mess booking + food UPI-UTR features.
 * These tables only existed in migrations 0016 / 0019; databases where those were never applied
 * made RCE Mess bookings fail with "no such table". Safe to run repeatedly (IF NOT EXISTS / PRAGMA checks).
 */
let done = false;
let inFlight = null;

async function hasColumn(db, table, column) {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all();
  return (info.results || []).some((c) => c.name === column);
}

export async function ensureMessAndUpiTables(db) {
  if (done) return;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      // Columns added by migration 0016 (guarded: ALTER has no IF NOT EXISTS in SQLite)
      if (!(await hasColumn(db, 'food_mess_schedules', 'cancellation_enabled'))) {
        await db.prepare(`ALTER TABLE food_mess_schedules ADD COLUMN cancellation_enabled INTEGER DEFAULT 1`).run();
      }
      if (!(await hasColumn(db, 'food_mess_schedules', 'cancellation_cutoff_mins'))) {
        await db.prepare(`ALTER TABLE food_mess_schedules ADD COLUMN cancellation_cutoff_mins INTEGER DEFAULT 60`).run();
      }

      await db.batch([
        db.prepare(`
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
          )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_mess_bookings_student ON mess_bookings(student_id, created_at DESC)`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_mess_bookings_vendor ON mess_bookings(vendor_id, meal_date, meal_type)`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_mess_bookings_schedule ON mess_bookings(schedule_id, booking_status)`),
        db.prepare(`
          CREATE TABLE IF NOT EXISTS mess_booking_history (
            id TEXT PRIMARY KEY,
            booking_id TEXT NOT NULL,
            from_status TEXT,
            to_status TEXT NOT NULL,
            actor_type TEXT NOT NULL,
            actor_id TEXT,
            reason TEXT,
            created_at INTEGER NOT NULL
          )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_mess_booking_history_booking ON mess_booking_history(booking_id, created_at DESC)`),
        db.prepare(`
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
          )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_upi_status ON food_upi_payments(status, created_at)`),
      ]);
      done = true;
    } catch (err) {
      console.error('ensureMessAndUpiTables failed:', err?.message);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
