import { ensureFoodCouponSchema } from './foodCouponService.js';
// Food money: what students paid, what each stall earns, what BLINTZY keeps, and what has been paid out to stalls.
// All money is collected by BLINTZY (online) and handed to stalls personally; every payout is written to an append-only log.

export const DEFAULT_PLATFORM_FEE = 2;   // rupees BLINTZY charges per food / KREYA order (admin can change it)

async function runSafe(db, sql) { try { await db.prepare(sql).run(); } catch { /* already there */ } }

let ready = new WeakSet();
export async function ensureMoneySchema(db) {
  if (ready.has(db)) return;
  // fast path: everything already exists (the normal case) -> one cheap check instead of ~7 schema statements on every cold start
  try {
    await db.prepare('SELECT platform_fee, stall_coupon_cost, coupon_code FROM food_orders LIMIT 1').first();
    await db.prepare('SELECT 1 AS x FROM food_payouts LIMIT 1').first();
    await db.prepare('SELECT 1 AS x FROM platform_settings LIMIT 1').first();
    ready.add(db); return;
  } catch { /* something is missing: fall through and create it */ }
  await runSafe(db, 'ALTER TABLE food_orders ADD COLUMN platform_fee REAL NOT NULL DEFAULT 0');
  await runSafe(db, 'ALTER TABLE food_orders ADD COLUMN stall_coupon_cost REAL NOT NULL DEFAULT 0');
  await runSafe(db, 'ALTER TABLE food_orders ADD COLUMN coupon_code TEXT');
  await db.prepare(`CREATE TABLE IF NOT EXISTS food_payouts (
    id TEXT PRIMARY KEY, vendor_id TEXT NOT NULL, amount REAL NOT NULL, method TEXT, reference TEXT, note TEXT,
    paid_at INTEGER NOT NULL, created_by TEXT, created_at INTEGER NOT NULL,
    voided_at INTEGER, voided_by TEXT, void_reason TEXT)`).run();
  await runSafe(db, 'CREATE INDEX IF NOT EXISTS idx_food_payouts_vendor ON food_payouts(vendor_id)');
  await db.prepare(`CREATE TABLE IF NOT EXISTS platform_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_by TEXT, updated_at INTEGER)`).run();
  // only remember success once the columns really exist (food_orders may not have been created yet on a fresh database)
  try { await db.prepare('SELECT platform_fee, stall_coupon_cost, coupon_code FROM food_orders LIMIT 1').first(); ready.add(db); } catch { /* try again next call */ }
}

export async function getPlatformFee(db) {
  try {
    const r = await db.prepare("SELECT setting_value FROM platform_settings WHERE setting_key = 'food_platform_fee'").first();
    if (r && r.setting_value != null) {
      const n = Number(JSON.parse(r.setting_value));
      if (Number.isFinite(n) && n >= 0 && n <= 50) return n;
    }
  } catch { /* use default */ }
  return DEFAULT_PLATFORM_FEE;
}

export async function setPlatformFee(db, fee, by) {
  await db.prepare(`INSERT INTO platform_settings (setting_key, setting_value, updated_by, updated_at) VALUES ('food_platform_fee', ?, ?, ?)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(JSON.stringify(fee), by || 'admin', Date.now()).run();
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Orders that count: paid, and not cancelled / refunded afterwards.
const COUNTED = `o.payment_status = 'paid' AND o.order_status NOT IN ('cancelled','refunded','payment_failed','expired')`;
// What the stall earns for one order = item total minus any discount the STALL itself offered (its own coupon). Coins and BLINTZY coupons are paid by BLINTZY.
const COUPON_VAL = `MAX(0, COALESCE(o.discount,0) - COALESCE(o.coin_discount,0))`;
const OWED = `(o.subtotal - COALESCE(o.stall_coupon_cost,0))`;
// Online: BLINTZY holds the money and owes the stall OWED. Cash at counter: the stall already holds the student's money, so it owes BLINTZY the rest.
const STALL_NET = `(CASE WHEN o.payment_method = 'CASH_AT_COUNTER' THEN ${OWED} - o.grand_total ELSE ${OWED} END)`;

function rangeSql(from, to) {
  const w = []; const b = [];
  if (from) { w.push('o.created_at >= ?'); b.push(Number(from)); }
  if (to) { w.push('o.created_at <= ?'); b.push(Number(to)); }
  return { sql: w.length ? ` AND ${w.join(' AND ')}` : '', binds: b };
}

/** One row per stall: orders, what students paid, stall earnings, BLINTZY's share, paid out and still to pay. */
export async function moneySummary(db, { vendorIds = null, from, to } = {}) {
  await ensureMoneySchema(db);
  try { await ensureFoodCouponSchema(db); } catch { /* optional */ }
  const { sql: rs, binds } = rangeSql(from, to);
  const scopeSql = vendorIds ? ` AND o.vendor_id IN (${vendorIds.map(() => '?').join(',') || "''"})` : '';
  const rows = (await db.prepare(`
    SELECT o.vendor_id AS vendor_id, MAX(o.vendor_name) AS vendor_name,
      COUNT(*) AS orders,
      SUM(CASE WHEN o.order_status = 'collected' THEN 1 ELSE 0 END) AS collected_orders,
      SUM(o.subtotal) AS items_total,
      SUM(COALESCE(o.stall_coupon_cost,0)) AS stall_coupons,
      SUM(COALESCE(o.coins_used,0)) AS coins_used, SUM(COALESCE(o.coin_discount,0)) AS coin_value,
      SUM(CASE WHEN COALESCE(o.coins_used,0) > 0 THEN 1 ELSE 0 END) AS coin_orders,
      SUM(${COUPON_VAL}) AS coupon_value, SUM(CASE WHEN ${COUPON_VAL} > 0 THEN 1 ELSE 0 END) AS coupon_orders,
      SUM(o.platform_fee) AS fees,
      SUM(CASE WHEN o.payment_method = 'CASH_AT_COUNTER' THEN 0 ELSE o.grand_total END) AS online_collected,
      SUM(CASE WHEN o.payment_method = 'CASH_AT_COUNTER' THEN o.grand_total ELSE 0 END) AS cash_collected,
      SUM(o.grand_total - ${OWED}) AS blintzy_keeps,
      SUM(${STALL_NET}) AS stall_net
    FROM food_orders o WHERE ${COUNTED}${scopeSql}${rs} GROUP BY o.vendor_id`).bind(...(vendorIds || []), ...binds).all()).results || [];
  const known = (await db.prepare(`SELECT id, name, stall_code, counter_location, event_scope FROM food_vendors`).all()).results || [];
  // keep stalls that were removed from the vendor list but still have orders or payouts, so no money ever disappears from the books
  const have = new Set(known.map((v) => v.id));
  const orphanIds = [...new Set([...rows.map((r) => r.vendor_id), ...(await db.prepare('SELECT DISTINCT vendor_id FROM food_payouts').all()).results.map((r) => r.vendor_id)])].filter((id) => id && !have.has(id));
  const vendors = [...known, ...orphanIds.map((id) => ({ id, name: `${rows.find((r) => r.vendor_id === id)?.vendor_name || 'Removed stall'} (removed)`, stall_code: null, counter_location: null, event_scope: null }))];
  const paid = (await db.prepare(`SELECT vendor_id, SUM(amount) AS paid FROM food_payouts WHERE voided_at IS NULL GROUP BY vendor_id`).all()).results || [];
  const paidBy = Object.fromEntries(paid.map((p) => [p.vendor_id, Number(p.paid) || 0]));
  const byVendor = Object.fromEntries(rows.map((r) => [r.vendor_id, r]));
  // payouts and the "to pay" balance always use ALL time, so the balance never changes with the date filter
  const allNet = (await db.prepare(`SELECT o.vendor_id AS vendor_id, SUM(${STALL_NET}) AS net FROM food_orders o WHERE ${COUNTED} GROUP BY o.vendor_id`).all()).results || [];
  const netAll = Object.fromEntries(allNet.map((r) => [r.vendor_id, Number(r.net) || 0]));
  const allCoins = (await db.prepare(`SELECT o.vendor_id AS vendor_id, SUM(COALESCE(o.coin_discount,0)) AS cv FROM food_orders o WHERE ${COUNTED} GROUP BY o.vendor_id`).all()).results || [];
  const coinsAll = Object.fromEntries(allCoins.map((r) => [r.vendor_id, Number(r.cv) || 0]));
  const out = vendors
    .filter((v) => !vendorIds || vendorIds.includes(v.id))
    .map((v) => {
      const r = byVendor[v.id] || {};
      const balance = r2((netAll[v.id] || 0) - (paidBy[v.id] || 0));
      return {
        vendorId: v.id, name: v.name, stallCode: v.stall_code || null, place: v.counter_location || null, fest: v.event_scope === 'kreya27',
        orders: r.orders || 0, collectedOrders: r.collected_orders || 0,
        itemsTotal: r2(r.items_total), stallCoupons: r2(r.stall_coupons), platformFees: r2(r.fees),
        coinsUsed: Math.round(r.coins_used || 0), coinValue: r2(r.coin_value), coinValueAllTime: r2(coinsAll[v.id] || 0), coinOrders: r.coin_orders || 0,
        couponValue: r2(r.coupon_value), couponOrders: r.coupon_orders || 0, couponByStall: r2(r.stall_coupons), couponByBlintzy: r2((r.coupon_value || 0) - (r.stall_coupons || 0)),
        onlineCollected: r2(r.online_collected), cashCollected: r2(r.cash_collected),
        stallEarns: r2((r.items_total || 0) - (r.stall_coupons || 0)), blintzyKeeps: r2(r.blintzy_keeps),
        paidOut: r2(paidBy[v.id] || 0), balanceDue: balance,
      };
    })
    .filter((x) => x.orders > 0 || x.paidOut > 0 || x.balanceDue !== 0 || vendorIds)
    .sort((a, b) => b.balanceDue - a.balanceDue);
  const sum = (k) => r2(out.reduce((s, x) => s + x[k], 0));
  return { stalls: out, totals: { couponValue: sum('couponValue'), couponOrders: sum('couponOrders'), couponByStall: sum('couponByStall'), couponByBlintzy: sum('couponByBlintzy'), coinsUsed: sum('coinsUsed'), coinValue: sum('coinValue'), coinOrders: sum('coinOrders'), orders: sum('orders'), itemsTotal: sum('itemsTotal'), platformFees: sum('platformFees'), onlineCollected: sum('onlineCollected'), cashCollected: sum('cashCollected'), stallEarns: sum('stallEarns'), blintzyKeeps: sum('blintzyKeeps'), paidOut: sum('paidOut'), balanceDue: sum('balanceDue') } };
}

/** Order-by-order ledger for one stall (or all stalls the caller may see). */
export async function moneyLedger(db, { vendorIds = null, vendorId = null, from, to, page = 1, limit = 50 } = {}) {
  await ensureMoneySchema(db);
  try { await ensureFoodCouponSchema(db); } catch { /* optional */ }
  const ids = vendorId ? (vendorIds ? vendorIds.filter((v) => v === vendorId) : [vendorId]) : vendorIds;
  const { sql: rs, binds } = rangeSql(from, to);
  const scopeSql = ids ? ` AND o.vendor_id IN (${ids.map(() => '?').join(',') || "''"})` : '';
  const where = `${COUNTED}${scopeSql}${rs}`;
  const total = (await db.prepare(`SELECT COUNT(*) AS c FROM food_orders o WHERE ${where}`).bind(...(ids || []), ...binds).first())?.c || 0;
  const off = (Math.max(1, page) - 1) * limit;
  const rows = (await db.prepare(`
    SELECT o.id, o.order_number, o.token_number, o.vendor_id, o.vendor_name, o.payment_method, o.order_status, o.created_at,
           o.subtotal, o.discount, o.coin_discount, COALESCE(o.coins_used,0) AS coins_used, COALESCE(o.stall_coupon_cost,0) AS stall_coupon_cost,
           COALESCE(o.coupon_code, (SELECT r.code FROM food_coupon_redemptions r WHERE r.checkout_id = o.checkout_id LIMIT 1)) AS coupon_code, ${COUPON_VAL} AS coupon_value, o.platform_fee, o.grand_total,
           ${OWED} AS stall_earns, (o.grand_total - ${OWED}) AS blintzy_keeps, ${STALL_NET} AS stall_net
    FROM food_orders o WHERE ${where} ORDER BY o.created_at DESC LIMIT ? OFFSET ?`).bind(...(ids || []), ...binds, limit, off).all()).results || [];
  return { total, page, limit, orders: rows.map((o) => ({
    id: o.id, orderNumber: o.order_number, token: o.token_number, vendorId: o.vendor_id, stall: o.vendor_name, method: o.payment_method === 'CASH_AT_COUNTER' ? 'Cash at counter' : 'Online',
    status: o.order_status, at: o.created_at, items: r2(o.subtotal), stallCoupon: r2(o.stall_coupon_cost), coinsAndOffers: r2((o.discount || 0) - (o.stall_coupon_cost || 0)),
    coinsUsed: Math.round(o.coins_used || 0), coinValue: r2(o.coin_discount),
    couponCode: o.coupon_code || null, couponValue: r2(o.coupon_value), couponPaidBy: o.coupon_value > 0 ? (o.stall_coupon_cost > 0 ? 'stall' : 'BLINTZY') : null,
    fee: r2(o.platform_fee), studentPaid: r2(o.grand_total), stallEarns: r2(o.stall_earns), blintzyKeeps: r2(o.blintzy_keeps), stallNet: r2(o.stall_net),
  })) };
}

export async function listPayouts(db, { vendorIds = null, vendorId = null } = {}) {
  await ensureMoneySchema(db);
  const ids = vendorId ? (vendorIds ? vendorIds.filter((v) => v === vendorId) : [vendorId]) : vendorIds;
  const where = ids ? `WHERE p.vendor_id IN (${ids.map(() => '?').join(',') || "''"})` : '';
  const rows = (await db.prepare(`SELECT p.*, v.name AS vendor_name FROM food_payouts p LEFT JOIN food_vendors v ON v.id = p.vendor_id ${where} ORDER BY p.paid_at DESC, p.created_at DESC LIMIT 300`).bind(...(ids || [])).all()).results || [];
  return rows.map((p) => ({ id: p.id, vendorId: p.vendor_id, stall: p.vendor_name, amount: r2(p.amount), method: p.method, reference: p.reference, note: p.note, paidAt: p.paid_at, createdBy: p.created_by, voided: !!p.voided_at, voidReason: p.void_reason || null }));
}
