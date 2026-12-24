import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  listApprovedStalls,
  createKreyaOrder,
  listVendorOrders,
  redeemVendorTicket,
  approveStallAdmin,
  getAdminOverview,
  getStallMenu,
  getStudentOrder,
  verifyKreyaPayment,
  processKreyaWebhook,
  expireUnpaidKreyaOrders,
  createStallAndVendorAdmin,
  resetVendorPasswordAdmin,
  loginKreyaVendor,
  verifyKreyaVendorSession,
  logoutKreyaVendor,
  addVendorMenuItem,
  deleteVendorMenuItem,
  submitKreyaUtrPayment,
  listPendingKreyaUtrPayments,
  reviewKreyaUtrPayment
} from '../backend/worker/src/services/kreyaService.js';

function createD1Adapter(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let args = [];
      return {
        bind(...params) {
          args = params;
          return this;
        },
        async first() {
          return stmt.get(...args) ?? null;
        },
        async all() {
          return { results: stmt.all(...args) };
        },
        async run() {
          const info = stmt.run(...args);
          return { meta: { changes: Number(info.changes ?? 0) } };
        }
      };
    }
  };
}

function setupDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const sql = fs.readFileSync(new URL('../database/migrations/0017_kreya_event.sql', import.meta.url), 'utf8');
  const sqlAuth = fs.readFileSync(new URL('../database/migrations/0018_kreya_vendor_auth.sql', import.meta.url), 'utf8');
  const sqlUtr = fs.readFileSync(new URL('../database/migrations/0019_kreya_food_upi_utr.sql', import.meta.url), 'utf8');
  sqlite.exec(sql);
  sqlite.exec(sqlAuth);
  sqlite.exec(sqlUtr);
  const now = Date.now();
  sqlite
    .prepare('INSERT INTO kreya_events (id, name, slug, starts_at, ends_at, is_active, policies_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)')
    .run('kreya_27', "KREYA'27", 'kreya-27', now - 3600_000, now + 86400_000, '{}', now, now);
  sqlite
    .prepare('INSERT INTO kreya_stalls (id, event_id, name, category, status, approval_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('s1', 'kreya_27', 'Taco Fest', 'Food', 'active', 'approved', now, now);
  sqlite
    .prepare('INSERT INTO kreya_stalls (id, event_id, name, category, status, approval_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('s2', 'kreya_27', 'Pending Stall', 'Games', 'active', 'pending', now, now);
  sqlite
    .prepare('INSERT INTO kreya_menu_items (id, stall_id, name, price, stock, is_available, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('i1', 's1', 'Nachos', 80, 5, now, now);
  sqlite
    .prepare('INSERT INTO kreya_menu_items (id, stall_id, name, price, stock, is_available, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run('i2', 's1', 'Salsa', 20, 1, now, now);
  return createD1Adapter(sqlite);
}

test('kreya D1: order creation, idempotency, rollback on partial stock failure & one-time ticket', async () => {
  const db = setupDb();
  assert.equal((await listApprovedStalls(db)).length, 1);

  const r1 = await createKreyaOrder(db, {
    studentId: 'stu1',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 2 }],
    idempotencyKey: 'k1'
  });
  assert.equal(r1.order.total, 160);
  assert.equal(r1.idempotent, false);

  // Duplicate idempotencyKey returns same order without deducting stock twice
  const r2 = await createKreyaOrder(db, {
    studentId: 'stu1',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 2 }],
    idempotencyKey: 'k1'
  });
  assert.equal(r2.idempotent, true);
  assert.equal(r2.order.id, r1.order.id);
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 3);

  // Partial stock failure: i1 has 3, i2 has 1 -> requesting i1:1 and i2:2 must fail and roll back
  await assert.rejects(
    () => createKreyaOrder(db, { studentId: 'stu2', stallId: 's1', items: [{ itemId: 'i1', quantity: 1 }, { itemId: 'i2', quantity: 2 }] }),
    /Insufficient stock/i
  );
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 3);

  // Vendor isolation & one-time ticket redemption
  assert.equal((await listVendorOrders(db, 's1')).length, 1);
  assert.equal((await listVendorOrders(db, 's2')).length, 0);
  await assert.rejects(() => redeemVendorTicket(db, 's2', r1.order.ticketCode), /not found/i);
  const t1 = await redeemVendorTicket(db, 's1', r1.order.ticketCode, 's1');
  assert.equal(t1.status, 'redeemed');
  await assert.rejects(() => redeemVendorTicket(db, 's1', r1.order.ticketCode, 's1'), /already redeemed/i);

  // Admin approval & overview
  const approved = await approveStallAdmin(db, 's2', 'adm1');
  assert.equal(approved.approvalStatus, 'approved');
  assert.equal((await getAdminOverview(db)).totalOrders, 1);
});

test('kreya 5E.4 D1: Razorpay payment verification, webhook deduplication & failed payment stock release', async () => {
  const db = setupDb();
  const { order } = await createKreyaOrder(db, {
    studentId: 'stu1',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 2 }],
    paymentMethod: 'ONLINE_UPI',
    idempotencyKey: 'pay_1'
  });
  assert.equal(order.paymentStatus, 'pending');
  await assert.rejects(() => redeemVendorTicket(db, 's1', order.ticketCode), /payment is not valid/i);

  // Unknown order & incorrect amount rejected
  await assert.rejects(
    () => verifyKreyaPayment(db, { orderId: 'missing', razorpayOrderId: 'o1', razorpayPaymentId: 'p1', signature: 'x', secret: 'sec' }),
    /Order not found/i
  );
  await assert.rejects(
    () => verifyKreyaPayment(db, { orderId: order.id, razorpayOrderId: 'o1', razorpayPaymentId: 'p1', signature: 'x', secret: 'sec', amountPaise: 999 }),
    /amount mismatch/i
  );

  // Invalid signature rejected
  await assert.rejects(
    () => verifyKreyaPayment(db, { orderId: order.id, razorpayOrderId: 'rzp_o1', razorpayPaymentId: 'rzp_p1', signature: 'bad', secret: 'sec' }),
    /Invalid payment signature/i
  );

  // Valid signature persists Razorpay IDs and activates ticket
  const sig = crypto.createHmac('sha256', 'sec').update('rzp_o1|rzp_p1').digest('hex');
  const verified = await verifyKreyaPayment(db, {
    orderId: order.id,
    razorpayOrderId: 'rzp_o1',
    razorpayPaymentId: 'rzp_p1',
    signature: sig,
    secret: 'sec',
    amountPaise: 16000
  });
  assert.equal(verified.order.paymentStatus, 'paid');
  assert.equal(verified.order.razorpayOrderId, 'rzp_o1');
  assert.equal(verified.order.razorpayPaymentId, 'rzp_p1');
  assert.equal(verified.ticket.status, 'active');

  // Webhook signature & deduplication
  const rawBody = JSON.stringify({ event: 'payment.captured', orderId: order.id });
  const whSig = crypto.createHmac('sha256', 'whsec').update(rawBody).digest('hex');
  await assert.rejects(
    () => processKreyaWebhook(db, { eventId: 'evt_bad', eventType: 'payment.captured', orderId: order.id, signature: 'bad', rawBody, secret: 'whsec' }),
    /Invalid webhook signature/i
  );
  const w1 = await processKreyaWebhook(db, { eventId: 'evt_1', eventType: 'payment.captured', orderId: order.id, signature: whSig, rawBody, secret: 'whsec' });
  assert.equal(w1.duplicate, false);
  const w2 = await processKreyaWebhook(db, { eventId: 'evt_1', eventType: 'payment.captured', orderId: order.id, signature: whSig, rawBody, secret: 'whsec' });
  assert.equal(w2.duplicate, true);

  // Failed payment cancels order and releases stock
  const { order: failedOrd } = await createKreyaOrder(db, {
    studentId: 'stu2',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 2 }],
    paymentMethod: 'ONLINE_UPI',
    idempotencyKey: 'pay_fail'
  });
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 1);
  const failBody = JSON.stringify({ event: 'payment.failed', orderId: failedOrd.id });
  const failSig = crypto.createHmac('sha256', 'whsec').update(failBody).digest('hex');
  const wf = await processKreyaWebhook(db, { eventId: 'evt_fail', eventType: 'payment.failed', orderId: failedOrd.id, signature: failSig, rawBody: failBody, secret: 'whsec' });
  assert.equal(wf.order.paymentStatus, 'failed');
  assert.equal(wf.order.orderStatus, 'cancelled');
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 3);

  // Step 5E.5: Concurrent redemption attempts -> exactly 1 succeeds, 1 fails, audit log persisted
  const attempts = await Promise.allSettled([
    redeemVendorTicket(db, 's1', order.ticketCode, 's1'),
    redeemVendorTicket(db, 's1', order.ticketCode, 's1')
  ]);
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((a) => a.status === 'rejected').length, 1);
  const auditRow = await db.prepare("SELECT COUNT(*) as cnt FROM kreya_audit_logs WHERE action = 'REDEEM_TICKET' AND target_id = ?").bind(order.ticketCode).first();
  assert.equal(auditRow.cnt, 1);

  // Another student cannot access this student's order/ticket
  assert.equal(await getStudentOrder(db, 'other_student', order.id), null);

  // Step 5E.6: Unpaid order expiry restores stock once & is idempotent on re-run
  const { order: staleOrd } = await createKreyaOrder(db, {
    studentId: 'stu3',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 1 }],
    paymentMethod: 'ONLINE_UPI',
    idempotencyKey: 'pay_stale'
  });
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 2);
  const exp1 = await expireUnpaidKreyaOrders(db, { maxAgeMs: 0, now: Date.now() + 1000 });
  assert.equal(exp1.expiredCount, 1);
  assert.equal(exp1.expiredIds[0], staleOrd.id);
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 3);
  const exp2 = await expireUnpaidKreyaOrders(db, { maxAgeMs: 0, now: Date.now() + 2000 });
  assert.equal(exp2.expiredCount, 0);
});

test('kreya 6I D1: admin vendor onboarding, two-vendor login, isolation & logout', async () => {
  const db = setupDb();
  const a = await createStallAndVendorAdmin(db, { name: 'Alpha Bites', category: 'Food', username: 'alpha', temporaryPassword: 'secret123' }, 'adm1');
  const b = await createStallAndVendorAdmin(db, { name: 'Beta Drinks', category: 'Food', username: 'beta', temporaryPassword: 'secret456' }, 'adm1');

  // Invalid password rejected
  await assert.rejects(() => loginKreyaVendor(db, { stallId: a.stall.id, username: 'alpha', password: 'wrong' }), /Invalid stall credentials/i);

  // Valid login for Vendor A & Vendor B
  const sessA = await loginKreyaVendor(db, { stallId: a.stall.id, username: 'alpha', password: 'secret123' });
  const sessB = await loginKreyaVendor(db, { stallId: b.stall.id, username: 'beta', password: 'secret456' });
  assert.equal((await verifyKreyaVendorSession(db, sessA.token)).id, a.stall.id);
  assert.equal((await verifyKreyaVendorSession(db, sessB.token)).id, b.stall.id);

  // Vendor A & B add independent items
  const itemA = await addVendorMenuItem(db, a.stall.id, { name: 'Alpha Burger', price: 120, stock: 10 });
  const itemB = await addVendorMenuItem(db, b.stall.id, { name: 'Beta Shake', price: 90, stock: 10 });
  assert.equal((await getStallMenu(db, a.stall.id)).length, 1);
  assert.equal((await getStallMenu(db, b.stall.id)).length, 1);

  // Student orders from Stall A -> Vendor A sees it, Vendor B sees 0
  await createKreyaOrder(db, { studentId: 'stu1', stallId: a.stall.id, items: [{ itemId: itemA.id, quantity: 1 }], idempotencyKey: 'k_6i' });
  assert.equal((await listVendorOrders(db, a.stall.id)).length, 1);
  assert.equal((await listVendorOrders(db, b.stall.id)).length, 0);

  // Vendor A cannot delete Vendor B's item
  assert.equal(await deleteVendorMenuItem(db, a.stall.id, itemB.id), false);
  assert.equal(await deleteVendorMenuItem(db, b.stall.id, itemB.id), true);

  // Admin password reset & logout
  await resetVendorPasswordAdmin(db, a.stall.id, 'newpass789', 'adm1');
  const sessA2 = await loginKreyaVendor(db, { stallId: a.stall.id, username: 'alpha', password: 'newpass789' });
  assert.ok(sessA2.token);
  await logoutKreyaVendor(db, sessA.token);
  assert.equal(await verifyKreyaVendorSession(db, sessA.token), null);
});

test('kreya 6N D1: Direct UPI UTR submission, duplicate UTR block, admin approve & reject', async () => {
  const db = setupDb();
  const { order } = await createKreyaOrder(db, {
    studentId: 'stu_upi',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 2 }],
    paymentMethod: 'ONLINE_UPI',
    idempotencyKey: 'upi_1'
  });

  const pay = await submitKreyaUtrPayment(db, { studentId: 'stu_upi', orderId: order.id, utr: 'UTR123456789' });
  assert.equal(pay.status, 'PENDING_VERIFICATION');

  // Duplicate UTR rejected
  await assert.rejects(
    () => submitKreyaUtrPayment(db, { studentId: 'stu_upi', orderId: order.id, utr: 'UTR123456789' }),
    /Duplicate UTR/i
  );

  // Admin approves -> ticket becomes active, idempotent re-review
  assert.equal((await listPendingKreyaUtrPayments(db)).length, 1);
  const rev1 = await reviewKreyaUtrPayment(db, { paymentId: pay.id, decision: 'APPROVE', adminId: 'adm1' });
  assert.equal(rev1.payment.status, 'APPROVED');
  assert.equal(rev1.idempotent, false);
  const rev2 = await reviewKreyaUtrPayment(db, { paymentId: pay.id, decision: 'APPROVE', adminId: 'adm1' });
  assert.equal(rev2.idempotent, true);
  const ticket = await db.prepare('SELECT status FROM kreya_tickets WHERE order_id = ?').bind(order.id).first();
  assert.equal(ticket.status, 'active');

  // Admin rejects second order -> stock released
  const { order: ord2 } = await createKreyaOrder(db, {
    studentId: 'stu_upi2',
    stallId: 's1',
    items: [{ itemId: 'i1', quantity: 1 }],
    paymentMethod: 'ONLINE_UPI',
    idempotencyKey: 'upi_2'
  });
  const pay2 = await submitKreyaUtrPayment(db, { studentId: 'stu_upi2', orderId: ord2.id, utr: 'UTR987654321' });
  const rej = await reviewKreyaUtrPayment(db, { paymentId: pay2.id, decision: 'REJECT', reason: 'Not received', adminId: 'adm1' });
  assert.equal(rej.payment.status, 'REJECTED');
  assert.equal((await getStallMenu(db, 's1')).find((m) => m.id === 'i1').stock, 3);
});
