// Two prices per dish:
//   price          = the KREYA event-day price (the normal price; always set)
//   preorder_price = optional lower/other price that applies BEFORE the event day starts
// The owner sets the event-day start in the KREYA settings (config.pricing.eventDayAt). Until that moment a dish that has a
// pre-order price sells at it; from that moment (or when no pre-order price / no start time is set) it sells at `price`.
// Dishes of non-fest stalls never have a pre-order price, so they are never affected.
import { getKreyaConfig } from './kreya27Service.js';

let columnReady = false;
export async function ensurePreorderColumn(db) {
  if (columnReady) return;
  try {
    const cols = await db.prepare('PRAGMA table_info(food_menu_items)').all();
    if (!(cols.results || []).some((c) => c.name === 'preorder_price')) {
      await db.prepare('ALTER TABLE food_menu_items ADD COLUMN preorder_price REAL').run().catch(() => {});
    }
    // Which price each order line was bought at ('preorder' | 'event'); NULL on orders placed before this existed
    const oc = await db.prepare('PRAGMA table_info(food_order_items)').all();
    if ((oc.results || []).length && !(oc.results || []).some((c) => c.name === 'price_phase')) {
      await db.prepare('ALTER TABLE food_order_items ADD COLUMN price_phase TEXT').run().catch(() => {});
    }
    if ((oc.results || []).length) columnReady = true; // otherwise retry once the order table exists
  } catch { /* retry on the next call */ }
}

/** { eventDayAt } — ms timestamp when the event-day price starts, or null when the owner has not set it. */
export async function getPricingWindow(db) {
  try {
    const cfg = await getKreyaConfig(db);
    const t = Number(cfg?.pricing?.eventDayAt);
    return { eventDayAt: Number.isFinite(t) && t > 1.5e12 ? t : null };
  } catch { return { eventDayAt: null }; }
}

/** Parses an admin/staff supplied pre-order price. '' / null = remove it. Returns { value } or { error }. */
export function parsePreorderPrice(raw, eventDayPrice) {
  if (raw === undefined) return { skip: true };
  if (raw === null || raw === '') return { value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 5000) return { error: 'Pre-order price must be between 1 and 5000 (or leave it empty)' };
  if (eventDayPrice !== undefined && eventDayPrice !== null && Number.isFinite(Number(eventDayPrice)) && n > Number(eventDayPrice)) {
    return { error: 'Pre-order price cannot be higher than the event day price' };
  }
  return { value: Math.round(n * 100) / 100 };
}

/** Which price phase is a dish in right now? */
export function pricePhase(row, win, now = Date.now()) {
  const pre = Number(row?.preorder_price);
  if (!(pre > 0) || !win?.eventDayAt) return 'event';
  return now < win.eventDayAt ? 'preorder' : 'event';
}

/** The price a student pays for this dish right now. */
export function priceNow(row, win, now = Date.now()) {
  return pricePhase(row, win, now) === 'preorder' ? Number(row.preorder_price) : Number(row.price);
}

/** Fields every menu API adds: the live price plus both prices, so every screen can show them clearly. */
export function priceInfo(row, win, now = Date.now()) {
  const phase = pricePhase(row, win, now);
  const pre = Number(row?.preorder_price);
  return {
    price: phase === 'preorder' ? pre : Number(row.price),
    eventDayPrice: Number(row.price),
    preorderPrice: pre > 0 ? pre : null,
    pricePhase: phase,
    eventDayAt: win?.eventDayAt || null,
  };
}
