import crypto from 'node:crypto';

export async function submitFoodUtrPayment(db, { studentId, orderId, utr, screenshotUrl }) {
  const cleanUtr = String(utr || '').trim().toUpperCase();
  if (!cleanUtr || cleanUtr.length < 6) {
    throw Object.assign(new Error('Valid UTR is required'), { status: 400, code: 'BAD_REQUEST' });
  }
  const order = await db
    .prepare('SELECT id, student_id, grand_total, payment_status FROM food_orders WHERE id = ? AND student_id = ? LIMIT 1')
    .bind(orderId, studentId)
    .first();
  if (!order) {
    throw Object.assign(new Error('Food order not found'), { status: 404, code: 'NOT_FOUND' });
  }
  if (order.payment_status === 'paid') {
    throw Object.assign(new Error('Order is already paid'), { status: 409, code: 'CONFLICT' });
  }
  const dup = await db.prepare('SELECT id FROM food_upi_payments WHERE utr = ? LIMIT 1').bind(cleanUtr).first();
  if (dup) {
    throw Object.assign(new Error('Duplicate UTR: already submitted'), { status: 409, code: 'DUPLICATE_UTR' });
  }

  const now = Date.now();
  const id = `fup_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  await db
    .prepare(
      `INSERT INTO food_upi_payments (id, order_id, student_id, amount_inr, utr, screenshot_url, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING_VERIFICATION', ?, ?)`
    )
    .bind(id, orderId, studentId, Number(order.grand_total || 0), cleanUtr, screenshotUrl || null, now, now)
    .run();

  await db
    .prepare("UPDATE food_orders SET payment_status = 'PENDING_VERIFICATION', updated_at = ? WHERE id = ?")
    .bind(now, orderId)
    .run();

  return db.prepare('SELECT * FROM food_upi_payments WHERE id = ? LIMIT 1').bind(id).first();
}

export async function listFoodUtrPayments(db, status = 'PENDING_VERIFICATION') {
  const { results } = await db
    .prepare('SELECT * FROM food_upi_payments WHERE status = ? ORDER BY created_at DESC')
    .bind(status)
    .all();
  return results || [];
}

export async function reviewFoodUtrPayment(db, { paymentId, decision, reason, adminId = 'admin' }) {
  const payment = await db.prepare('SELECT * FROM food_upi_payments WHERE id = ? LIMIT 1').bind(paymentId).first();
  if (!payment) {
    throw Object.assign(new Error('Food UPI payment not found'), { status: 404, code: 'NOT_FOUND' });
  }
  if (payment.status !== 'PENDING_VERIFICATION') {
    return { payment, idempotent: true };
  }

  const now = Date.now();
  if (decision === 'APPROVE') {
    await db
      .prepare("UPDATE food_upi_payments SET status = 'APPROVED', verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?")
      .bind(adminId, now, now, paymentId)
      .run();
    await db
      .prepare("UPDATE food_orders SET payment_status = 'paid', order_status = 'confirmed', updated_at = ? WHERE id = ?")
      .bind(now, payment.order_id)
      .run();
  } else if (decision === 'REJECT') {
    await db
      .prepare("UPDATE food_upi_payments SET status = 'REJECTED', verified_by = ?, verified_at = ?, rejection_reason = ?, updated_at = ? WHERE id = ?")
      .bind(adminId, now, reason || 'UTR verification failed', now, paymentId)
      .run();
    await db
      .prepare("UPDATE food_orders SET payment_status = 'failed', order_status = 'cancelled', updated_at = ? WHERE id = ?")
      .bind(now, payment.order_id)
      .run();
  } else {
    throw Object.assign(new Error('Invalid decision'), { status: 400, code: 'BAD_REQUEST' });
  }

  const updated = await db.prepare('SELECT * FROM food_upi_payments WHERE id = ? LIMIT 1').bind(paymentId).first();
  return { payment: updated, idempotent: false };
}
