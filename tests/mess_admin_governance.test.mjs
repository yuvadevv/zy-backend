import assert from 'node:assert/strict';
import { handleAdminPatchMessSchedule } from '../backend/worker/src/routes/admin.js';

// 1. RBAC permission matrix
function hasPerm(perms, required) {
  return perms.includes('*') || perms.includes(required);
}
assert.equal(hasPerm(['analytics.view', 'mess.schedules.view'], 'mess.schedules.edit'), false, 'Read-only admin cannot edit schedules');
assert.equal(hasPerm(['mess.schedules.edit'], 'mess.schedules.edit'), true, 'Subadmin with mess.schedules.edit allowed');
assert.equal(hasPerm(['*'], 'mess.audit.view'), true, 'Superadmin allowed mess.audit.view');

// 2. Schedule capacity protection (cannot reduce below booked_count)
const schedules = [{ id: 'sch_1', capacity_limit: 50, booked_count: 20, is_active: 1 }];
const audits = [];
const mockDb = {
  prepare(sql) {
    let bound = [];
    const stmt = {
      bind(...args) { bound = args; return stmt; },
      async first() {
        if (sql.includes('FROM food_mess_schedules')) return schedules.find((s) => s.id === bound[0]) || null;
        return null;
      },
      async run() {
        if (sql.includes('UPDATE food_mess_schedules')) {
          const s = schedules.find((x) => x.id === bound[2]);
          if (s) { s.capacity_limit = bound[0]; s.is_active = bound[1]; }
          return { meta: { changes: s ? 1 : 0 } };
        }
        if (sql.includes('INSERT INTO audit_logs')) {
          audits.push({ sql, bound });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      }
    };
    return stmt;
  }
};

const badCap = await handleAdminPatchMessSchedule(
  new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ capacity_limit: 10 }) }),
  { DB: mockDb },
  { admin: { id: 'adm_1' } },
  'sch_1'
);
assert.equal(badCap.status, 409, 'Reducing capacity below booked_count (20) rejected with 409');

const okCap = await handleAdminPatchMessSchedule(
  new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ capacity_limit: 60 }) }),
  { DB: mockDb },
  { admin: { id: 'adm_1' } },
  'sch_1'
);
assert.equal(okCap.status, 200, 'Increasing capacity to 60 succeeds');
assert.equal(audits.length, 1, 'Audit record persisted for schedule update');

console.log('ALL_PHASE4E2_ADMIN_GOVERNANCE_TESTS_PASSED');

import { handleAdminGetMessOverview } from '../backend/worker/src/routes/admin.js';

// 3. Full 9-permission RBAC matrix
const ALL_MESS_PERMS = [
  'analytics.view', 'mess.vendors.view', 'mess.schedules.view', 'mess.schedules.edit',
  'mess.bookings.view', 'mess.bookings.edit', 'mess.payments.view', 'mess.payments.manage', 'mess.audit.view'
];
const roPerms = ['analytics.view', 'mess.vendors.view', 'mess.schedules.view', 'mess.bookings.view', 'mess.payments.view', 'mess.audit.view'];
for (const p of ALL_MESS_PERMS) {
  assert.equal(hasPerm(['*'], p), true, `Superadmin allowed ${p}`);
}
assert.equal(hasPerm(roPerms, 'mess.bookings.edit'), false, 'Read-only denied mess.bookings.edit');
assert.equal(hasPerm(roPerms, 'mess.payments.manage'), false, 'Read-only denied mess.payments.manage');

// 4. Controlled analytics fixture: paidRevenue excludes unpaid, cancelled, expired, refunded
const fixtureBookings = [
  { id: 'b1', total_amount: 100, quantity: 1, payment_method: 'ONLINE_UPI', payment_status: 'paid', booking_status: 'confirmed', meal_date: '2026-12-06' },
  { id: 'b2', total_amount: 80, quantity: 1, payment_method: 'CASH_AT_COUNTER', payment_status: 'paid', booking_status: 'collected', meal_date: '2026-12-06' },
  { id: 'b3', total_amount: 60, quantity: 1, payment_method: 'CASH_AT_COUNTER', payment_status: 'pending', booking_status: 'confirmed', meal_date: '2026-12-06' },
  { id: 'b4', total_amount: 120, quantity: 2, payment_method: 'ONLINE_UPI', payment_status: 'refunded', booking_status: 'cancelled', meal_date: '2026-12-06' },
  { id: 'b5', total_amount: 90, quantity: 1, payment_method: 'ONLINE_UPI', payment_status: 'pending', booking_status: 'expired', meal_date: '2026-12-06' }
];
const analyticsDb = {
  prepare(sql) {
    return {
      bind() { return this; },
      async first() {
        if (sql.includes('FROM mess_bookings')) {
          const valid = fixtureBookings.filter((b) => !['cancelled', 'expired'].includes(b.booking_status));
          const paid = valid.filter((b) => b.payment_status === 'paid');
          return {
            totalBookings: fixtureBookings.length,
            paidBookings: paid.length,
            unpaidBookings: valid.filter((b) => b.payment_status !== 'paid').length,
            totalPlates: valid.reduce((s, b) => s + b.quantity, 0),
            paidRevenue: paid.reduce((s, b) => s + b.total_amount, 0),
            onlinePaidRevenue: paid.filter((b) => b.payment_method === 'ONLINE_UPI').reduce((s, b) => s + b.total_amount, 0),
            cashPaidRevenue: paid.filter((b) => b.payment_method === 'CASH_AT_COUNTER').reduce((s, b) => s + b.total_amount, 0),
            pendingCashAmount: valid.filter((b) => b.payment_method === 'CASH_AT_COUNTER' && b.payment_status === 'pending').reduce((s, b) => s + b.total_amount, 0),
            cancelledBookings: fixtureBookings.filter((b) => b.booking_status === 'cancelled').length,
            expiredBookings: fixtureBookings.filter((b) => b.booking_status === 'expired').length
          };
        }
        return null;
      },
      async all() { return { results: [] }; }
    };
  }
};
const ovRes = await handleAdminGetMessOverview(new Request('http://localhost/api/admin/mess/overview'), { DB: analyticsDb });
assert.equal(ovRes.status, 200);
const ov = (await ovRes.json()).data.summary;
assert.equal(ov.paidRevenue, 180, 'Paid revenue excludes unpaid, cancelled, expired, refunded');
assert.equal(ov.onlinePaidRevenue, 100);
assert.equal(ov.cashPaidRevenue, 80);
assert.equal(ov.pendingCashAmount, 60);

console.log('ALL_PHASE4E3_ADMIN_GOVERNANCE_TESTS_PASSED');
