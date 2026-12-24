/**
 * Idempotent schema guard for the food UPI-UTR + ratings tables (migrations may not have been applied). Safe to run repeatedly (IF NOT EXISTS / PRAGMA checks).
 */
let done = false;
let inFlight = null;

async function hasColumn(db, table, column) {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all();
  return (info.results || []).some((c) => c.name === column);
}

export async function ensureFoodUpiTables(db) {
  if (done) return;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      await db.batch([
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
        db.prepare(`
          CREATE TABLE IF NOT EXISTS food_order_ratings (
            id TEXT PRIMARY KEY,
            order_id TEXT NOT NULL UNIQUE,
            student_id TEXT NOT NULL,
            vendor_id TEXT NOT NULL,
            rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
            comment TEXT,
            created_at INTEGER NOT NULL
          )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_ratings_vendor ON food_order_ratings(vendor_id, created_at)`),
      ]);
      done = true;
    } catch (err) {
      console.error('ensureFoodUpiTables failed:', err?.message);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
