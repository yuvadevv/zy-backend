import { ensureMoneySchema } from '../services/foodMoneyService.js';
import { ensureCoinSchema } from '../services/coinService.js';
import { ensureFoodCouponSchema } from '../services/foodCouponService.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { ensureFoodTables, invalidateFoodProductsCache } from './food.js';
import { logAdminFoodAudit, loadStudentAcademics, academicFields } from './admin/food.js';
import { ensurePickupSlotSchema } from '../services/foodPickupSlots.js';
import { reconcileFoodPayments } from '../services/foodPaymentService.js';
import {
  KREYA_SCOPE, getKreyaConfig, saveKreyaConfig, getTopSpenders, maskDisplayName, getStudentStanding, getFestTotals,
  buildOrderFilter, attachItems, attachGuests, invalidateKreyaCache, evaluateAccess,
} from '../services/kreya27Service.js';

const noStore = { 'Cache-Control': 'no-store' };
// Same answer for every student, so let the CDN serve it for a few seconds. This is what keeps the home page fast when hundreds open it at once.
const edgeShort = { 'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=60' };

// ---------------- Student / public ----------------

export async function handleKreyaEvent(request, env) {
  try {
    await ensureFoodTables(env.DB);
    const [config, totals] = await Promise.all([getKreyaConfig(env.DB), getFestTotals(env.DB)]);
    return successResponse({
      event: {
        name: config.name, tagline: config.tagline, notice: config.notice, festDays: config.festDays,
        banners: config.banners.filter((b) => b.active),
        leaderboardEnabled: config.leaderboardEnabled, leaderboardTitle: config.leaderboardTitle,
        home: config.home,
      },
      access: evaluateAccess(config, env),
      totals,
    }, 200, edgeShort);
  } catch (err) {
    console.error('KREYA event error:', err);
    return errorResponse('SERVER_ERROR', 'Could not load KREYA\'27', 500);
  }
}

export async function handleKreyaLeaderboard(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const config = await getKreyaConfig(env.DB);
    if (!config.leaderboardEnabled) return successResponse({ enabled: false, top: [], totals: await getFestTotals(env.DB), me: null }, 200, noStore);
    const [topFull, totals] = await Promise.all([getTopSpenders(env.DB, { limit: 10, full: true }), getFestTotals(env.DB)]);
    // Public board: first name + initial only (never the phone or the full name), with branch and year so friends recognise each other
    const acad = await loadStudentAcademics(env.DB, topFull.map((r) => r.studentId)).catch(() => new Map());
    const top = topFull.filter((r) => r.spent >= 10).map((r, i) => { // tiny test orders (a ₹1 trial) do not make the public board
      const a = acad.get(r.studentId) || {};
      return { rank: i + 1, name: maskDisplayName(r.name), orders: r.orders, spent: r.spent, isFaculty: r.isFaculty, branch: a.branch_name || '', year: r.isFaculty ? '' : (a.year_label || '') };
    });
    let me = null;
    const studentId = context?.user?.id;
    if (studentId) me = await getStudentStanding(env.DB, studentId).catch(() => null);
    return successResponse({ enabled: true, title: config.leaderboardTitle, top, totals, me, updatedAt: Date.now() }, 200, noStore);
  } catch (err) {
    console.error('KREYA leaderboard error:', err);
    return errorResponse('SERVER_ERROR', 'Could not load the leaderboard', 500);
  }
}

// ---------------- Admin ----------------

const STALL_FIELDS = {
  name: (v) => { const s = String(v).trim(); return s.length >= 2 && s.length <= 60 ? s : null; },
  stall_tagline: (v) => String(v ?? '').trim().slice(0, 100),
  stall_cuisine: (v) => String(v ?? '').trim().slice(0, 40),
  counter_location: (v) => String(v ?? '').trim().slice(0, 100),
  banner_url: (v) => { const s = String(v ?? '').trim().slice(0, 600); return !s || /^(https?:\/\/|\/)/.test(s) ? s : null; },
  logo_url: (v) => { const s = String(v ?? '').trim().slice(0, 600); return !s || /^(https?:\/\/|\/)/.test(s) ? s : null; },
  opening_hours: (v) => String(v ?? '').trim().slice(0, 60),
  announcement: (v) => String(v ?? '').trim().slice(0, 200),
  stall_code: (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 8),
  stall_sort: (v) => (Number.isFinite(Number(v)) ? Math.max(-999, Math.min(999, Math.round(Number(v)))) : null),
  is_accepting_orders: (v) => (v ? 1 : 0),
  status: (v) => (['active', 'suspended'].includes(v) ? v : null),
};
const API_TO_COL = { tagline: 'stall_tagline', cuisine: 'stall_cuisine', location: 'counter_location', banner: 'banner_url', logo: 'logo_url', openingHours: 'opening_hours', sort: 'stall_sort', stallCode: 'stall_code', isAccepting: 'is_accepting_orders' };

function normalizeBody(body) {
  const out = {};
  for (const [k, v] of Object.entries(body || {})) out[API_TO_COL[k] || k] = v;
  return out;
}

export async function handleAdminKreyaOverview(request, env) {
  try {
    await ensureMoneySchema(env.DB);
    await ensureFoodTables(env.DB);
    const stalls = (await env.DB.prepare(`
      SELECT v.id, v.name, v.stall_tagline, v.stall_cuisine, v.counter_location, v.banner_url, v.logo_url, v.status,
             COALESCE(v.is_accepting_orders,1) AS accepting, v.stall_sort, v.stall_code, v.opening_hours, v.announcement,
             (SELECT COALESCE(SUM(CASE WHEN m.is_available = 1 AND m.stock > 0 THEN m.stock ELSE 0 END),0) FROM food_menu_items m WHERE m.vendor_id = v.id) AS portions_left,
             (SELECT COUNT(*) FROM food_menu_items m WHERE m.vendor_id = v.id AND m.is_available = 1 AND m.stock > 0 AND m.stock <= 10) AS low_stock,
             (SELECT COUNT(*) FROM food_menu_items m WHERE m.vendor_id = v.id) AS items,
             (SELECT COUNT(*) FROM food_menu_items m WHERE m.vendor_id = v.id AND (m.is_available = 0 OR m.stock <= 0)) AS sold_out,
             COALESCE(s.orders,0) AS orders, COALESCE(s.active,0) AS active_orders, COALESCE(s.collected,0) AS collected,
             COALESCE(s.cancelled,0) AS cancelled, COALESCE(s.revenue,0) AS revenue
      FROM food_vendors v
      LEFT JOIN (
        SELECT vendor_id,
               SUM(CASE WHEN payment_status='paid' AND order_status!='cancelled' THEN 1 ELSE 0 END) AS orders,
               SUM(CASE WHEN payment_status='paid' AND order_status IN ('confirmed','preparing','ready','ready_for_pickup') THEN 1 ELSE 0 END) AS active,
               SUM(CASE WHEN order_status='collected' THEN 1 ELSE 0 END) AS collected,
               SUM(CASE WHEN order_status='cancelled' THEN 1 ELSE 0 END) AS cancelled,
               SUM(CASE WHEN payment_status='paid' AND order_status!='cancelled' THEN grand_total - platform_fee ELSE 0 END) AS revenue
        FROM food_orders GROUP BY vendor_id
      ) s ON s.vendor_id = v.id
      WHERE v.event_scope = ? AND COALESCE(v.status,'active') != 'archived'
      ORDER BY COALESCE(v.stall_sort,0), v.name
    `).bind(KREYA_SCOPE).all()).results || [];

    const topItems = (await env.DB.prepare(`
      SELECT i.product_name AS name, o.vendor_name AS stall, SUM(i.quantity) AS qty, SUM(i.item_total) AS revenue
      FROM food_order_items i JOIN food_orders o ON o.id = i.order_id JOIN food_vendors v ON v.id = o.vendor_id
      WHERE v.event_scope = ? AND o.payment_status='paid' AND o.order_status!='cancelled'
      GROUP BY i.product_name, o.vendor_name ORDER BY qty DESC LIMIT 10
    `).bind(KREYA_SCOPE).all()).results || [];

    const daily = (await env.DB.prepare(`
      SELECT strftime('%Y-%m-%d', (o.created_at/1000) + 19800, 'unixepoch') AS day, COUNT(*) AS orders, SUM(o.grand_total - o.platform_fee) AS revenue
      FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id
      WHERE v.event_scope = ? AND o.payment_status='paid' AND o.order_status!='cancelled'
      GROUP BY day ORDER BY day DESC LIMIT 14
    `).bind(KREYA_SCOPE).all()).results || [];

    const totals = await getFestTotals(env.DB);
    return successResponse({ stalls, totals, topItems, daily: daily.reverse() }, 200, noStore);
  } catch (err) {
    console.error('KREYA admin overview error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load KREYA overview', 500);
  }
}

/** Stall numbers (F-01, F-02 …) must be unique: they are the front of every order token, so two stalls sharing one would hand out the same tokens. */
async function stallCodeTaken(db, code, exceptId = null) {
  const row = await db.prepare("SELECT id FROM food_vendors WHERE UPPER(stall_code) = ? AND id != ? AND COALESCE(status,'active') != 'archived' LIMIT 1").bind(String(code).toUpperCase(), exceptId || '').first();
  return !!row;
}
async function nextStallCode(db) {
  const rows = (await db.prepare("SELECT stall_code FROM food_vendors WHERE stall_code IS NOT NULL AND stall_code != ''").all()).results || [];
  const max = rows.reduce((m, r) => { const n = /^F-(\d+)$/i.exec(String(r.stall_code))?.[1]; return n ? Math.max(m, Number(n)) : m; }, 0);
  return `F-${String(max + 1).padStart(2, '0')}`;
}

export async function handleAdminKreyaCreateStall(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = normalizeBody(await request.json().catch(() => ({})));
    const name = STALL_FIELDS.name(body.name ?? '');
    if (!name) return errorResponse('BAD_REQUEST', 'Stall name must be 2 to 60 characters', 400);
    const dup = await env.DB.prepare("SELECT id FROM food_vendors WHERE event_scope = ? AND LOWER(name) = LOWER(?) AND COALESCE(status,'active') != 'archived' LIMIT 1").bind(KREYA_SCOPE, name).first();
    if (dup) return errorResponse('CONFLICT', 'A fest stall with this name already exists', 409);
    const clean = {};
    for (const k of ['stall_tagline', 'stall_cuisine', 'counter_location', 'banner_url', 'logo_url', 'opening_hours', 'announcement', 'stall_sort', 'stall_code']) {
      if (body[k] === undefined) continue;
      const v = STALL_FIELDS[k](body[k]);
      if (v === null) return errorResponse('BAD_REQUEST', `Invalid value for ${k}`, 400);
      clean[k] = v;
    }
    if (clean.stall_code && await stallCodeTaken(env.DB, clean.stall_code)) return errorResponse('CONFLICT', `Stall number ${clean.stall_code} is already used by another stall`, 409);
    if (!clean.stall_code) clean.stall_code = await nextStallCode(env.DB);
    // A new stall goes to the END of the list unless the admin typed a position
    if (clean.stall_sort === undefined) {
      const mx = await env.DB.prepare('SELECT COALESCE(MAX(stall_sort), 0) AS m FROM food_vendors WHERE event_scope = ?').bind(KREYA_SCOPE).first();
      clean.stall_sort = (Number(mx?.m) || 0) + 1;
    }
    const id = `fv_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const email = String(body.email || '').trim().toLowerCase() || `${id}@kreya27.local`;
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO vendors (id, name, email, created_at) VALUES (?, ?, ?, ?)').bind(id, name, email, now),
      env.DB.prepare(`INSERT INTO food_vendors (id, name, vendor_type, counter_location, owner_email, status, onboarding_status, event_scope,
          stall_tagline, stall_cuisine, banner_url, logo_url, opening_hours, announcement, stall_sort, stall_code, is_accepting_orders, created_at, updated_at)
        VALUES (?, ?, 'canteen', ?, ?, 'active', 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).bind(
        id, name, clean.counter_location || `${name} Stall`, email, KREYA_SCOPE,
        clean.stall_tagline || null, clean.stall_cuisine || null, clean.banner_url || null, clean.logo_url || null,
        clean.opening_hours || null, clean.announcement || null, clean.stall_sort ?? 0, clean.stall_code || null, now, now),
    ]);
    invalidateFoodProductsCache(); invalidateKreyaCache();
    await logAdminFoodAudit(env.DB, context.admin, 'kreya_stall_created', 'vendor', id, { name });
    const stall = await env.DB.prepare('SELECT * FROM food_vendors WHERE id = ?').bind(id).first();
    return successResponse({ stall }, 201);
  } catch (err) {
    console.error('KREYA create stall error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create the stall', 500);
  }
}

export async function handleAdminKreyaUpdateStall(request, env, context, id) {
  try {
    const stall = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ? AND event_scope = ?').bind(id, KREYA_SCOPE).first();
    if (!stall) return errorResponse('NOT_FOUND', 'Fest stall not found', 404);
    const body = normalizeBody(await request.json().catch(() => ({})));
    const sets = []; const params = [];
    for (const [k, fn] of Object.entries(STALL_FIELDS)) {
      if (body[k] === undefined) continue;
      const v = fn(body[k]);
      if (v === null) return errorResponse('BAD_REQUEST', `Invalid value for ${k}`, 400);
      sets.push(`${k} = ?`); params.push(v === '' && ['banner_url', 'logo_url', 'stall_tagline', 'stall_cuisine', 'announcement', 'opening_hours'].includes(k) ? null : v);
    }
    if (!sets.length) return errorResponse('BAD_REQUEST', 'Nothing to update', 400);
    if (body.stall_code && STALL_FIELDS.stall_code(body.stall_code) && await stallCodeTaken(env.DB, STALL_FIELDS.stall_code(body.stall_code), id)) return errorResponse('CONFLICT', 'That stall number is already used by another stall', 409);
    sets.push('updated_at = ?'); params.push(Date.now(), id);
    await env.DB.prepare(`UPDATE food_vendors SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
    invalidateFoodProductsCache(); invalidateKreyaCache();
    await logAdminFoodAudit(env.DB, context.admin, 'kreya_stall_updated', 'vendor', id, { fields: sets.map((s) => s.split(' ')[0]).filter((f) => f !== 'updated_at') });
    return successResponse({ stall: await env.DB.prepare('SELECT * FROM food_vendors WHERE id = ?').bind(id).first() });
  } catch (err) {
    console.error('KREYA update stall error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update the stall', 500);
  }
}

/** Sets the order stalls are shown in (first id = first on the student page). One call, one batch. */
export async function handleAdminKreyaSetStallOrder(request, env, context) {
  try {
    const { ids } = await request.json().catch(() => ({}));
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || ids.some((x) => typeof x !== 'string')) return errorResponse('BAD_REQUEST', 'ids must be a list of stall ids', 400);
    const valid = new Set(((await env.DB.prepare('SELECT id FROM food_vendors WHERE event_scope = ?').bind(KREYA_SCOPE).all()).results || []).map((r) => r.id));
    const list = [...new Set(ids)].filter((id) => valid.has(id));
    const now = Date.now();
    await env.DB.batch(list.map((id, i) => env.DB.prepare('UPDATE food_vendors SET stall_sort = ?, updated_at = ? WHERE id = ?').bind(i + 1, now, id)));
    invalidateFoodProductsCache(); invalidateKreyaCache();
    await logAdminFoodAudit(env.DB, context.admin, 'kreya_stall_order_changed', 'event', KREYA_SCOPE, { stalls: list.length });
    return successResponse({ order: list });
  } catch (err) {
    console.error('KREYA stall order error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to save the stall order', 500);
  }
}

/** Master switch: open or close ordering at every fest stall at once. */
export async function handleAdminKreyaSetOrdering(request, env, context) {
  try {
    const { open } = await request.json().catch(() => ({}));
    if (typeof open !== 'boolean') return errorResponse('BAD_REQUEST', 'open must be true or false', 400);
    const res = await env.DB.prepare('UPDATE food_vendors SET is_accepting_orders = ?, updated_at = ? WHERE event_scope = ?').bind(open ? 1 : 0, Date.now(), KREYA_SCOPE).run();
    invalidateFoodProductsCache(); invalidateKreyaCache();
    await logAdminFoodAudit(env.DB, context.admin, open ? 'kreya_ordering_opened' : 'kreya_ordering_closed', 'event', KREYA_SCOPE, { stalls: res?.meta?.changes ?? 0 });
    return successResponse({ open, stalls: res?.meta?.changes ?? 0 });
  } catch (err) {
    console.error('KREYA ordering switch error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to change ordering', 500);
  }
}

export async function handleAdminKreyaOrders(request, env) {
  try {
    await ensureMoneySchema(env.DB);
    await ensureFoodTables(env.DB);
    await ensurePickupSlotSchema(env.DB);
    try { await ensureMoneySchema(env.DB); await ensureFoodCouponSchema(env.DB); await ensureCoinSchema(env.DB); } catch { /* optional */ }
    const url = new URL(request.url);
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
    const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '25', 10)));
    await reconcileFoodPayments(env, { limit: 6, minGapMs: 15000 }); // payments Razorpay took but the student's phone never confirmed
    const { where, params } = buildOrderFilter(url);
    const base = `FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id WHERE ${where}`;
    const [rows, sum] = await Promise.all([
      env.DB.prepare(`SELECT o.id, o.order_number, o.token_number, o.student_id, o.student_name, o.student_phone, o.vendor_id, o.vendor_name,
          o.payment_method, o.payment_status, o.order_status, o.subtotal, o.discount, o.grand_total, o.pickup_slot_label,
          o.created_at, o.collected_at, COALESCE(o.coins_used,0) AS coins_used, COALESCE(o.coin_discount,0) AS coin_discount, COALESCE(o.stall_coupon_cost,0) AS stall_coupon_cost,
          COALESCE(o.coupon_code, (SELECT r.code FROM food_coupon_redemptions r WHERE r.checkout_id = o.checkout_id LIMIT 1)) AS coupon_code ${base} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`).bind(...params, limit, (page - 1) * limit).all(),
      env.DB.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN o.payment_status='paid' AND o.order_status!='cancelled' THEN o.grand_total - o.platform_fee ELSE 0 END),0) AS revenue,
          SUM(CASE WHEN o.payment_status='paid' AND o.order_status IN ('confirmed','preparing','ready','ready_for_pickup') THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN o.order_status='collected' THEN 1 ELSE 0 END) AS collected,
          SUM(CASE WHEN o.order_status='cancelled' THEN 1 ELSE 0 END) AS cancelled ${base}`).bind(...params).first(),
    ]);
    const withItems = await attachGuests(env.DB, await attachItems(env.DB, rows.results || []));
    const academics = await loadStudentAcademics(env.DB, withItems.map((o) => o.student_id));
    const orders = withItems.map((o) => ({ ...o, ...academicFields(academics, o.student_id) }));
    return successResponse({
      orders, page, limit, total: sum?.total || 0, totalPages: Math.max(1, Math.ceil((sum?.total || 0) / limit)),
      summary: { revenue: Math.round(Number(sum?.revenue || 0)), active: sum?.active || 0, collected: sum?.collected || 0, cancelled: sum?.cancelled || 0 },
    }, 200, noStore);
  } catch (err) {
    console.error('KREYA admin orders error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load fest orders', 500);
  }
}

/** Rows for the Excel export (the admin app builds the .xlsx from this). Same filters as the list, up to 20,000 orders. */
export async function handleAdminKreyaExport(request, env) {
  try {
    await ensureFoodTables(env.DB);
    await ensurePickupSlotSchema(env.DB);
    const url = new URL(request.url);
    const { where, params } = buildOrderFilter(url);
    const rows = await env.DB.prepare(`SELECT o.id, o.order_number, o.token_number, o.student_id, o.student_name, o.student_phone, o.vendor_id, o.vendor_name,
        o.payment_method, o.payment_status, o.order_status, o.subtotal, o.discount, o.grand_total, o.razorpay_payment_id, o.pickup_slot_label,
        o.created_at, o.collected_at
      FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id WHERE ${where} ORDER BY o.created_at DESC LIMIT 20000`).bind(...params).all();
    const withItems = await attachGuests(env.DB, await attachItems(env.DB, rows.results || []));
    const academics = await loadStudentAcademics(env.DB, withItems.map((o) => o.student_id));
    const orders = withItems.map((o) => ({ ...o, ...academicFields(academics, o.student_id) }));
    const top = await getTopSpenders(env.DB, { limit: 50, full: true });
    return successResponse({ orders, topSpenders: top, generatedAt: Date.now(), truncated: orders.length >= 20000 }, 200, noStore);
  } catch (err) {
    console.error('KREYA export error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to export fest orders', 500);
  }
}

export async function handleAdminKreyaLeaderboard(request, env) {
  try {
    const top = await getTopSpenders(env.DB, { limit: 50, full: true });
    return successResponse({ top, totals: await getFestTotals(env.DB) }, 200, noStore);
  } catch (err) {
    return errorResponse('SERVER_ERROR', 'Failed to load top spenders', 500);
  }
}

export async function handleAdminKreyaGetConfig(request, env) {
  return successResponse({ config: await getKreyaConfig(env.DB) }, 200, noStore);
}
export async function handleAdminKreyaSaveConfig(request, env, context) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') return errorResponse('BAD_REQUEST', 'Invalid config', 400);
    const config = await saveKreyaConfig(env.DB, body.config || body, context.admin.id);
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, context.admin, 'kreya_config_saved', 'event', KREYA_SCOPE, { banners: config.banners.length });
    return successResponse({ config });
  } catch (err) {
    console.error('KREYA config save error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to save KREYA settings', 500);
  }
}
