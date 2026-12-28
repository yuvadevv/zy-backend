// backend/worker/src/services/coinService.js
//
// BLINTZY Coins: earned by referrals, spent as a discount on food orders.
//  - students.coin_balance is the live balance, coin_ledger is the audit trail.
//  - Every credit/debit carries a unique ref_key, so retries / double webhooks can never pay twice.
//  - All amounts are whole coins. 1 coin = `coin_value_rupees` rupees (admin setting).

import { getOrSetCache, invalidateCachePrefix } from '../utils/cache.js';

export const COIN_DEFAULTS = {
  coins_enabled: true,
  coin_value_rupees: 1,        // 1 coin = Rs 1
  coin_max_percent: 50,        // a coin discount can cover at most this % of an order
  referral_reward_coins: 10,   // coins the referrer earns when a friend completes a qualifying paid order
  referral_bonus_coins: 5,     // coins the new friend earns on that same first order
  referral_min_order_amount: 1, // minimum paid order (Rs) that counts as a qualifying order
  referral_pay_on: 'signup'    // 'signup' = coins as soon as the friend joins with the code; 'order' = after their first paid order
};

const SETTING_KEYS = Object.keys(COIN_DEFAULTS);
const schemaByDb = new WeakMap();

async function runSafe(db, sql) {
  try { await db.prepare(sql).run(); } catch (e) { /* column / index already exists */ }
}

/** Idempotent schema bootstrap so a fresh / staging database self-heals (the real migration is 0020). */
export function ensureCoinSchema(db) {
  if (schemaByDb.has(db)) return schemaByDb.get(db);
  const ready = (async () => {
    try {
      await db.prepare('SELECT coin_balance, user_type FROM students LIMIT 1').first();
      await db.prepare('SELECT coins_used FROM food_orders LIMIT 1').first();
      await db.prepare('SELECT coins_used FROM food_checkouts LIMIT 1').first();
      await db.prepare('SELECT qualifying_ref FROM referrals LIMIT 1').first();
      await db.prepare('SELECT id FROM coin_ledger LIMIT 1').first();
      return true;
    } catch (_) { /* something missing: create it below */ }
    await runSafe(db, "ALTER TABLE students ADD COLUMN user_type TEXT DEFAULT 'student'");
    await runSafe(db, 'ALTER TABLE students ADD COLUMN coin_balance INTEGER NOT NULL DEFAULT 0');
    await runSafe(db, 'ALTER TABLE referrals ADD COLUMN qualifying_ref TEXT');
    await runSafe(db, 'ALTER TABLE referrals ADD COLUMN referrer_coins INTEGER DEFAULT 0');
    await runSafe(db, 'ALTER TABLE referrals ADD COLUMN referee_coins INTEGER DEFAULT 0');
    await runSafe(db, 'ALTER TABLE food_orders ADD COLUMN coins_used INTEGER NOT NULL DEFAULT 0');
    await runSafe(db, 'ALTER TABLE food_orders ADD COLUMN coin_discount REAL NOT NULL DEFAULT 0');
    await runSafe(db, 'ALTER TABLE food_checkouts ADD COLUMN coins_used INTEGER NOT NULL DEFAULT 0');
    await runSafe(db, 'ALTER TABLE food_checkouts ADD COLUMN coin_discount REAL NOT NULL DEFAULT 0');
    await runSafe(db, `CREATE TABLE IF NOT EXISTS coin_ledger (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      ref_key TEXT UNIQUE,
      note TEXT,
      created_at INTEGER NOT NULL
    )`);
    await runSafe(db, 'CREATE INDEX IF NOT EXISTS idx_coin_ledger_student ON coin_ledger(student_id, created_at DESC)');
    return true;
  })().catch((e) => { schemaByDb.delete(db); throw e; });
  schemaByDb.set(db, ready);
  return ready;
}

function toBool(v, d) {
  if (v === undefined || v === null || v === '') return d;
  return v === true || v === 'true' || v === 1 || v === '1';
}
function toNum(v, d, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(max, Math.max(min, n));
}

/** Admin-controlled coin rules (cached 15 s). */
export async function getCoinSettings(db) {
  const cached = await getOrSetCache('coins:settings', 15000, async () => {
    const out = { ...COIN_DEFAULTS };
    try {
      const ph = SETTING_KEYS.map(() => '?').join(',');
      const { results } = await db.prepare(`SELECT setting_key, setting_value FROM platform_settings WHERE setting_key IN (${ph})`).bind(...SETTING_KEYS).all();
      for (const r of results || []) {
        let v = r.setting_value;
        try { v = JSON.parse(v); } catch { /* plain string */ }
        out[r.setting_key] = v;
      }
    } catch (_) { /* defaults */ }
    return {
      coins_enabled: toBool(out.coins_enabled, true),
      coin_value_rupees: toNum(out.coin_value_rupees, 1, 0.01, 1000),
      coin_max_percent: Math.round(toNum(out.coin_max_percent, 50, 0, 100)),
      referral_reward_coins: Math.round(toNum(out.referral_reward_coins, 10, 0, 100000)),
      referral_bonus_coins: Math.round(toNum(out.referral_bonus_coins, 5, 0, 100000)),
      referral_min_order_amount: toNum(out.referral_min_order_amount, 1, 0, 100000),
      referral_pay_on: out.referral_pay_on === 'order' ? 'order' : 'signup'
    };
  });
  return cached.value;
}
export function invalidateCoinSettings() { invalidateCachePrefix('coins:'); }

export async function getCoinBalance(db, studentId) {
  const row = await db.prepare('SELECT coin_balance FROM students WHERE id = ?').bind(studentId).first();
  return Math.max(0, Number(row?.coin_balance) || 0);
}

/** Add coins. Idempotent on refKey: a second call with the same key does nothing. */
export async function creditCoins(db, studentId, amount, reason, refKey, note = null) {
  const coins = Math.floor(Number(amount) || 0);
  if (!studentId || coins <= 0) return { credited: false, reason: 'NOTHING_TO_CREDIT' };
  await ensureCoinSchema(db);
  const now = Date.now();
  const id = `cl_${crypto.randomUUID().replace(/-/g, '')}`;
  const key = refKey || id;
  const res = await db.batch([
    db.prepare(`UPDATE students SET coin_balance = coin_balance + ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM coin_ledger WHERE ref_key = ?)`)
      .bind(coins, studentId, key),
    db.prepare(`INSERT OR IGNORE INTO coin_ledger (id, student_id, delta, balance_after, reason, ref_key, note, created_at)
                SELECT ?, id, ?, coin_balance, ?, ?, ?, ? FROM students WHERE id = ?`)
      .bind(id, coins, reason, key, note, now, studentId)
  ]);
  const changed = res?.[0]?.meta?.changes ?? 0;
  return { credited: changed > 0, coins };
}

/**
 * Take coins away. Fails (ok:false) when the balance is too low, unless allowPartial, which takes what is there.
 * Idempotent on refKey.
 */
export async function debitCoins(db, studentId, amount, reason, refKey, { note = null, allowPartial = false } = {}) {
  let coins = Math.floor(Number(amount) || 0);
  if (!studentId || coins <= 0) return { ok: true, debited: 0 };
  await ensureCoinSchema(db);
  const key = refKey || `cl_${crypto.randomUUID().replace(/-/g, '')}`;
  const dup = await db.prepare('SELECT delta FROM coin_ledger WHERE ref_key = ?').bind(key).first();
  if (dup) return { ok: true, debited: Math.abs(dup.delta), duplicate: true };

  if (allowPartial) coins = Math.min(coins, await getCoinBalance(db, studentId));
  if (coins <= 0) return { ok: true, debited: 0 };

  const upd = await db.prepare('UPDATE students SET coin_balance = coin_balance - ? WHERE id = ? AND coin_balance >= ?')
    .bind(coins, studentId, coins).run();
  if (!upd.meta || upd.meta.changes !== 1) return { ok: false, code: 'INSUFFICIENT_COINS' };

  const now = Date.now();
  await db.prepare(`INSERT OR IGNORE INTO coin_ledger (id, student_id, delta, balance_after, reason, ref_key, note, created_at)
                    SELECT ?, id, ?, coin_balance, ?, ?, ?, ? FROM students WHERE id = ?`)
    .bind(`cl_${crypto.randomUUID().replace(/-/g, '')}`, -coins, reason, key, note, now, studentId).run()
    .catch((e) => console.warn('coin ledger insert failed (balance already updated):', e?.message));
  return { ok: true, debited: coins };
}

/**
 * How many coins can be spent on an order, and what that is worth.
 * Rules: coins enabled, never more than the balance, never more than coin_max_percent of the payable amount,
 * and at least Rs 1 is always left to pay online (the payment gateway cannot take Rs 0).
 */
export function computeCoinRedemption(settings, balance, payable, requestedCoins = Infinity) {
  const none = { coins: 0, discount: 0, maxCoins: 0 };
  if (!settings?.coins_enabled) return none;
  const value = Number(settings.coin_value_rupees) || 1;
  const total = Number(payable) || 0;
  if (total <= 1 || balance <= 0) return none;
  const maxDiscount = Math.min(total - 1, Math.floor((total * (settings.coin_max_percent || 0)) / 100));
  const maxCoinsByCap = Math.floor(maxDiscount / value + 1e-9); // +1e-9: 20 coins = ₹1 (0.05) must not lose a coin to float error
  const maxCoins = Math.max(0, Math.min(balance, maxCoinsByCap));
  const coins = Math.max(0, Math.min(maxCoins, Math.floor(Number(requestedCoins) >= 0 ? Number(requestedCoins) : maxCoins)));
  return { coins, discount: Math.round(coins * value * 100) / 100, maxCoins };
}

/** Give coins back for an order that was cancelled / expired before it was paid. Idempotent. */
export async function refundCoinsForOrder(db, orderId) {
  try { // an unpaid order that is cancelled / expired also gives its coupon use back
    const c = await db.prepare('SELECT checkout_id, payment_status FROM food_orders WHERE id = ?').bind(orderId).first();
    if (c && c.checkout_id && c.payment_status !== 'paid') { const { releaseCoupon } = await import('./foodCouponService.js'); await releaseCoupon(db, c.checkout_id); }
  } catch { /* coupon table may not exist yet */ }
  try {
    const o = await db.prepare('SELECT id, student_id, coins_used, payment_status FROM food_orders WHERE id = ?').bind(orderId).first();
    if (!o || !(o.coins_used > 0) || o.payment_status === 'paid') return { refunded: 0 };
    const r = await creditCoins(db, o.student_id, o.coins_used, 'order_refund', `redeem_refund:${o.id}`, 'Coins returned: order not completed');
    return { refunded: r.credited ? o.coins_used : 0 };
  } catch (e) {
    console.warn('refundCoinsForOrder failed (non-fatal):', e?.message);
    return { refunded: 0 };
  }
}

/** A late payment revived an order whose coins were already returned: take them back again (best effort). */
export async function reclaimCoinsForOrder(db, order) {
  try {
    if (!order || !(order.coins_used > 0)) return;
    const refunded = await db.prepare('SELECT 1 AS x FROM coin_ledger WHERE ref_key = ?').bind(`redeem_refund:${order.id}`).first();
    if (!refunded) return;
    await debitCoins(db, order.student_id, order.coins_used, 'order_redeem', `redeem_reclaim:${order.id}`, { allowPartial: true, note: 'Late payment accepted' });
  } catch (e) {
    console.warn('reclaimCoinsForOrder failed (non-fatal):', e?.message);
  }
}

export async function getCoinHistory(db, studentId, limit = 30) {
  const { results } = await db.prepare(
    'SELECT id, delta, balance_after, reason, note, created_at FROM coin_ledger WHERE student_id = ? ORDER BY created_at DESC LIMIT ?'
  ).bind(studentId, Math.min(100, Math.max(1, limit))).all();
  return results || [];
}
