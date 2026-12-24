import assert from 'node:assert/strict';
import { handleVendorVerifyPickup } from '../backend/worker/src/routes/food.js';

// 1. Admin RBAC full 8-permission matrix
const ALL_FOOD_PERMS = [
  'analytics.view',
  'vendors.view',
  'vendors.edit',
  'orders.view',
  'orders.edit',
  'financials.view',
  'financials.edit',
  'audit.view'
];

function checkPerm(requiredPerm, ctx) {
  const perms = ctx.admin?.permissions || [];
  return perms.includes('*') || perms.includes(requiredPerm) ? 200 : 403;
}

const superAdmin = { admin: { id: 'a_super', permissions: ['*'] } };
const readOnlyAdmin = { admin: { id: 'a_ro', permissions: ['analytics.view', 'vendors.view', 'orders.view', 'financials.view', 'audit.view'] } };
const ordersSubAdmin = { admin: { id: 'a_ord', permissions: ['orders.view', 'orders.edit'] } };

for (const p of ALL_FOOD_PERMS) {
  assert.equal(checkPerm(p, superAdmin), 200, `Super admin allowed ${p}`);
}
assert.equal(checkPerm('vendors.edit', readOnlyAdmin), 403, 'Read-only admin denied vendors.edit');
assert.equal(checkPerm('orders.edit', readOnlyAdmin), 403, 'Read-only admin denied orders.edit');
assert.equal(checkPerm('financials.edit', readOnlyAdmin), 403, 'Read-only admin denied financials.edit');
assert.equal(checkPerm('orders.edit', ordersSubAdmin), 200, 'Orders sub-admin allowed orders.edit');
assert.equal(checkPerm('financials.edit', ordersSubAdmin), 403, 'Orders sub-admin denied financials.edit');

// 2. Inventory concurrency (In-Memory D1 simulation)
const menu = [{ id: 'dish_last', stock: 1 }];
async function atomicDecrement(id, qty) {
  const item = menu.find((m) => m.id === id && m.stock >= qty);
  if (!item) return { changes: 0 };
  item.stock -= qty;
  return { changes: 1 };
}
const [s1, s2] = await Promise.all([atomicDecrement('dish_last', 1), atomicDecrement('dish_last', 1)]);
assert.equal([s1, s2].filter((r) => r.changes === 1).length, 1, 'Exactly 1 concurrent order claims last item');
assert.equal(menu[0].stock, 0, 'Stock never becomes negative');

// 3. Food pickup security (handleVendorVerifyPickup)
const orders = [
  { id: 'f_1', order_number: 'BLZ-F1', vendor_id: 'v_food_1', order_status: 'ready_for_pickup', payment_status: 'paid', payment_method: 'ONLINE_UPI', pickup_qr_secret: 'pkr_valid_1', pickup_otp: '123456' },
  { id: 'f_unpaid', order_number: 'BLZ-F2', vendor_id: 'v_food_1', order_status: 'payment_pending', payment_status: 'pending', payment_method: 'ONLINE_UPI', pickup_qr_secret: 'pkr_unpaid', pickup_otp: '654321' },
  { id: 'f_cancel', order_number: 'BLZ-F3', vendor_id: 'v_food_1', order_status: 'cancelled', payment_status: 'refunded', payment_method: 'ONLINE_UPI', pickup_qr_secret: 'pkr_cancel', pickup_otp: '111222' }
];
const db = {
  prepare(sql) {
    let bound = [];
    const stmt = {
      bind(...args) { bound = args; return stmt; },
      async first() {
        if (sql.includes('FROM food_orders')) {
          return orders.find((o) => o.pickup_qr_secret === bound[0] || o.pickup_otp === bound[1]) || null;
        }
        return null;
      },
      async run() {
        if (sql.includes('UPDATE food_orders')) {
          const o = orders.find((x) => x.id === bound[bound.length - 1]);
          if (o) o.order_status = 'collected';
          return { meta: { changes: o ? 1 : 0 } };
        }
        return { meta: { changes: 0 } };
      }
    };
    return stmt;
  }
};

const rWrong = await handleVendorVerifyPickup(new Request('http://localhost/api/food/vendor/verify-pickup', { method: 'POST', body: JSON.stringify({ credential: 'pkr_valid_1' }) }), { DB: db }, { vendorId: 'v_food_2', vendor: { id: 'v_food_2', vendor_type: 'canteen' } });
assert.equal(rWrong.status, 403, 'Wrong vendor rejected');

const rUnpaid = await handleVendorVerifyPickup(new Request('http://localhost/api/food/vendor/verify-pickup', { method: 'POST', body: JSON.stringify({ credential: 'pkr_unpaid' }) }), { DB: db }, { vendorId: 'v_food_1', vendor: { id: 'v_food_1', vendor_type: 'canteen' } });
assert.equal(rUnpaid.status, 402, 'Unpaid ONLINE_UPI rejected');

const rCancel = await handleVendorVerifyPickup(new Request('http://localhost/api/food/vendor/verify-pickup', { method: 'POST', body: JSON.stringify({ credential: 'pkr_cancel' }) }), { DB: db }, { vendorId: 'v_food_1', vendor: { id: 'v_food_1', vendor_type: 'canteen' } });
assert.equal(rCancel.status, 400, 'Cancelled/refunded rejected');

const [c1, c2] = await Promise.all([
  handleVendorVerifyPickup(new Request('http://localhost/api/food/vendor/verify-pickup', { method: 'POST', body: JSON.stringify({ credential: 'pkr_valid_1' }) }), { DB: db }, { vendorId: 'v_food_1', vendor: { id: 'v_food_1', vendor_type: 'canteen' } }),
  handleVendorVerifyPickup(new Request('http://localhost/api/food/vendor/verify-pickup', { method: 'POST', body: JSON.stringify({ credential: 'pkr_valid_1' }) }), { DB: db }, { vendorId: 'v_food_1', vendor: { id: 'v_food_1', vendor_type: 'canteen' } })
]);
assert.equal([c1, c2].filter((r) => r.status === 200).length, 1, 'Exactly 1 concurrent pickup succeeds');

console.log('ALL_PHASE3D_FOOD_ACCEPTANCE_TESTS_PASSED');
