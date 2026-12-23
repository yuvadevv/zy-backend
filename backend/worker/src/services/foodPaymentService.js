/**
 * Shared settlement logic for food payments (used by client verify-payment AND the Razorpay webhook).
 *
 * Rules:
 *  - Only orders that are not already paid are touched (idempotent; verify/webhook races are safe).
 *  - 'payment_pending'            -> paid + confirmed
 *  - 'cancelled' by our expiry job (payment_status='failed') -> try to RE-RESERVE stock, then paid + confirmed.
 *                                    If stock is gone, keep it cancelled, mark paid, flag refund required.
 *  - cancelled for any other reason -> mark paid, keep cancelled, flag refund required.
 */
export const FOOD_PAYMENT_EXPIRY_MS = 30 * 60 * 1000; // unpaid online orders expire after 30 minutes

async function reserveStock(db, items, now) {
  const reserved = [];
  for (const it of items) {
    const r = await db.prepare(`
      UPDATE food_menu_items
      SET stock = stock - ?,
          is_available = CASE WHEN (stock - ?) <= 0 THEN 0 ELSE is_available END,
          updated_at = ?
      WHERE id = ? AND stock >= ? AND is_available = 1
    `).bind(it.quantity, it.quantity, now, it.product_id, it.quantity).run();
    if (!r.meta || r.meta.changes === 0) {
      for (const done of reserved) {
        await db.prepare(`UPDATE food_menu_items SET stock = stock + ?, is_available = 1, updated_at = ? WHERE id = ?`)
          .bind(done.quantity, now, done.product_id).run();
      }
      return false;
    }
    reserved.push(it);
  }
  return true;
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
 * @returns {Promise<{orders: object[], refundRequired: boolean, alreadyPaid: boolean}>}
 */
export async function settleFoodPayment(db, target, paymentId, actor = 'payment_verified') {
  const now = Date.now();
  const rows = target.checkoutId
    ? await db.prepare(`SELECT * FROM food_orders WHERE checkout_id = ?`).bind(target.checkoutId).all()
    : await db.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(target.orderId).all();
  const orders = rows.results || [];
  const toSettle = orders.filter((o) => o.payment_status !== 'paid');
  if (toSettle.length === 0) return { orders, refundRequired: false, alreadyPaid: true };

  let refundRequired = false;
  for (const o of toSettle) {
    const wasExpired = o.order_status === 'cancelled' && o.payment_status === 'failed';
    let confirm = o.order_status === 'payment_pending';

    if (wasExpired) {
      const itemsRes = await db.prepare(`SELECT product_id, quantity FROM food_order_items WHERE order_id = ?`).bind(o.id).all();
      confirm = await reserveStock(db, itemsRes.results || [], now);
    }

    const stmts = [];
    if (confirm) {
      stmts.push(db.prepare(`
        UPDATE food_orders SET payment_status = 'paid', order_status = 'confirmed', razorpay_payment_id = ?, updated_at = ? WHERE id = ?
      `).bind(paymentId, now, o.id));
      stmts.push(historyStmt(db, o.id, o.order_status, 'confirmed', actor,
        wasExpired ? 'Payment received after expiry; stock re-reserved' : 'Online UPI Payment Confirmed', now));
    } else {
      refundRequired = true;
      stmts.push(db.prepare(`
        UPDATE food_orders SET payment_status = 'paid', razorpay_payment_id = ?, updated_at = ? WHERE id = ?
      `).bind(paymentId, now, o.id));
      stmts.push(historyStmt(db, o.id, o.order_status, o.order_status, actor,
        'REFUND REQUIRED: payment received but order is cancelled / out of stock', now));
    }
    await db.batch(stmts);
  }

  if (target.checkoutId) {
    await db.prepare(`UPDATE food_checkouts SET payment_status = 'paid', razorpay_payment_id = ?, updated_at = ? WHERE id = ?`)
      .bind(paymentId, now, target.checkoutId).run();
  }

  const fresh = target.checkoutId
    ? await db.prepare(`SELECT * FROM food_orders WHERE checkout_id = ?`).bind(target.checkoutId).all()
    : await db.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(target.orderId).all();
  return { orders: fresh.results || [], refundRequired, alreadyPaid: false };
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
      db.prepare(`UPDATE food_menu_items SET stock = stock + ?, is_available = 1, updated_at = ? WHERE id = ?`).bind(it.quantity, now, it.product_id));
    stmts.push(db.prepare(`UPDATE food_orders SET payment_status = 'failed', order_status = 'cancelled', updated_at = ? WHERE id = ?`).bind(now, o.id));
    await db.batch(stmts).catch(() => {});
  }
}
