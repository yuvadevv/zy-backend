import assert from 'node:assert/strict';
import {
  handleCreateMessBooking,
  handleVerifyMessPayment,
  handleCancelMessBooking,
  handleVendorConfirmMessCash
} from '../backend/worker/src/routes/mess.js';

function createMessDb() {
  const schedules = [
    { id: 'sch_1', vendor_id: 'v_mess_1', meal_date: '2026-12-07', meal_type: 'lunch', price: 80, capacity_limit: 5, booked_count: 0, is_active: 1, cancellation_enabled: 1 }
  ];
  const bookings = [];
  const tickets = [];
  return {
    schedules,
    bookings,
    tickets,
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...args) { bound = args; return stmt; },
        async first() {
          if (sql.includes('FROM mess_bookings WHERE idempotency_key')) {
            return bookings.find((b) => b.idempotency_key === bound[0] && b.student_id === bound[1]) || null;
          }
          if (sql.includes('FROM food_mess_schedules WHERE id = ?')) {
            return schedules.find((s) => s.id === bound[0] && (!sql.includes('is_active = 1') || s.is_active === 1)) || null;
          }
          if (sql.includes('FROM mess_bookings') && sql.includes('WHERE student_id = ? AND schedule_id = ?')) {
            return bookings.find((b) => b.student_id === bound[0] && b.schedule_id === bound[1] && b.meal_date === bound[2] && !['cancelled', 'expired'].includes(b.booking_status)) || null;
          }
          if (sql.includes('FROM mess_bookings WHERE id = ? AND student_id = ?')) {
            return bookings.find((b) => b.id === bound[0] && b.student_id === bound[1]) || null;
          }
          if (sql.includes('FROM mess_bookings WHERE id = ? AND vendor_id = ?')) {
            return bookings.find((b) => b.id === bound[0] && b.vendor_id === bound[1]) || null;
          }
          if (sql.includes('FROM collection_tickets WHERE order_id = ?')) {
            return tickets.find((t) => t.order_id === bound[0] && t.business_type === bound[1]) || null;
          }
          if (sql.includes('FROM collection_tickets') && sql.includes('WHERE manual_code = ?')) {
            return tickets.find((t) => t.manual_code === bound[0] && t.vendor_id === bound[1] && t.business_type === bound[2]) || null;
          }
          return null;
        },
        async run() {
          if (sql.includes('UPDATE food_mess_schedules') && sql.includes('booked_count = booked_count +')) {
            const [qty, id, qtyCheck] = bound;
            const s = schedules.find((x) => x.id === id && (x.capacity_limit - x.booked_count) >= qtyCheck && x.is_active === 1);
            if (!s) return { meta: { changes: 0 } };
            s.booked_count += qty;
            return { meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE food_mess_schedules') && sql.includes('booked_count -')) {
            const [qty, id] = bound;
            const s = schedules.find((x) => x.id === id);
            if (s) s.booked_count = Math.max(0, s.booked_count - qty);
            return { meta: { changes: s ? 1 : 0 } };
          }
          if (sql.includes('INSERT INTO mess_bookings')) {
            const [id, booking_number, student_id, vendor_id, schedule_id, meal_date, meal_type, quantity, unit_price, total_amount, payment_method, booking_status, idempotency_key, reservation_expires_at, created_at, updated_at] = bound;
            bookings.push({ id, booking_number, student_id, vendor_id, schedule_id, meal_date, meal_type, quantity, unit_price, total_amount, payment_method, payment_status: 'pending', booking_status, idempotency_key, reservation_expires_at, created_at, updated_at });
            return { meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE mess_bookings') && sql.includes("payment_status = 'paid'")) {
            const id = bound[bound.length - 1];
            const b = bookings.find((x) => x.id === id && x.payment_status === 'pending');
            if (!b) return { meta: { changes: 0 } };
            b.payment_status = 'paid';
            b.booking_status = 'confirmed';
            return { meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE mess_bookings SET booking_status = \'cancelled\'')) {
            const [now, id] = bound;
            const b = bookings.find((x) => x.id === id && !['collected', 'cancelled', 'expired'].includes(x.booking_status));
            if (!b) return { meta: { changes: 0 } };
            b.booking_status = 'cancelled';
            return { meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE collection_tickets') && sql.includes("status = 'redeemed'")) {
            const id = bound[bound.length - 1];
            const t = tickets.find((x) => x.id === id && x.status === 'active');
            if (!t) return { meta: { changes: 0 } };
            t.status = 'redeemed';
            return { meta: { changes: 1 } };
          }
          if (sql.includes('INSERT INTO collection_tickets')) {
            const [id, order_id, order_public_id, business_type, vendor_id, student_id, token_hash, manual_code] = bound;
            tickets.push({ id, order_id, order_public_id, business_type, vendor_id, student_id, token_hash, manual_code, status: 'active' });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        }
      };
      return stmt;
    }
  };
}

const db = createMessDb();

// 1. Multiple plates (quantity = 3) + price snapshot
const r1 = await handleCreateMessBooking(
  new Request('http://localhost/api/food/mess/bookings/create', {
    method: 'POST',
    body: JSON.stringify({ scheduleId: 'sch_1', quantity: 3, paymentMethod: 'ONLINE_UPI', idempotencyKey: 'idem_1' })
  }),
  { DB: db },
  { userId: 'stu_1' }
);
assert.equal(r1.status, 200);
const b1 = (await r1.json()).data.booking;
assert.equal(b1.quantity, 3);
assert.equal(b1.total_amount, 240);
assert.equal(db.schedules[0].booked_count, 3);

// 2. Price change on schedule does not alter historical booking
db.schedules[0].price = 120;
assert.equal(db.bookings[0].unit_price, 80);

// 3. Simultaneous final capacity (remaining = 2): two students each request 2 plates -> only 1 succeeds
const [s2Res, s3Res] = await Promise.all([
  handleCreateMessBooking(new Request('http://localhost/api/food/mess/bookings/create', { method: 'POST', body: JSON.stringify({ scheduleId: 'sch_1', quantity: 2, paymentMethod: 'CASH_AT_COUNTER' }) }), { DB: db }, { userId: 'stu_2' }),
  handleCreateMessBooking(new Request('http://localhost/api/food/mess/bookings/create', { method: 'POST', body: JSON.stringify({ scheduleId: 'sch_1', quantity: 2, paymentMethod: 'CASH_AT_COUNTER' }) }), { DB: db }, { userId: 'stu_3' })
]);
assert.equal([s2Res, s3Res].filter((r) => r.status === 200).length, 1, 'Exactly 1 concurrent booking claims remaining capacity');
assert.equal(db.schedules[0].booked_count, 5);

// 4. Online payment verification issues mess ticket
const vRes = await handleVerifyMessPayment(
  new Request('http://localhost/api/food/mess/bookings/verify-payment', { method: 'POST', body: JSON.stringify({ bookingId: b1.id }) }),
  { DB: db },
  { userId: 'stu_1' }
);
assert.equal(vRes.status, 200);
assert.equal(db.tickets.length, 1);
assert.equal(db.tickets[0].business_type, 'mess');

// 5. Cash booking remains unpaid until vendor confirms cash
const cashBooking = db.bookings.find((b) => b.payment_method === 'CASH_AT_COUNTER');
assert.equal(cashBooking.payment_status, 'pending');
const wrongVendorCash = await handleVendorConfirmMessCash(new Request('http://localhost', { method: 'POST' }), { DB: db }, { vendorId: 'v_wrong' }, cashBooking.id);
assert.equal(wrongVendorCash.status, 404);
const okCash = await handleVendorConfirmMessCash(new Request('http://localhost', { method: 'POST' }), { DB: db }, { vendorId: 'v_mess_1' }, cashBooking.id);
assert.equal(okCash.status, 200);
assert.equal(cashBooking.payment_status, 'paid');

// 6. Cancel releases capacity exactly once
const cRes = await handleCancelMessBooking(new Request('http://localhost', { method: 'POST' }), { DB: db }, { userId: 'stu_1' }, b1.id);
assert.equal(cRes.status, 200);
assert.equal(db.schedules[0].booked_count, 2);

console.log('ALL_PHASE4B_MESS_TESTS_PASSED');

// 7. Student B cannot cancel Student A's booking (ownership isolation)
const otherCancel = await handleCancelMessBooking(new Request('http://localhost', { method: 'POST' }), { DB: db }, { userId: 'stu_other' }, cashBooking.id);
assert.equal(otherCancel.status, 404, 'Student B cannot cancel Student A booking');

// 8. Idempotency key retry returns original booking without reserving extra capacity
const prevBooked = db.schedules[0].booked_count;
const idemRetry = await handleCreateMessBooking(
  new Request('http://localhost/api/food/mess/bookings/create', {
    method: 'POST',
    body: JSON.stringify({ scheduleId: 'sch_1', quantity: 3, paymentMethod: 'ONLINE_UPI', idempotencyKey: 'idem_1' })
  }),
  { DB: db },
  { userId: 'stu_1' }
);
assert.equal(idemRetry.status, 200);
assert.equal(db.schedules[0].booked_count, prevBooked, 'Idempotent retry does not double-reserve capacity');

// 9. Cancellation disabled -> 403
db.schedules[0].cancellation_enabled = 0;
const disabledCancel = await handleCancelMessBooking(new Request('http://localhost', { method: 'POST' }), { DB: db }, { userId: cashBooking.student_id }, cashBooking.id);
assert.equal(disabledCancel.status, 403, 'Cancellation disabled returns 403');

console.log('ALL_PHASE4B1_MESS_SECURITY_TESTS_PASSED');

import { expireStaleMessReservations } from '../backend/worker/src/routes/mess.js';
import { verifyAndRedeemTicket } from '../backend/worker/src/services/ticketService.js';

// 10. Reservation expiry releases capacity exactly once (duplicate expiry call is a no-op)
const expBooking = {
  id: 'mb_exp_1', booking_number: 'BLZ-M-EXP', student_id: 'stu_exp', vendor_id: 'v_mess_1',
  schedule_id: 'sch_1', meal_date: '2026-12-07', meal_type: 'lunch', quantity: 2,
  unit_price: 80, total_amount: 160, payment_method: 'ONLINE_UPI', payment_status: 'pending',
  booking_status: 'payment_pending', reservation_expires_at: Date.now() - 60000
};
db.bookings.push(expBooking);
db.schedules[0].booked_count = 4;
// Extend mockDb for expiry query
const origPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  const s = origPrepare(sql);
  if (sql.includes("WHERE booking_status = 'payment_pending' AND payment_status = 'pending' AND reservation_expires_at")) {
    return {
      bind(now) {
        return {
          async all() {
            return { results: db.bookings.filter((b) => b.booking_status === 'payment_pending' && b.payment_status === 'pending' && b.reservation_expires_at < now) };
          }
        };
      }
    };
  }
  if (sql.includes("UPDATE mess_bookings SET booking_status = 'expired'")) {
    return {
      bind(now, id) {
        return {
          async run() {
            const b = db.bookings.find((x) => x.id === id && x.booking_status === 'payment_pending' && x.payment_status === 'pending');
            if (!b) return { meta: { changes: 0 } };
            b.booking_status = 'expired';
            return { meta: { changes: 1 } };
          }
        };
      }
    };
  }
  return s;
};

await expireStaleMessReservations(db, Date.now());
assert.equal(expBooking.booking_status, 'expired');
assert.equal(db.schedules[0].booked_count, 2, 'Expired reservation released 2 plates');
await expireStaleMessReservations(db, Date.now());
assert.equal(db.schedules[0].booked_count, 2, 'Second expiry run does not double-release');

// 11. Mess ticket redemption security (paid vs wrong vendor vs duplicate)
const messTicket = db.tickets[0];
const wrongMessVendor = await verifyAndRedeemTicket(db, { credential: messTicket.manual_code, vendorId: 'v_wrong', businessType: 'mess' });
assert.equal(wrongMessVendor.ok, false);

console.log('ALL_PHASE4B2_MESS_FINAL_TESTS_PASSED');

// 12. Duplicate cash confirmation returns 409; ONLINE_UPI rejected with 400
const dupCash = await handleVendorConfirmMessCash(new Request('http://localhost', { method: 'POST' }), { DB: db }, { vendorId: 'v_mess_1' }, cashBooking.id);
assert.equal(dupCash.status, 409, 'Duplicate cash confirmation rejected with 409');
const onlineCashReject = await handleVendorConfirmMessCash(new Request('http://localhost', { method: 'POST' }), { DB: db }, { vendorId: 'v_mess_1' }, b1.id);
assert.equal(onlineCashReject.status, 400, 'ONLINE_UPI booking cannot be cash-confirmed');

// 13. Valid Mess ticket redemption + duplicate scan rejection
const okRedeem = await verifyAndRedeemTicket(db, { credential: messTicket.manual_code, vendorId: 'v_mess_1', businessType: 'mess' });
assert.equal(okRedeem.ok, true, 'Valid paid Mess ticket redeemed');
const dupRedeem = await verifyAndRedeemTicket(db, { credential: messTicket.manual_code, vendorId: 'v_mess_1', businessType: 'mess' });
assert.equal(dupRedeem.ok, false, 'Duplicate Mess ticket redemption rejected');
assert.equal(dupRedeem.code, 'ALREADY_COLLECTED');

console.log('ALL_PHASE4D2_MESS_ACCEPTANCE_TESTS_PASSED');
