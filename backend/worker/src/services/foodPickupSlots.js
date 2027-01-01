// Pickup time slots for campus food.
//  - "quick" options: ready in about 5 / 15 / 30 minutes from now
//  - owner/counter defined daily slots (e.g. 12:30-12:45), with optional capacity and a block switch
// Times are campus local time (IST, UTC+5:30).

const IST_OFFSET_MS = 5.5 * 3600 * 1000;
export const QUICK_MINUTES = [5, 15, 30];
const MIN_LEAD_MS = 5 * 60 * 1000; // a defined slot must start at least 5 minutes from now
export const LAST_SLOT_END = '17:00'; // no pickup slot may run past 5 PM
export const AUTO_FIRST_START = '08:00';
const AUTO_STEP_MIN = 30;
const minToHHMM = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
/** Half-hour slots shown when the owner/counter has not defined any of their own. */
export function autoSlotRows() {
  const rows = [];
  for (let m = toMin(AUTO_FIRST_START); m + AUTO_STEP_MIN <= toMin(LAST_SLOT_END); m += AUTO_STEP_MIN) {
    const st = minToHHMM(m);
    rows.push({ id: `auto_${st.replace(':', '')}`, vendor_id: null, start_time: st, end_time: minToHHMM(m + AUTO_STEP_MIN), capacity: null, is_active: 1 });
  }
  return rows;
}
const CLOSED_ORDER_STATES = ['cancelled', 'rejected', 'expired'];

let schemaReady = false;
let schemaInFlight = null;
// Many students can hit a cold server at the same moment: run the one-time setup once, everyone else waits for it.
export async function ensurePickupSlotSchema(db) {
  if (schemaReady) return;
  if (!schemaInFlight) schemaInFlight = setupPickupSchema(db).finally(() => { schemaInFlight = null; });
  await schemaInFlight;
}
async function setupPickupSchema(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS food_pickup_slots (
    id TEXT PRIMARY KEY,
    vendor_id TEXT,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    capacity INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`).run();
  const cols = ((await db.prepare('PRAGMA table_info(food_orders)').all()).results || []).map((c) => c.name);
  for (const [name, type] of [['pickup_slot_id', 'TEXT'], ['pickup_slot_label', 'TEXT'], ['pickup_at', 'INTEGER']]) {
    if (!cols.includes(name)) { try { await db.prepare(`ALTER TABLE food_orders ADD COLUMN ${name} ${type}`).run(); } catch { /* another request added it first */ } }
  }
  schemaReady = true;
}

function pad(n) { return String(n).padStart(2, '0'); }
export function istParts(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
}
/** Epoch ms for HH:MM today (IST) relative to `now`. */
export function istTimeToday(now, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const p = istParts(now);
  return Date.UTC(p.y, p.m, p.d, h, m) - IST_OFFSET_MS;
}
export function istDayStart(now) { return istTimeToday(now, '00:00'); }
export function formatClock(ms) {
  const p = istParts(ms);
  const h12 = p.hh % 12 || 12;
  return `${h12}:${pad(p.mm)} ${p.hh >= 12 ? 'PM' : 'AM'}`;
}
export function slotLabel(start, end) {
  const toLabel = (t) => { const [h, m] = t.split(':').map(Number); const h12 = h % 12 || 12; return `${h12}:${pad(m)} ${h >= 12 ? 'PM' : 'AM'}`; };
  return `${toLabel(start)} – ${toLabel(end)}`;
}
export const isValidTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ''));
function toMin(t) { const [h, m] = t.split(':').map(Number); return h * 60 + m; }

/** Number of live orders already booked into each slot today, per vendor: { 'slotId|vendorId': n } */
async function bookedCounts(db, now, slotIds) {
  if (!slotIds.length) return {};
  const since = istDayStart(now);
  const rows = await db.prepare(`
    SELECT pickup_slot_id AS sid, vendor_id AS vid, COUNT(*) AS n FROM food_orders
    WHERE pickup_slot_id IN (${slotIds.map(() => '?').join(',')}) AND created_at >= ?
      AND order_status NOT IN (${CLOSED_ORDER_STATES.map(() => '?').join(',')})
    GROUP BY pickup_slot_id, vendor_id
  `).bind(...slotIds, since, ...CLOSED_ORDER_STATES).all();
  const out = {};
  for (const r of rows.results || []) out[`${r.sid}|${r.vid}`] = Number(r.n);
  return out;
}

/** Slots that apply to ALL of the given vendors (a slot with vendor_id NULL applies to every counter). */
export async function listSlotOptions(db, { vendorIds = [], now = Date.now() } = {}) {
  await ensurePickupSlotSchema(db);
  const vids = [...new Set(vendorIds.filter(Boolean))];
  const all = (await db.prepare(`SELECT * FROM food_pickup_slots ORDER BY start_time ASC, end_time ASC`).all()).results || [];
  // Nothing defined by the owner/counter yet -> offer default half-hour slots. Once they define any, only theirs are used.
  const rows = all.length === 0 ? autoSlotRows() : all.filter((r) => r.is_active === 1);
  // keep slots that are global, or belong to one of the cart's vendors
  const relevant = rows.filter((s) => !s.vendor_id || vids.length === 0 || vids.includes(s.vendor_id));
  // if a vendor defines its own slots, those win for that vendor; collapse by start-end across vendors
  const booked = await bookedCounts(db, now, relevant.map((s) => s.id));
  const slots = [];
  const seen = new Set();
  for (const s of relevant) {
    const start = istTimeToday(now, s.start_time);
    const end = istTimeToday(now, s.end_time);
    if (start < now + MIN_LEAD_MS) continue;
    if (s.end_time > LAST_SLOT_END) continue;
    const key = `${s.start_time}-${s.end_time}`;
    const targets = s.vendor_id ? [s.vendor_id] : (vids.length ? vids : ['*']);
    let remaining = null;
    if (s.capacity != null) {
      remaining = Math.min(...targets.map((v) => s.capacity - (booked[`${s.id}|${v}`] || 0)));
    }
    if (seen.has(key)) {
      const prev = slots.find((x) => x.key === key);
      if (prev && remaining != null && (prev.remaining == null || remaining < prev.remaining)) { prev.remaining = remaining; prev.full = remaining <= 0; prev.id = s.id; }
      continue;
    }
    seen.add(key);
    slots.push({ key, id: s.id, label: slotLabel(s.start_time, s.end_time), start: s.start_time, end: s.end_time, pickupAt: start, remaining, full: remaining != null && remaining <= 0 });
  }
  const quick = QUICK_MINUTES.map((m) => ({ id: `quick_${m}`, minutes: m, label: `In ${m} min`, pickupAt: now + m * 60000, clock: formatClock(now + m * 60000) }));
  return { quick, slots: slots.map(({ key, ...rest }) => rest), serverTime: now };
}

/** Validate what the student picked. Returns { pickupAt, label, slotId } or { error, status }. */
export async function resolvePickupSelection(db, selection, { vendorIds = [], now = Date.now() } = {}) {
  await ensurePickupSlotSchema(db);
  if (!selection) return { pickupAt: null, label: null, slotId: null };
  // KREYA fest: the student only says WHICH fest day they will collect on (no clock time)
  if (typeof selection === 'object' && selection.type === 'day') {
    const date = String(selection.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Choose the day you will collect', status: 400 };
    try {
      const { getKreyaConfig } = await import('./kreya27Service.js');
      const days = ((await getKreyaConfig(db))?.festDays || []).map((d) => d.date);
      if (days.length && !days.includes(date)) return { error: 'Choose one of the fest days', status: 400 };
    } catch { /* config unreadable: accept a well-formed date */ }
    const at = Date.parse(date + 'T09:00:00+05:30');
    const nice = new Date(at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
    return { pickupAt: at, label: 'Collect on ' + nice, slotId: null };
  }
  const quickMatch = typeof selection === 'object' && selection.type === 'quick' ? Number(selection.minutes) : null;
  if (quickMatch != null) {
    if (!QUICK_MINUTES.includes(quickMatch)) return { error: 'Choose a valid pickup time', status: 400 };
    const at = now + quickMatch * 60000;
    return { pickupAt: at, label: `In ${quickMatch} min · ${formatClock(at)}`, slotId: null };
  }
  const slotId = typeof selection === 'object' ? String(selection.slotId || '') : '';
  if (!slotId) return { error: 'Choose a pickup time', status: 400 };
  let slot = await db.prepare('SELECT * FROM food_pickup_slots WHERE id = ?').bind(slotId).first();
  if (!slot && slotId.startsWith('auto_')) {
    const anyDefined = await db.prepare('SELECT id FROM food_pickup_slots LIMIT 1').first();
    if (!anyDefined) slot = autoSlotRows().find((r) => r.id === slotId) || null;
  }
  const vids = [...new Set(vendorIds.filter(Boolean))];
  if (!slot || !slot.is_active) return { error: 'That pickup slot is no longer available. Pick another time.', status: 409, code: 'SLOT_UNAVAILABLE' };
  if (slot.vendor_id && vids.some((v) => v !== slot.vendor_id)) return { error: 'That pickup slot is not for this counter.', status: 409, code: 'SLOT_UNAVAILABLE' };
  const start = istTimeToday(now, slot.start_time);
  if (slot.end_time > LAST_SLOT_END) return { error: 'That pickup slot is not available.', status: 409, code: 'SLOT_UNAVAILABLE' };
  if (start < now + MIN_LEAD_MS) return { error: 'That pickup slot has already started. Pick a later time.', status: 409, code: 'SLOT_UNAVAILABLE' };
  if (slot.capacity != null) {
    const booked = await bookedCounts(db, now, [slot.id]);
    const targets = slot.vendor_id ? [slot.vendor_id] : vids;
    for (const v of targets) {
      if ((booked[`${slot.id}|${v}`] || 0) >= slot.capacity) return { error: 'That pickup slot is full. Pick another time.', status: 409, code: 'SLOT_FULL' };
    }
  }
  return { pickupAt: start, label: slotLabel(slot.start_time, slot.end_time), slotId: slot.id };
}

/** ---- Admin / counter management ---- */
export async function listAdminSlots(db, { scope = null, now = Date.now() } = {}) {
  await ensurePickupSlotSchema(db);
  const where = scope ? `WHERE vendor_id IS NULL OR vendor_id IN (${scope.map(() => '?').join(',')})` : '';
  const rows = (await db.prepare(`SELECT * FROM food_pickup_slots ${where} ORDER BY start_time ASC, end_time ASC`).bind(...(scope || [])).all()).results || [];
  const booked = await bookedCounts(db, now, rows.map((r) => r.id));
  return rows.map((r) => {
    const n = Object.entries(booked).filter(([k]) => k.startsWith(`${r.id}|`)).reduce((a, [, v]) => a + v, 0);
    return { id: r.id, vendor_id: r.vendor_id, start_time: r.start_time, end_time: r.end_time, label: slotLabel(r.start_time, r.end_time), capacity: r.capacity, is_active: r.is_active === 1, booked_today: n };
  });
}

export function validateSlotInput({ startTime, endTime, capacity }) {
  if (!isValidTime(startTime) || !isValidTime(endTime)) return 'Use times like 12:30';
  if (toMin(endTime) <= toMin(startTime)) return 'End time must be after the start time';
  if (endTime > LAST_SLOT_END) return 'Slots must end by 5:00 PM';
  if (toMin(endTime) - toMin(startTime) > 180) return 'A slot can be at most 3 hours long';
  if (capacity != null && capacity !== '' && (!Number.isInteger(Number(capacity)) || Number(capacity) < 1 || Number(capacity) > 500)) return 'Capacity must be a whole number from 1 to 500';
  return null;
}
