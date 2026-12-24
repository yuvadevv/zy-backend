import crypto from 'node:crypto';

/**
 * KREYA'27 D1-Backed Service & Repository Layer
 * Targets the 9 dedicated kreya_* tables from 0017_kreya_event.sql.
 */

function mapEvent(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    isActive: Boolean(row.is_active),
    policies: row.policies_json ? JSON.parse(row.policies_json) : {}
  };
}

function mapStall(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    vendorId: row.vendor_id,
    name: row.name,
    category: row.category,
    description: row.description,
    status: row.status,
    approvalStatus: row.approval_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapMenuItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    stallId: row.stall_id,
    name: row.name,
    description: row.description,
    price: row.price,
    stock: row.stock,
    isAvailable: Boolean(row.is_available)
  };
}

function mapOrder(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    studentId: row.student_id,
    stallId: row.stall_id,
    total: row.total,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    orderStatus: row.order_status,
    razorpayOrderId: row.razorpay_order_id || null,
    razorpayPaymentId: row.razorpay_payment_id || null,
    ticketCode: row.ticket_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function getEventLifecycleStatus(event, now = Date.now()) {
  if (!event || !event.isActive) return 'closed';
  if (now < event.startsAt) return 'upcoming';
  if (now > event.endsAt) return 'completed';
  return 'open';
}

export async function getKreyaEvent(db) {
  const row = await db.prepare('SELECT * FROM kreya_events ORDER BY created_at DESC LIMIT 1').first();
  return mapEvent(row);
}

export async function listApprovedStalls(db, { category } = {}) {
  const sql = category
    ? "SELECT * FROM kreya_stalls WHERE approval_status = 'approved' AND status = 'active' AND category = ? ORDER BY name ASC"
    : "SELECT * FROM kreya_stalls WHERE approval_status = 'approved' AND status = 'active' ORDER BY name ASC";
  const stmt = category ? db.prepare(sql).bind(category) : db.prepare(sql);
  const { results } = await stmt.all();
  return (results || []).map(mapStall);
}

export async function getStallById(db, stallId) {
  const row = await db.prepare('SELECT * FROM kreya_stalls WHERE id = ? LIMIT 1').bind(stallId).first();
  return mapStall(row);
}

export async function getStallMenu(db, stallId) {
  const { results } = await db.prepare('SELECT * FROM kreya_menu_items WHERE stall_id = ? ORDER BY name ASC').bind(stallId).all();
  return (results || []).map(mapMenuItem);
}

export async function emitKreyaNotification(db, { dedupeKey, recipientId, type, payload }) {
  const id = `kn_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const now = Date.now();
  const res = await db
    .prepare(
      'INSERT OR IGNORE INTO kreya_notifications (id, dedupe_key, recipient_id, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind(id, dedupeKey || null, recipientId, type, JSON.stringify(payload || {}), now)
    .run();
  return { sent: (res?.meta?.changes ?? 0) > 0, deduplicated: (res?.meta?.changes ?? 0) === 0 };
}

export async function createKreyaOrder(db, { studentId, stallId, items, paymentMethod, idempotencyKey }) {
  const event = await getKreyaEvent(db);
  if (getEventLifecycleStatus(event) !== 'open') {
    throw Object.assign(new Error('KREYA event ordering is currently closed'), { status: 403, code: 'EVENT_CLOSED' });
  }

  if (idempotencyKey) {
    const existing = await db.prepare('SELECT * FROM kreya_orders WHERE idempotency_key = ? LIMIT 1').bind(idempotencyKey).first();
    if (existing) {
      return { order: mapOrder(existing), idempotent: true };
    }
  }

  const stall = await getStallById(db, stallId);
  if (!stall || stall.approvalStatus !== 'approved' || stall.status !== 'active') {
    throw Object.assign(new Error('Stall not available'), { status: 404, code: 'NOT_FOUND' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw Object.assign(new Error('Items required'), { status: 400, code: 'BAD_REQUEST' });
  }

  let total = 0;
  const resolvedItems = [];
  for (const reqItem of items) {
    const qty = Number(reqItem.quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      throw Object.assign(new Error('Invalid quantity'), { status: 400, code: 'BAD_REQUEST' });
    }
    const menuRow = await db.prepare('SELECT * FROM kreya_menu_items WHERE id = ? LIMIT 1').bind(reqItem.itemId).first();
    const menu = mapMenuItem(menuRow);
    if (!menu || menu.stallId !== stallId || !menu.isAvailable) {
      throw Object.assign(new Error('Menu item unavailable'), { status: 400, code: 'BAD_REQUEST' });
    }
    if (menu.stock < qty) {
      throw Object.assign(new Error('Insufficient stock'), { status: 409, code: 'CONFLICT' });
    }
    const lineTotal = menu.price * qty;
    total += lineTotal;
    resolvedItems.push({ itemId: menu.id, name: menu.name, unitPrice: menu.price, quantity: qty, lineTotal });
  }

  // Conditional atomic stock deduction with rollback if any item fails
  const deducted = [];
  try {
    for (const r of resolvedItems) {
      const upd = await db
        .prepare('UPDATE kreya_menu_items SET stock = stock - ?, updated_at = ? WHERE id = ? AND stock >= ?')
        .bind(r.quantity, Date.now(), r.itemId, r.quantity)
        .run();
      if ((upd?.meta?.changes ?? 0) === 0) {
        throw Object.assign(new Error('Insufficient stock'), { status: 409, code: 'CONFLICT' });
      }
      deducted.push(r);
    }

    const now = Date.now();
    const orderId = `ko_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const ticketCode = `KRY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const method = paymentMethod || 'CASH_AT_COUNTER';
    const paymentStatus = method === 'ONLINE_UPI' ? 'pending' : 'pending_cash';
    const ticketStatus = method === 'ONLINE_UPI' ? 'pending_payment' : 'active';

    await db
      .prepare(
        `INSERT INTO kreya_orders
          (id, event_id, student_id, stall_id, total, payment_method, payment_status, order_status, ticket_code, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'placed', ?, ?, ?, ?)`
      )
      .bind(orderId, event.id, studentId, stallId, total, method, paymentStatus, ticketCode, idempotencyKey || null, now, now)
      .run();

    for (const r of resolvedItems) {
      const oiId = `koi_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      await db
        .prepare(
          'INSERT INTO kreya_order_items (id, order_id, item_id, name, unit_price, quantity, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(oiId, orderId, r.itemId, r.name, r.unitPrice, r.quantity, r.lineTotal)
        .run();
    }

    await db
      .prepare('INSERT INTO kreya_tickets (ticket_code, order_id, stall_id, student_id, status) VALUES (?, ?, ?, ?, ?)')
      .bind(ticketCode, orderId, stallId, studentId, ticketStatus)
      .run();

    await emitKreyaNotification(db, {
      dedupeKey: `order_placed:${orderId}`,
      recipientId: studentId,
      type: 'ORDER_PLACED',
      payload: { orderId, stallId, total }
    });

    const created = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(orderId).first();
    return { order: mapOrder(created), idempotent: false };
  } catch (err) {
    for (const d of deducted) {
      await db
        .prepare('UPDATE kreya_menu_items SET stock = stock + ?, updated_at = ? WHERE id = ?')
        .bind(d.quantity, Date.now(), d.itemId)
        .run()
        .catch(() => {});
    }
    throw err;
  }
}

export async function listStudentOrders(db, studentId) {
  const { results } = await db
    .prepare('SELECT * FROM kreya_orders WHERE student_id = ? ORDER BY created_at DESC')
    .bind(studentId)
    .all();
  return (results || []).map(mapOrder);
}

export async function getStudentOrder(db, studentId, orderId) {
  const row = await db
    .prepare('SELECT * FROM kreya_orders WHERE id = ? AND student_id = ? LIMIT 1')
    .bind(orderId, studentId)
    .first();
  return mapOrder(row);
}

export async function listVendorOrders(db, stallId) {
  const { results } = await db
    .prepare('SELECT * FROM kreya_orders WHERE stall_id = ? ORDER BY created_at DESC')
    .bind(stallId)
    .all();
  return (results || []).map(mapOrder);
}

export async function updateVendorOrderStatus(db, stallId, orderId, nextStatus) {
  const now = Date.now();
  const res = await db
    .prepare('UPDATE kreya_orders SET order_status = ?, updated_at = ? WHERE id = ? AND stall_id = ?')
    .bind(nextStatus, now, orderId, stallId)
    .run();
  if ((res?.meta?.changes ?? 0) === 0) return null;
  const row = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(orderId).first();
  return mapOrder(row);
}

export async function addVendorMenuItem(db, stallId, data) {
  const id = `km_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const now = Date.now();
  await db
    .prepare(
      'INSERT INTO kreya_menu_items (id, stall_id, name, description, price, stock, is_available, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
    )
    .bind(id, stallId, data.name, data.description || null, Number(data.price), Number(data.stock ?? 0), now, now)
    .run();
  const row = await db.prepare('SELECT * FROM kreya_menu_items WHERE id = ? LIMIT 1').bind(id).first();
  return mapMenuItem(row);
}

export async function updateVendorMenuItem(db, stallId, itemId, patch) {
  const existing = await db.prepare('SELECT * FROM kreya_menu_items WHERE id = ? AND stall_id = ? LIMIT 1').bind(itemId, stallId).first();
  if (!existing) return null;
  const price = patch.price !== undefined ? Number(patch.price) : existing.price;
  const stock = patch.stock !== undefined ? Number(patch.stock) : existing.stock;
  const isAvailable = patch.isAvailable !== undefined ? (patch.isAvailable ? 1 : 0) : existing.is_available;
  await db
    .prepare('UPDATE kreya_menu_items SET price = ?, stock = ?, is_available = ?, updated_at = ? WHERE id = ? AND stall_id = ?')
    .bind(price, stock, isAvailable, Date.now(), itemId, stallId)
    .run();
  const row = await db.prepare('SELECT * FROM kreya_menu_items WHERE id = ? LIMIT 1').bind(itemId).first();
  return mapMenuItem(row);
}

export async function redeemVendorTicket(db, stallId, ticketCode, staffId = 'vendor') {
  const ticket = await db
    .prepare('SELECT * FROM kreya_tickets WHERE ticket_code = ? AND stall_id = ? LIMIT 1')
    .bind(ticketCode, stallId)
    .first();
  if (!ticket) {
    throw Object.assign(new Error('Ticket not found for this stall'), { status: 404, code: 'NOT_FOUND' });
  }
  const order = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(ticket.order_id).first();
  if (!order || (order.payment_status !== 'paid' && order.payment_status !== 'pending_cash')) {
    throw Object.assign(new Error('Order payment is not valid for redemption'), { status: 409, code: 'PAYMENT_REQUIRED' });
  }
  const now = Date.now();
  const upd = await db
    .prepare("UPDATE kreya_tickets SET status = 'redeemed', redeemed_at = ?, redeemed_by = ? WHERE ticket_code = ? AND stall_id = ? AND status = 'active'")
    .bind(now, staffId, ticketCode, stallId)
    .run();
  if ((upd?.meta?.changes ?? 0) === 0) {
    throw Object.assign(new Error('Ticket already redeemed or inactive'), { status: 409, code: 'CONFLICT' });
  }
  await db
    .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, staffId, 'REDEEM_TICKET', ticketCode, JSON.stringify({ stallId }), now)
    .run();
  return { ticketCode, orderId: ticket.order_id, stallId, status: 'redeemed', redeemedAt: now, redeemedBy: staffId };
}

export async function getAdminOverview(db) {
  const event = await getKreyaEvent(db);
  const stallsRow = await db.prepare('SELECT COUNT(*) as cnt FROM kreya_stalls').first();
  const ordersRow = await db.prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(total), 0) as rev FROM kreya_orders').first();
  const ticketsRow = await db.prepare("SELECT COUNT(*) as cnt FROM kreya_tickets WHERE status = 'redeemed'").first();
  return {
    event,
    totalStalls: stallsRow?.cnt ?? 0,
    totalOrders: ordersRow?.cnt ?? 0,
    totalRevenue: ordersRow?.rev ?? 0,
    redeemedTickets: ticketsRow?.cnt ?? 0
  };
}

export async function listAllStallsAdmin(db) {
  const { results } = await db.prepare('SELECT * FROM kreya_stalls ORDER BY created_at DESC').all();
  return (results || []).map(mapStall);
}

export async function approveStallAdmin(db, stallId, adminId) {
  const now = Date.now();
  const res = await db
    .prepare("UPDATE kreya_stalls SET approval_status = 'approved', status = 'active', updated_at = ? WHERE id = ?")
    .bind(now, stallId)
    .run();
  if ((res?.meta?.changes ?? 0) === 0) return null;
  await db.prepare('DELETE FROM kreya_vendor_sessions WHERE stall_id = ?').bind(stallId).run();
  await db
    .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, adminId, 'APPROVE_STALL', stallId, '{}', now)
    .run();
  return getStallById(db, stallId);
}

export async function updateStallStatusAdmin(db, stallId, status, adminId) {
  const now = Date.now();
  const res = await db
    .prepare('UPDATE kreya_stalls SET status = ?, updated_at = ? WHERE id = ?')
    .bind(status, now, stallId)
    .run();
  if ((res?.meta?.changes ?? 0) === 0) return null;
  await db.prepare('DELETE FROM kreya_vendor_sessions WHERE stall_id = ?').bind(stallId).run();
  await db
    .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, adminId, 'UPDATE_STALL_STATUS', stallId, JSON.stringify({ status }), now)
    .run();
  return getStallById(db, stallId);
}

export async function verifyKreyaPayment(db, { orderId, razorpayOrderId, razorpayPaymentId, signature, secret, amountPaise }) {
  if (!secret) {
    throw Object.assign(new Error('Payment secret not configured'), { status: 500, code: 'CONFIG_ERROR' });
  }
  const order = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(orderId).first();
  if (!order) {
    throw Object.assign(new Error('Order not found'), { status: 404, code: 'NOT_FOUND' });
  }
  if (amountPaise !== undefined && Number(amountPaise) !== Math.round(order.total * 100)) {
    throw Object.assign(new Error('Payment amount mismatch'), { status: 400, code: 'AMOUNT_MISMATCH' });
  }
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  if (signature !== expected) {
    throw Object.assign(new Error('Invalid payment signature'), { status: 400, code: 'INVALID_SIGNATURE' });
  }

  const now = Date.now();
  await db
    .prepare(
      "UPDATE kreya_orders SET payment_status = 'paid', razorpay_order_id = ?, razorpay_payment_id = ?, updated_at = ? WHERE id = ?"
    )
    .bind(razorpayOrderId, razorpayPaymentId, now, orderId)
    .run();
  await db
    .prepare("UPDATE kreya_tickets SET status = 'active' WHERE order_id = ? AND status = 'pending_payment'")
    .bind(orderId)
    .run();
  await db
    .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, order.student_id, 'PAYMENT_VERIFIED', orderId, JSON.stringify({ razorpayPaymentId }), now)
    .run();
  await emitKreyaNotification(db, {
    dedupeKey: `payment_confirmed:${orderId}`,
    recipientId: order.student_id,
    type: 'PAYMENT_CONFIRMED',
    payload: { orderId, ticketCode: order.ticket_code }
  });

  const updated = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(orderId).first();
  const ticket = await db.prepare('SELECT * FROM kreya_tickets WHERE order_id = ? LIMIT 1').bind(orderId).first();
  return { order: mapOrder(updated), ticket };
}

export async function processKreyaWebhook(db, { eventId, eventType, orderId, razorpayOrderId, razorpayPaymentId, amountPaise, signature, rawBody, secret }) {
  if (!secret) {
    throw Object.assign(new Error('Webhook secret not configured'), { status: 500, code: 'CONFIG_ERROR' });
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody || '').digest('hex');
  if (signature !== expected) {
    throw Object.assign(new Error('Invalid webhook signature'), { status: 400, code: 'INVALID_SIGNATURE' });
  }

  const now = Date.now();
  if (eventId) {
    const ins = await db
      .prepare('INSERT OR IGNORE INTO kreya_webhook_events (event_id, event_type, order_id, processed_at) VALUES (?, ?, ?, ?)')
      .bind(eventId, eventType || 'unknown', orderId || null, now)
      .run();
    if ((ins?.meta?.changes ?? 0) === 0) {
      return { processed: false, duplicate: true };
    }
  }

  const order = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(orderId).first();
  if (!order) return { processed: false, duplicate: false };

  if (eventType === 'payment.captured') {
    if (amountPaise !== undefined && Number(amountPaise) !== Math.round(order.total * 100)) {
      throw Object.assign(new Error('Payment amount mismatch'), { status: 400, code: 'AMOUNT_MISMATCH' });
    }
    await db
      .prepare(
        "UPDATE kreya_orders SET payment_status = 'paid', razorpay_order_id = COALESCE(?, razorpay_order_id), razorpay_payment_id = COALESCE(?, razorpay_payment_id), updated_at = ? WHERE id = ?"
      )
      .bind(razorpayOrderId || null, razorpayPaymentId || null, now, orderId)
      .run();
    await db
      .prepare("UPDATE kreya_tickets SET status = 'active' WHERE order_id = ? AND status = 'pending_payment'")
      .bind(orderId)
      .run();
    await emitKreyaNotification(db, {
      dedupeKey: `payment_confirmed:${orderId}`,
      recipientId: order.student_id,
      type: 'PAYMENT_CONFIRMED',
      payload: { orderId, ticketCode: order.ticket_code }
    });
  } else if (eventType === 'payment.failed') {
    if (order.payment_status !== 'paid' && order.order_status !== 'cancelled') {
      await db
        .prepare("UPDATE kreya_orders SET payment_status = 'failed', order_status = 'cancelled', updated_at = ? WHERE id = ?")
        .bind(now, orderId)
        .run();
      await db
        .prepare("UPDATE kreya_tickets SET status = 'cancelled' WHERE order_id = ?")
        .bind(orderId)
        .run();
      const { results: items } = await db
        .prepare('SELECT item_id, quantity FROM kreya_order_items WHERE order_id = ?')
        .bind(orderId)
        .all();
      for (const item of items || []) {
        await db
          .prepare('UPDATE kreya_menu_items SET stock = stock + ?, updated_at = ? WHERE id = ?')
          .bind(item.quantity, now, item.item_id)
          .run();
      }
    }
  }

  const updated = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? LIMIT 1').bind(orderId).first();
  return { processed: true, duplicate: false, order: mapOrder(updated) };
}

export async function expireUnpaidKreyaOrders(db, { maxAgeMs = 15 * 60_000, now = Date.now() } = {}) {
  const cutoff = now - maxAgeMs;
  const { results: stale } = await db
    .prepare("SELECT id FROM kreya_orders WHERE payment_method = 'ONLINE_UPI' AND payment_status = 'pending' AND created_at <= ?")
    .bind(cutoff)
    .all();
  const expiredIds = [];
  for (const row of stale || []) {
    const upd = await db
      .prepare("UPDATE kreya_orders SET payment_status = 'expired', order_status = 'expired', updated_at = ? WHERE id = ? AND payment_status = 'pending'")
      .bind(now, row.id)
      .run();
    if ((upd?.meta?.changes ?? 0) === 0) continue;
    await db.prepare("UPDATE kreya_tickets SET status = 'expired' WHERE order_id = ?").bind(row.id).run();
    const { results: items } = await db
      .prepare('SELECT item_id, quantity FROM kreya_order_items WHERE order_id = ?')
      .bind(row.id)
      .all();
    for (const item of items || []) {
      await db
        .prepare('UPDATE kreya_menu_items SET stock = stock + ?, updated_at = ? WHERE id = ?')
        .bind(item.quantity, now, item.item_id)
        .run();
    }
    expiredIds.push(row.id);
  }
  return { expiredCount: expiredIds.length, expiredIds };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.pbkdf2Sync(String(password), salt, 10000, 32, 'sha256').toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const derived = crypto.pbkdf2Sync(String(password), salt, 10000, 32, 'sha256').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(derived, 'hex'));
}

export async function createStallAndVendorAdmin(db, { name, category, description, username, temporaryPassword }, adminId = 'admin') {
  if (!name || !username || !temporaryPassword || String(temporaryPassword).length < 6) {
    throw Object.assign(new Error('Stall name, username, and password (min 6 chars) are required'), { status: 400, code: 'BAD_REQUEST' });
  }
  const event = await getKreyaEvent(db);
  const eventId = event?.id || 'kreya_27';
  const now = Date.now();
  const stallId = `ks_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const accountId = `kva_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;

  await db
    .prepare(
      "INSERT INTO kreya_stalls (id, event_id, vendor_id, name, category, description, status, approval_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', 'approved', ?, ?)"
    )
    .bind(stallId, eventId, accountId, name, category || 'Food', description || '', now, now)
    .run();

  await db
    .prepare(
      "INSERT INTO kreya_vendor_accounts (id, stall_id, username, password_hash, must_change_password, status, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'active', ?, ?)"
    )
    .bind(accountId, stallId, username.trim().toLowerCase(), hashPassword(temporaryPassword), now, now)
    .run();

  await db
    .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, adminId, 'CREATE_STALL_VENDOR', stallId, JSON.stringify({ username }), now)
    .run();

  return { stall: await getStallById(db, stallId), vendorAccount: { id: accountId, stallId, username: username.trim().toLowerCase(), status: 'active' } };
}

export async function resetVendorPasswordAdmin(db, stallId, newPassword, adminId = 'admin') {
  if (!newPassword || String(newPassword).length < 6) {
    throw Object.assign(new Error('Password must be at least 6 characters'), { status: 400, code: 'BAD_REQUEST' });
  }
  const now = Date.now();
  const res = await db
    .prepare('UPDATE kreya_vendor_accounts SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE stall_id = ?')
    .bind(hashPassword(newPassword), now, stallId)
    .run();
  if ((res?.meta?.changes ?? 0) === 0) return null;
  await db.prepare('DELETE FROM kreya_vendor_sessions WHERE stall_id = ?').bind(stallId).run();
  await db
    .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, adminId, 'RESET_VENDOR_PASSWORD', stallId, '{}', now)
    .run();
  return { reset: true, stallId };
}

export async function loginKreyaVendor(db, { stallId, username, password }) {
  const account = await db
    .prepare('SELECT * FROM kreya_vendor_accounts WHERE stall_id = ? AND username = ? LIMIT 1')
    .bind(stallId, String(username || '').trim().toLowerCase())
    .first();
  if (!account || !verifyPassword(password || '', account.password_hash)) {
    throw Object.assign(new Error('Invalid stall credentials'), { status: 401, code: 'UNAUTHORIZED' });
  }
  if (account.status !== 'active') {
    throw Object.assign(new Error('Vendor account is suspended or inactive'), { status: 403, code: 'FORBIDDEN' });
  }
  const stall = await getStallById(db, stallId);
  if (!stall || stall.approvalStatus !== 'approved' || stall.status !== 'active') {
    throw Object.assign(new Error('Stall is not active'), { status: 403, code: 'FORBIDDEN' });
  }
  const token = `kvt_${crypto.randomBytes(24).toString('hex')}`;
  const now = Date.now();
  const expiresAt = now + 24 * 3600_000;
  await db
    .prepare('INSERT INTO kreya_vendor_sessions (token, vendor_account_id, stall_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, account.id, stallId, expiresAt, now)
    .run();
  return {
    token,
    expiresAt,
    mustChangePassword: Boolean(account.must_change_password),
    stall
  };
}

export async function verifyKreyaVendorSession(db, token) {
  if (!token) return null;
  const session = await db
    .prepare('SELECT * FROM kreya_vendor_sessions WHERE token = ? AND expires_at > ? LIMIT 1')
    .bind(token, Date.now())
    .first();
  if (!session) return null;
  return { id: session.stall_id, accountId: session.vendor_account_id, token: session.token };
}

export async function logoutKreyaVendor(db, token) {
  await db.prepare('DELETE FROM kreya_vendor_sessions WHERE token = ?').bind(token).run();
  return { loggedOut: true };
}

export async function deleteVendorMenuItem(db, stallId, itemId) {
  const res = await db.prepare('DELETE FROM kreya_menu_items WHERE id = ? AND stall_id = ?').bind(itemId, stallId).run();
  return (res?.meta?.changes ?? 0) > 0;
}

export async function submitKreyaUtrPayment(db, { studentId, orderId, utr, screenshotUrl }) {
  const cleanUtr = String(utr || '').trim().toUpperCase();
  if (!cleanUtr || cleanUtr.length < 6) {
    throw Object.assign(new Error('Valid UTR is required'), { status: 400, code: 'BAD_REQUEST' });
  }
  const order = await db.prepare('SELECT * FROM kreya_orders WHERE id = ? AND student_id = ? LIMIT 1').bind(orderId, studentId).first();
  if (!order) {
    throw Object.assign(new Error('Order not found'), { status: 404, code: 'NOT_FOUND' });
  }
  if (order.payment_status === 'paid') {
    throw Object.assign(new Error('Order is already paid'), { status: 409, code: 'CONFLICT' });
  }
  const dupUtr = await db.prepare('SELECT id FROM kreya_upi_payments WHERE utr = ? LIMIT 1').bind(cleanUtr).first();
  if (dupUtr) {
    throw Object.assign(new Error('Duplicate UTR: this transaction reference has already been submitted'), { status: 409, code: 'DUPLICATE_UTR' });
  }

  const now = Date.now();
  const id = `kup_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  await db
    .prepare(
      `INSERT INTO kreya_upi_payments (id, order_id, student_id, amount_inr, utr, screenshot_url, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING_VERIFICATION', ?, ?)`
    )
    .bind(id, orderId, studentId, order.total, cleanUtr, screenshotUrl || null, now, now)
    .run();

  await db
    .prepare("UPDATE kreya_orders SET payment_status = 'PENDING_VERIFICATION', updated_at = ? WHERE id = ?")
    .bind(now, orderId)
    .run();

  return db.prepare('SELECT * FROM kreya_upi_payments WHERE id = ? LIMIT 1').bind(id).first();
}

export async function listPendingKreyaUtrPayments(db, status = 'PENDING_VERIFICATION') {
  const { results } = await db
    .prepare('SELECT * FROM kreya_upi_payments WHERE status = ? ORDER BY created_at DESC')
    .bind(status)
    .all();
  return results || [];
}

export async function reviewKreyaUtrPayment(db, { paymentId, decision, reason, adminId = 'admin' }) {
  const payment = await db.prepare('SELECT * FROM kreya_upi_payments WHERE id = ? LIMIT 1').bind(paymentId).first();
  if (!payment) {
    throw Object.assign(new Error('UPI payment submission not found'), { status: 404, code: 'NOT_FOUND' });
  }
  if (payment.status !== 'PENDING_VERIFICATION') {
    return { payment, idempotent: true };
  }

  const now = Date.now();
  if (decision === 'APPROVE') {
    await db
      .prepare("UPDATE kreya_upi_payments SET status = 'APPROVED', verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?")
      .bind(adminId, now, now, paymentId)
      .run();
    await db
      .prepare("UPDATE kreya_orders SET payment_status = 'paid', updated_at = ? WHERE id = ?")
      .bind(now, payment.order_id)
      .run();
    await db
      .prepare("UPDATE kreya_tickets SET status = 'active' WHERE order_id = ? AND status = 'pending_payment'")
      .bind(payment.order_id)
      .run();
    await db
      .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, adminId, 'APPROVE_UPI_PAYMENT', payment.order_id, JSON.stringify({ utr: payment.utr }), now)
      .run();
  } else if (decision === 'REJECT') {
    await db
      .prepare("UPDATE kreya_upi_payments SET status = 'REJECTED', verified_by = ?, verified_at = ?, rejection_reason = ?, updated_at = ? WHERE id = ?")
      .bind(adminId, now, reason || 'UTR verification failed', now, paymentId)
      .run();
    await db
      .prepare("UPDATE kreya_orders SET payment_status = 'failed', order_status = 'cancelled', updated_at = ? WHERE id = ?")
      .bind(now, payment.order_id)
      .run();
    await db
      .prepare("UPDATE kreya_tickets SET status = 'cancelled' WHERE order_id = ?")
      .bind(payment.order_id)
      .run();
    const { results: items } = await db.prepare('SELECT item_id, quantity FROM kreya_order_items WHERE order_id = ?').bind(payment.order_id).all();
    for (const item of items || []) {
      await db.prepare('UPDATE kreya_menu_items SET stock = stock + ?, updated_at = ? WHERE id = ?').bind(item.quantity, now, item.item_id).run();
    }
    await db
      .prepare('INSERT INTO kreya_audit_logs (id, actor_id, action, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(`ka_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, adminId, 'REJECT_UPI_PAYMENT', payment.order_id, JSON.stringify({ utr: payment.utr, reason }), now)
      .run();
  } else {
    throw Object.assign(new Error('Invalid decision'), { status: 400, code: 'BAD_REQUEST' });
  }

  const updated = await db.prepare('SELECT * FROM kreya_upi_payments WHERE id = ? LIMIT 1').bind(paymentId).first();
  return { payment: updated, idempotent: false };
}
