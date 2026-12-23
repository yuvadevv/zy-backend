import test from 'node:test';
import assert from 'node:assert/strict';
import { requireFoodTab, requirePermission, foodTabsFor } from '../backend/worker/src/middleware/adminAuth.js';

const ctx = (role, permissions) => ({ admin: { id: 'x', role, permissions } });
const denied = (r) => r instanceof Response && r.status === 403;

test('failed permission returns a Response (so the router stops)', async () => {
  assert.ok(denied(await requirePermission('vendors.edit')({}, {}, ctx('sub_admin', ['food']))));
  assert.ok(!(await requirePermission('vendors.edit')({}, {}, ctx('super_admin', []))  instanceof Response));
});
test('food staff with only orders+pickup', async () => {
  const c = ctx('sub_admin', ['food', 'food.orders', 'food.pickup']);
  assert.ok(!(await requireFoodTab(['orders', 'pickup'])({}, {}, c) instanceof Response));
  assert.ok(!(await requireFoodTab('pickup')({}, {}, c) instanceof Response));
  assert.ok(denied(await requireFoodTab('vendors')({}, {}, c)));
  assert.ok(denied(await requireFoodTab('audit')({}, {}, c)));
  assert.ok(!(await requireFoodTab('*')({}, {}, c) instanceof Response)); // any-food lookups allowed
});
test('plain "food" permission = all tabs, no food = none', async () => {
  assert.deepEqual(foodTabsFor(['food']), ['*']);
  assert.ok(!(await requireFoodTab('audit')({}, {}, ctx('sub_admin', ['food'])) instanceof Response));
  assert.ok(denied(await requireFoodTab('orders')({}, {}, ctx('sub_admin', ['orders', 'users']))));
  assert.ok(denied(await requireFoodTab('*')({}, {}, ctx('sub_admin', []))));
});
test('representative cannot reach food hub; super admin can', async () => {
  assert.ok(denied(await requireFoodTab('orders')({}, {}, ctx('representative', ['representative.orders.view']))));
  assert.ok(!(await requireFoodTab('audit')({}, {}, ctx('super_admin', [])) instanceof Response));
});

import { getFoodVendorScope } from '../backend/worker/src/middleware/adminAuth.js';
test('counter-scoped staff: scope parsed and limited to counter tabs', async () => {
  const c = ctx('sub_admin', ['food', 'food.orders', 'food.pickup', 'foodvendor:v1']);
  assert.deepEqual(getFoodVendorScope(c.admin), ['v1']);
  assert.equal(getFoodVendorScope(ctx('super_admin', ['foodvendor:v1']).admin), null);
  assert.ok(!(await requireFoodTab('orders')({}, {}, c) instanceof Response));
  assert.ok(!(await requireFoodTab('*')({}, {}, c) instanceof Response));
  // money/vendors/audit stay closed to scoped staff; their own counter's analytics is always open (data is scoped in the handler)
  const wide = ctx('sub_admin', ['food', 'foodvendor:v1']);
  assert.ok(!(await requireFoodTab('analytics')({}, {}, wide) instanceof Response));
  for (const t of ['vendors', 'reconciliation', 'audit', 'overview']) assert.ok(denied(await requireFoodTab(t)({}, {}, wide)), t);
});
