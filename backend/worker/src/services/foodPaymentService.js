/**
 * Shared settlement logic for food payments (used by client verify-payment AND the Razorpay webhook).
 *
 * BLINTZY has NO refund system for food: money that was paid is always honoured.
 *  - Only orders that are not already paid are touched (idempotent; verify/webhook races are safe).
 *  - 'payment_pending'                 -> paid + confirmed
 *  - 'cancelled' while still unpaid    -> payment wins: order is revived as paid + confirmed
 *                                         (stock is re-reserved when available, otherwise the counter simply
 *                                          prepares it from what it has; stock never goes below 0).
 */
import { refundCoinsForOrder, reclaimCoinsForOrder } from './coinService.js';
import { processOrderReferralQualification } from './referralService.js';
import { PaymentProvider, foodPaymentEnv } from './paymentProvider.js';

export const FOOD_PAYMENT_EXPIRY_MS = 30 * 60 * 1000; // unpaid online orders expire after 30 minutes
export const FOOD_CASH_EXPIRY_MS = 90 * 60 * 1000; // a cash reservation waits longer: fest queues are long and the student walks to the stall

/** Best-effort stock reservation: takes what is available, never goes below 0. Returns true if fully reserved. */
async function reserveStock(db, items, now) {
  let full = true;
  for (const it of items) {
    const r = await db.prepare(`
      UPDATE food_menu_items
      SET stock = stock - ?,
          is_available = CASE WHEN (stock - ?) <= 0 THEN 0 ELSE is_available END,
          updated_at = ?
      WHERE id = ? AND stock >= ?
    `).bind(it.quantity, it.quantity, now, it.product_id, it.quantity).run();
    if (!r.meta || r.meta.changes === 0) {
      full = false;
      await db.prepare(`UPDATE food_menu_items SET stock = 0, is_available = 0, updated_at = ? WHERE id = ? AND stock > 0`)
        .bind(now, it.product_id).run();
    }
  }
  return full;
}

function historyStmt(db, orderId, from, to, actor, reason, now) {
  return db.prepare(`
    INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
    VALUES (?, ?, ?, ?, 'system', ?, ?, ?)
  `).bind(`fsh_${crypto.randomUUID().replace(/-/g, '')}`, orderId, from, to, actor, reason, now);
}

/**
 * @param {object} db
 * @param {{checkoutId?: string, orderId?: string}} target
 * @param {string} paymentId
 * @param {string} actor  e.g. 'payment_verified' | 'razorpay_webhook'
 * @returns {Promise<{orders: object[], alreadyPaid: boolean}>}
 */
export async function settleFoodPayment(db, target, paymentId, actor = 'payment_verified') {
  const now = Date.now();
  const rows = target.checkoutId
    ? await db.prepare(`SELECT * FROM food_orders WHERE checkout_id = ?`).bind(target.checkoutId).all()
    : await db.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(target.orderId).all();
  const orders = rows.results || [];
  const toSettle = orders.filter((o) => o.payment_status !== 'paid');
  if (toSettle.length === 0) return { orders, alreadyPaid: true };

  for (const o of toSettle) {
    const revived = o.order_status === 'cancelled';
    let note = 'Online UPI Payment Confirmed';
    if (revived) {
      await reclaimCoinsForOrder(db, o);
      const itemsRes = await db.prepare(`SELECT product_id, quantity FROM food_order_items WHERE order_id = ?`).bind(o.id).all();
      const full = await reserveStock(db, itemsRes.results || [], now);
      note = full
        ? 'Payment received after cancellation/expiry; order restored and stock re-reserved'
        : 'Payment received after cancellation/expiry; order restored (stock was low, counter to prepare from available stock)';
    }
    await db.batch([
      db.prepare(`
        UPDATE food_orders SET payment_status = 'paid', order_status = 'confirmed', cancelled_at = NULL, razorpay_payment_id = ?, updated_at = ? WHERE id = ?
      `).bind(paymentId, now, o.id),
      historyStmt(db, o.id, o.order_status, 'confirmed', actor, note, now),
    ]);
  }

  if (target.checkoutId) {
    await db.prepare(`UPDATE food_checkouts SET payment_status = 'paid', razorpay_payment_id = ?, updated_at = ? WHERE id = ?`)
      .bind(paymentId, now, target.checkoutId).run();
  }

  const fresh = target.checkoutId
    ? await db.prepare(`SELECT * FROM food_orders WHERE checkout_id = ?`).bind(target.checkoutId).all()
    : await db.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(target.orderId).all();

  // Referral: the friend's first paid order qualifies the referral and pays out coins (never blocks the payment)
  try {
    const paid = (fresh.results || []).filter((x) => x.payment_status === 'paid');
    if (paid.length) {
      const amount = paid.reduce((n, x) => n + (Number(x.grand_total) || 0), 0);
      await processOrderReferralQualification(db, paid[0].student_id, target.checkoutId || target.orderId, amount, { kind: 'food' });
    }
  } catch (e) { console.warn('Food referral qualification skipped:', e?.message); }
  return { orders: fresh.results || [], alreadyPaid: false };
}

/**
 * Safety net for payments the browser never reported (app closed after the UPI app, no webhook set up, flaky network).
 * For unpaid online orders (still pending, or just expired) asks Razorpay whether the gateway order was actually paid,
 * and settles it when a captured payment covers the full amount. Never throws; returns how many checkouts it settled.
 */
let lastGlobalReconcile = 0;
export async function reconcileFoodPayments(env, { studentId = null, limit = 6, minGapMs = 0 } = {}) {
  let settled = 0;
  if (minGapMs && Date.now() - lastGlobalReconcile < minGapMs) return 0; // menu/admin views call this often: once a minute is enough
  if (minGapMs) lastGlobalReconcile = Date.now();
  try {
    const db = env.DB;
    const since = Date.now() - 48 * 3600 * 1000;
    const rows = (await db.prepare(`
      SELECT id, checkout_id, razorpay_order_id, grand_total FROM food_orders
      WHERE payment_method = 'ONLINE_UPI' AND payment_status IN ('pending','failed') AND razorpay_order_id IS NOT NULL AND razorpay_order_id != ''
        AND order_status IN ('payment_pending','cancelled') AND created_at > ? ${studentId ? 'AND student_id = ?' : ''}
      ORDER BY created_at DESC LIMIT 40
    `).bind(...(studentId ? [since, studentId] : [since])).all()).results || [];
    const groups = new Map();
    for (const r of rows) { if (!groups.has(r.razorpay_order_id)) groups.set(r.razorpay_order_id, r); }
    if (!groups.size) return 0;
    const provider = new PaymentProvider(await foodPaymentEnv(env));
    for (const [gwOrderId, r] of [...groups].slice(0, limit)) {
      try {
        const pays = await provider.fetchOrderPayments(gwOrderId);
        const ok = pays.find((p) => p.status === 'captured');
        if (!ok) continue;
        const expected = r.checkout_id
          ? Number((await db.prepare('SELECT grand_total FROM food_checkouts WHERE id = ?').bind(r.checkout_id).first())?.grand_total)
          : Number(r.grand_total);
        if (!(expected > 0) || Number(ok.amount) < Math.round(expected * 100)) continue; // partial / different amount: leave it for a person
        const res = await settleFoodPayment(db, r.checkout_id ? { checkoutId: r.checkout_id } : { orderId: r.id }, ok.id, 'gateway_reconcile');
        if (!res.alreadyPaid) settled++;
      } catch (e) { console.warn('Payment reconcile skipped for', gwOrderId, e?.message); }
    }
  } catch (e) { console.warn('Payment reconcile failed:', e?.message); }
  return settled;
}

/** Cancel unpaid orders of ONE student for a given gateway order id and restore stock. */
export async function cancelFailedPaymentForStudent(db, studentId, providerOrderId) {
  const now = Date.now();
  const pending = await db.prepare(`
    SELECT id FROM food_orders
    WHERE razorpay_order_id = ? AND student_id = ? AND payment_status = 'pending' AND order_status = 'payment_pending'
  `).bind(providerOrderId, studentId).all();
  for (const o of pending.results || []) {
    const items = await db.prepare(`SELECT product_id, quantity FROM food_order_items WHERE order_id = ?`).bind(o.id).all();
    const stmts = (items.results || []).map((it) =>
      db.prepare(`UPDATE food_menu_items SET stock = stock + ?, is_available = CASE WHEN stock <= 0 THEN 1 ELSE is_available END, updated_at = ? WHERE id = ?`).bind(it.quantity, now, it.product_id));
    stmts.push(db.prepare(`UPDATE food_orders SET payment_status = 'failed', order_status = 'cancelled', updated_at = ? WHERE id = ?`).bind(now, o.id));
    await db.batch(stmts).catch(() => {});
    await refundCoinsForOrder(db, o.id);
  }
}

async function restoreStock(db, orderId, now) {
  const items = await db.prepare(`SELECT product_id, quantity FROM food_order_items WHERE order_id = ?`).bind(orderId).all();
  for (const it of items.results || []) {
    await db.prepare(`UPDATE food_menu_items SET stock = stock + ?, is_available = CASE WHEN stock <= 0 THEN 1 ELSE is_available END, updated_at = ? WHERE id = ?`)
      .bind(it.quantity, now, it.product_id).run();
  }
}

/**
 * Cancels unpaid online orders that were never paid within the expiry window and gives their stock back.
 * Safe to call from anywhere (cron, order creation, menu listing): each order is "claimed" with a conditional
 * UPDATE first, so concurrent callers can never restore the same stock twice.
 */
export async function expireStalePendingFoodOrders(db, { limit = 50 } = {}) {
  const now = Date.now();
  const stale = await db.prepare(`
    SELECT id FROM food_orders WHERE order_status = 'payment_pending'
      AND created_at < CASE WHEN payment_method = 'CASH_AT_COUNTER' THEN ? ELSE ? END LIMIT ?
  `).bind(now - FOOD_CASH_EXPIRY_MS, now - FOOD_PAYMENT_EXPIRY_MS, limit).all();
  let expired = 0;
  for (const o of stale.results || []) {
    const claim = await db.prepare(`
      UPDATE food_orders SET payment_status = 'failed', order_status = 'cancelled', cancelled_at = ?, updated_at = ?
      WHERE id = ? AND order_status = 'payment_pending'
    `).bind(now, now, o.id).run();
    if (!claim.meta || claim.meta.changes !== 1) continue; // someone else paid / expired it
    await restoreStock(db, o.id, now);
    await historyStmt(db, o.id, 'payment_pending', 'cancelled', 'expiry_job', 'Payment not completed in time', now).run().catch(() => {});
    await refundCoinsForOrder(db, o.id);
    expired++;
  }
  return { expired };
}

/**
 * Student cancels their own order. No refunds exist, so ONLY unpaid orders can be cancelled, and only before the kitchen starts:
 *   payment_pending (online, not paid)  -> cancelled
 *   confirmed + CASH_AT_COUNTER (unpaid) -> cancelled
 * Anything paid online, preparing, ready, collected or already cancelled -> refused.
 * @returns {{ok:boolean, code?:string, message?:string, order?:object}}
 */
export async function cancelFoodOrderByStudent(db, studentId, orderRef) {
  const now = Date.now();
  const order = await db.prepare(`
    SELECT * FROM food_orders WHERE (id = ? OR order_number = ?) AND student_id = ?
  `).bind(orderRef, orderRef, studentId).first();
  if (!order) return { ok: false, code: 'NOT_FOUND', message: 'Order not found.' };

  if (order.order_status === 'cancelled') return { ok: false, code: 'ALREADY_CANCELLED', message: 'This order is already cancelled.' };
  if (order.payment_status === 'paid') {
    return { ok: false, code: 'PAID_ORDER', message: 'Paid orders cannot be cancelled. Please collect your order at the counter.' };
  }
  if (!['payment_pending', 'confirmed'].includes(order.order_status)) {
    return { ok: false, code: 'TOO_LATE', message: 'The kitchen has already started this order, so it can no longer be cancelled.' };
  }

  const claim = await db.prepare(`
    UPDATE food_orders
    SET order_status = 'cancelled', cancelled_at = ?, updated_at = ?,
        payment_status = CASE WHEN payment_status = 'pending' THEN 'failed' ELSE payment_status END
    WHERE id = ? AND student_id = ? AND order_status IN ('payment_pending', 'confirmed') AND payment_status != 'paid'
  `).bind(now, now, order.id, studentId).run();
  if (!claim.meta || claim.meta.changes !== 1) {
    return { ok: false, code: 'TOO_LATE', message: 'The order status just changed, so it can no longer be cancelled.' };
  }

  await restoreStock(db, order.id, now);
  await refundCoinsForOrder(db, order.id);
  await historyStmt(db, order.id, order.order_status, 'cancelled', studentId, 'Cancelled by student', now).run().catch(() => {});

  const fresh = await db.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(order.id).first();
  return { ok: true, order: fresh };
}
