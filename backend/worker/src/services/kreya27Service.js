import { ensureMoneySchema } from './foodMoneyService.js';
// KREYA'27 (RCE cultural fest) — fest stalls are ordinary food counters flagged with event_scope = 'kreya27'.
// They therefore reuse the whole food stack (menu, cart, Razorpay, pickup codes, counter-staff portal, notifications)
// and this module only adds what is fest-specific: config/banners, the top-spender board and the admin monitoring queries.
import { getOrSetCache } from '../utils/cache.js';

export const KREYA_SCOPE = 'kreya27';
export const KREYA_CONFIG_KEY = 'kreya27_config';

export const KREYA_DEFAULT_CONFIG = {
  name: "KREYA'27",
  tagline: 'RCE cultural fest · food stalls',
  festDays: [], // [{ date: '2027-01-06', label: 'Day 1' }]
  notice: '',
  leaderboardEnabled: true,
  leaderboardTitle: 'Top Foodies',
  banners: [], // [{ id, title, subtitle, image, link, theme, active }]
  // Fest access: 'open' = always open, 'schedule' = opens by itself at openAt, 'locked' = closed until the owner opens it.
  access: { mode: 'schedule', openAt: Date.parse('2026-12-28T18:30:00Z'), message: '' }, // 29 Dec 2026, 12:00 AM IST
};

// Sections of the student KREYA home. The owner can switch each on/off, reorder them and rename them from the admin panel.
export const HOME_SECTIONS = [
  { id: 'pulse', title: 'Live activity' },
  { id: 'deals', title: 'Deals for you' },
  { id: 'featured', title: "Today's specials" },
  { id: 'combos', title: 'Combo deals' },
  { id: 'bestsellers', title: 'Bestsellers' },
  { id: 'scarcity', title: 'Selling fast' },
  { id: 'under', title: 'Student budget' },
  { id: 'topfoodies', title: 'Top Foodies' },
  { id: 'categories', title: "What's on your mind?" },
  { id: 'toprated', title: 'Top rated' },
  { id: 'veg', title: 'Pure veg picks' },
  { id: 'catrails', title: 'Best in' },
  { id: 'trending', title: 'Trending now' },
  { id: 'stalls', title: 'All stalls' },
  { id: 'share', title: 'Invite your gang' },
  { id: 'cta', title: 'Still hungry?' },
];
// Simple default: stalls come right after the deals, then a few focused dish rows. The repetitive rows start switched off.
const DEFAULT_ON = ['pulse', 'deals', 'stalls', 'combos', 'bestsellers', 'scarcity', 'under', 'topfoodies', 'categories', 'share', 'cta'];
const DEFAULT_OFF = ['featured', 'toprated', 'veg', 'catrails', 'trending'];
export const DEFAULT_HOME = {
  sections: [...DEFAULT_ON.map((id) => ({ ...HOME_SECTIONS.find((s) => s.id === id), enabled: true })), ...DEFAULT_OFF.map((id) => ({ ...HOME_SECTIONS.find((s) => s.id === id), enabled: false }))],
  underPrice: 99, featuredIds: [], perSection: 4,
};

export function sanitizeHome(input) {
  const known = new Map(HOME_SECTIONS.map((s) => [s.id, s]));
  const seen = new Set();
  const sections = [];
  const saved = Array.isArray(input?.sections) && input.sections.length ? input.sections : DEFAULT_HOME.sections; // nothing saved yet: use the simple default order
  for (const s of saved) {
    const base = known.get(s?.id);
    if (!base || seen.has(base.id)) continue;
    seen.add(base.id);
    sections.push({ id: base.id, title: clip(s.title, 40) || base.title, enabled: s.enabled === false ? false : true });
  }
  for (const b of HOME_SECTIONS) if (!seen.has(b.id)) sections.push({ ...b, enabled: !(saved === DEFAULT_HOME.sections && DEFAULT_OFF.includes(b.id)) }); // sections added later still appear
  const price = Math.round(Number(input?.underPrice));
  const per = Math.round(Number(input?.perSection));
  const ids = Array.isArray(input?.featuredIds) ? [...new Set(input.featuredIds.map((x) => clip(x, 60)).filter(Boolean))].slice(0, 12) : [];
  return { sections, underPrice: Number.isFinite(price) ? Math.min(999, Math.max(20, price)) : 99, featuredIds: ids, perSection: [2, 4, 6, 8].includes(per) ? per : 4 };
}

const THEMES = ['sunset', 'berry', 'ocean', 'lime', 'night', 'gold'];
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

export function sanitizeAccess(input) {
  const base = KREYA_DEFAULT_CONFIG.access;
  const mode = ['open', 'schedule', 'locked'].includes(input?.mode) ? input.mode : base.mode;
  const t = Number(input?.openAt);
  const openAt = Number.isFinite(t) && t > 1.5e12 && t < 4.2e12 ? Math.round(t) : base.openAt;
  return { mode, openAt, message: clip(input?.message, 160) };
}

export function sanitizePricing(input) {
  const t = Number(input?.eventDayAt);
  return { eventDayAt: Number.isFinite(t) && t > 1.5e12 && t < 4.2e12 ? Math.round(t) : null };
}

/** Is the fest closed to students right now? Local development is never locked (so the app can be previewed). */
export function evaluateAccess(config, env, now = Date.now()) {
  const a = config?.access || KREYA_DEFAULT_CONFIG.access;
  const locked = env?.ENVIRONMENT === 'development' && !env?.KREYA_ENFORCE_LOCK ? false : a.mode === 'locked' ? true : a.mode === 'schedule' ? now < a.openAt : false;
  return { locked, mode: a.mode, openAt: a.openAt, message: a.message || '', serverNow: now };
}
export async function isKreyaLocked(db, env) { return evaluateAccess(await getKreyaConfig(db), env).locked; }

export function sanitizeKreyaConfig(input = {}) {
  const base = { ...KREYA_DEFAULT_CONFIG };
  const out = {
    name: clip(input.name ?? base.name, 40) || base.name,
    tagline: clip(input.tagline ?? base.tagline, 100),
    notice: clip(input.notice ?? '', 200),
    leaderboardEnabled: input.leaderboardEnabled === undefined ? true : !!input.leaderboardEnabled,
    leaderboardTitle: clip(input.leaderboardTitle ?? base.leaderboardTitle, 40) || base.leaderboardTitle,
    festDays: [],
    banners: [],
    home: sanitizeHome(input.home),
    access: sanitizeAccess(input.access),
    // When the KREYA event-day prices start. Before this moment, dishes that have a pre-order price sell at it. null = not set.
    pricing: sanitizePricing(input.pricing),
  };
  for (const d of Array.isArray(input.festDays) ? input.festDays.slice(0, 10) : []) {
    const date = clip(d?.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    out.festDays.push({ date, label: clip(d?.label, 30) || date });
  }
  for (const b of Array.isArray(input.banners) ? input.banners.slice(0, 12) : []) {
    const title = clip(b?.title, 70);
    if (!title) continue;
    const image = clip(b?.image, 600);
    const link = clip(b?.link, 300);
    out.banners.push({
      id: clip(b?.id, 40) || `bn_${Math.random().toString(36).slice(2, 10)}`,
      title,
      subtitle: clip(b?.subtitle, 120),
      image: /^(https?:\/\/|\/)/.test(image) ? image : '',
      link: /^(\/|https?:\/\/)/.test(link) ? link : '',
      theme: THEMES.includes(b?.theme) ? b.theme : 'sunset',
      active: b?.active === false ? false : true,
    });
  }
  return out;
}

export function invalidateKreyaCache() {
  cacheGen++;
}
let cacheGen = 0;

export async function getKreyaConfig(db) {
  const { value } = await getOrSetCache(`kreya27:config:${cacheGen}`, 15000, async () => {
    try {
      const row = await db.prepare('SELECT setting_value FROM platform_settings WHERE setting_key = ?').bind(KREYA_CONFIG_KEY).first();
      if (!row?.setting_value) return sanitizeKreyaConfig({});
      let parsed = row.setting_value;
      try { parsed = JSON.parse(row.setting_value); } catch { /* keep */ }
      if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { parsed = {}; } }
      return sanitizeKreyaConfig(parsed || {});
    } catch {
      return sanitizeKreyaConfig({});
    }
  });
  return value;
}

export async function saveKreyaConfig(db, config, adminId) {
  const clean = sanitizeKreyaConfig(config);
  const now = Date.now();
  await db.prepare(`
    INSERT INTO platform_settings (setting_key, setting_value, updated_at, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
  `).bind(KREYA_CONFIG_KEY, JSON.stringify(clean), now, adminId || 'admin').run();
  invalidateKreyaCache();
  return clean;
}

/** "Rahul Sharma" -> "Rahul S."  (public board never shows full names, phones or emails) */
export function maskDisplayName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Foodie';
  const first = parts[0].charAt(0).toUpperCase() + parts[0].slice(1).toLowerCase();
  const last = parts.length > 1 ? ` ${parts[parts.length - 1].charAt(0).toUpperCase()}.` : '';
  return (first + last).slice(0, 24);
}

const COUNTED = `o.payment_status = 'paid' AND o.order_status != 'cancelled'`;

/** Biggest spenders across all fest stalls. full=true (admin) returns real names + contact. */
export async function getTopSpenders(db, { limit = 10, full = false } = {}) {
  await ensureMoneySchema(db);
  const lim = Math.max(1, Math.min(100, Number(limit) || 10));
  const { value } = await getOrSetCache(`kreya27:top:${full ? 'f' : 'p'}:${lim}:${cacheGen}`, full ? 3000 : 8000, async () => {
    const rows = await db.prepare(`
      SELECT o.student_id AS student_id, MAX(o.student_name) AS student_name, MAX(o.student_phone) AS student_phone,
             COUNT(DISTINCT o.id) AS orders, COALESCE(SUM(o.grand_total - o.platform_fee), 0) AS spent, MAX(o.created_at) AS last_at
      FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id
      WHERE v.event_scope = ? AND ${COUNTED}
      GROUP BY o.student_id
      ORDER BY spent DESC, orders DESC, last_at ASC
      LIMIT ?
    `).bind(KREYA_SCOPE, lim).all();
    const list = rows.results || [];
    let picIndex = {};
    try {
      const ids = list.map((r) => r.student_id);
      if (ids.length) {
        const st = await db.prepare(`SELECT id, full_name, user_type FROM students WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
        for (const s of st.results || []) picIndex[s.id] = s;
      }
    } catch { /* students lookup is best-effort */ }
    return list.map((r, i) => {
      const real = picIndex[r.student_id]?.full_name || r.student_name || '';
      const base = {
        rank: i + 1,
        studentId: full ? r.student_id : undefined,
        name: full ? (real || 'Student') : maskDisplayName(real),
        orders: r.orders,
        spent: Math.round(Number(r.spent) * 100) / 100,
        isFaculty: picIndex[r.student_id]?.user_type === 'faculty',
        lastAt: r.last_at,
      };
      if (full) base.phone = r.student_phone || '';
      return base;
    });
  });
  return value;
}

/** Spend/rank of one student (so the app can say "You're #4 — ₹120 behind #3"). */
export async function getStudentStanding(db, studentId) {
  await ensureMoneySchema(db);
  const rows = await getTopSpenders(db, { limit: 100, full: true });
  const idx = rows.findIndex((r) => r.studentId === studentId);
  if (idx >= 0) {
    const me = rows[idx];
    const above = idx > 0 ? rows[idx - 1] : null;
    return { rank: me.rank, spent: me.spent, orders: me.orders, gapToNext: above ? Math.max(0, Math.round((above.spent - me.spent) * 100) / 100 + 1) : 0 };
  }
  const own = await db.prepare(`
    SELECT COALESCE(SUM(o.grand_total - o.platform_fee), 0) AS spent, COUNT(DISTINCT o.id) AS orders
    FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id
    WHERE v.event_scope = ? AND o.student_id = ? AND ${COUNTED}
  `).bind(KREYA_SCOPE, studentId).first();
  return { rank: null, spent: Number(own?.spent || 0), orders: own?.orders || 0, gapToNext: null };
}

export async function getFestTotals(db) {
  await ensureMoneySchema(db);
  const { value } = await getOrSetCache(`kreya27:totals:${cacheGen}`, 8000, async () => {
    const r = await db.prepare(`
      SELECT COUNT(DISTINCT o.id) AS orders, COUNT(DISTINCT o.student_id) AS foodies, COALESCE(SUM(o.grand_total - o.platform_fee), 0) AS revenue
      FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id
      WHERE v.event_scope = ? AND ${COUNTED}
    `).bind(KREYA_SCOPE).first();
    const s = await db.prepare(`SELECT COUNT(*) AS stalls, SUM(CASE WHEN COALESCE(is_accepting_orders,1) = 1 AND status = 'active' THEN 1 ELSE 0 END) AS open_stalls FROM food_vendors WHERE event_scope = ? AND status != 'archived'`).bind(KREYA_SCOPE).first();
    return { orders: r?.orders || 0, foodies: r?.foodies || 0, revenue: Math.round(Number(r?.revenue || 0)), stalls: s?.stalls || 0, openStalls: s?.open_stalls || 0 };
  });
  return value;
}

// ---- Admin order monitoring ------------------------------------------------

const IST_OFFSET_MS = 5.5 * 3600 * 1000;
/** 'YYYY-MM-DD' (campus date, IST) -> epoch ms of 00:00 IST */
export function istDayStart(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) - IST_OFFSET_MS;
}

export function buildOrderFilter(url) {
  const q = url.searchParams;
  const where = ['v.event_scope = ?'];
  const params = [KREYA_SCOPE];
  const vendorId = q.get('vendorId');
  if (vendorId && vendorId !== 'all') { where.push('o.vendor_id = ?'); params.push(vendorId); }
  const status = q.get('status');
  if (status && status !== 'all') {
    if (status === 'ready' || status === 'ready_for_pickup') where.push("o.order_status IN ('ready','ready_for_pickup')");
    else { where.push('o.order_status = ?'); params.push(status); }
  }
  const ps = q.get('paymentStatus');
  if (ps && ps !== 'all') { where.push('o.payment_status = ?'); params.push(ps); }
  const pm = q.get('paymentMethod');
  if (pm && pm !== 'all') { where.push('o.payment_method = ?'); params.push(pm); }
  // who ordered: 'visitor' = QR guests (other colleges, no account), 'app' = students signed in to the app
  const who = q.get('who');
  if (who === 'visitor') where.push("substr(o.student_id, 1, 6) = 'guest_'");
  else if (who === 'app') where.push("substr(COALESCE(o.student_id,''), 1, 6) != 'guest_'");
  const from = istDayStart(q.get('from'));
  if (from !== null) { where.push('o.created_at >= ?'); params.push(from); }
  const to = istDayStart(q.get('to'));
  if (to !== null) { where.push('o.created_at < ?'); params.push(to + 86400000); }
  const min = Number(q.get('minAmount'));
  if (q.get('minAmount') && Number.isFinite(min)) { where.push('o.grand_total >= ?'); params.push(min); }
  const search = (q.get('search') || '').trim();
  if (search) {
    const t = `%${search.slice(0, 60)}%`;
    where.push('(o.order_number LIKE ? OR o.token_number LIKE ? OR o.student_name LIKE ? OR o.student_phone LIKE ? OR o.vendor_name LIKE ?)');
    params.push(t, t, t, t, t);
  }
  return { where: where.join(' AND '), params };
}

/** Adds isVisitor + the visitor's college to each order (visitors are rows of kreya_guests, not students). */
export async function attachGuests(db, orders) {
  const ids = [...new Set(orders.filter((o) => String(o.student_id || '').startsWith('guest_')).map((o) => o.student_id))];
  const info = {};
  try {
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      const { results } = await db.prepare(`SELECT id, college FROM kreya_guests WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
      for (const r of results || []) info[r.id] = r.college;
    }
  } catch { /* table not created yet: no visitors */ }
  return orders.map((o) => String(o.student_id || '').startsWith('guest_') ? { ...o, is_visitor: 1, guest_college: info[o.student_id] || '' } : { ...o, is_visitor: 0 });
}

export async function attachItems(db, orders) {
  const map = {};
  const ids = orders.map((o) => o.id);
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const sel = async (cols) => db.prepare(`SELECT ${cols} FROM food_order_items WHERE order_id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
    // price_phase only exists once the first pre-order-aware order/menu call has added it: fall back safely until then
    const { results } = await sel('order_id, product_name, quantity, unit_price, item_total, cooking_notes, price_phase').catch(() => sel('order_id, product_name, quantity, unit_price, item_total, cooking_notes'));
    for (const r of results || []) (map[r.order_id] ||= []).push(r);
  }
  return orders.map((o) => ({ ...o, items: map[o.id] || [] }));
}
