import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../backend/worker/src/index.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const raw = fs.readFileSync(new URL('./fixtures/schema_live.sql', import.meta.url), 'utf8');  // real table shapes dumped (schema only) from the live D1
  for (const stmt of raw.split(/;\n(?=CREATE )/)) { try { sql.exec(stmt.trim().replace(/;$/, '')); } catch (e) { console.log('schema skip:', e.message.slice(0, 80)); } }
  const wrap = (stmt, params = []) => ({
    bind: (...p) => wrap(stmt, p),
    async first() { return stmt.get(...params) ?? null; },
    async all() { return { results: stmt.all(...params) }; },
    async run() { const r = stmt.run(...params); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
    _stmt: stmt, _params: params,
  });
  return {
    prepare: (q) => wrap(sql.prepare(q)),
    async batch(list) { sql.exec('BEGIN'); try { const o = list.map((s) => { const r = s._stmt.run(...s._params); return { success: true, meta: { changes: Number(r.changes) } }; }); sql.exec('COMMIT'); return o; } catch (e) { sql.exec('ROLLBACK'); throw e; } },
    raw: sql,
  };
}

const env = { DB: makeDB(), ENVIRONMENT: 'development', PAYMENT_MODE: 'mock', GUEST_TOKEN_SECRET: 'test-guest-secret-123' };
const call = async (method, path, { token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await worker.fetch(new Request('http://t' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, data: json?.data ?? json };
};




test('KREYA guest pass: QR visitor orders without an account', async () => {
  const d = env.DB.raw; const ADMIN = 'dev_admin';
  d.exec('PRAGMA foreign_keys = OFF');
  let r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'Guest Grill' } }); const stall = r.data.stall.id;
  r = await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: stall, name: 'Grill Roll', price: 80, stock: 10, category_id: 'snacks', dietary: 'veg' } }); const dish = r.data.item.id;
  // a campus (non-fest) stall + dish: guests must not be able to order it
  r = await call('POST', '/api/admin/food/vendors/create', { token: ADMIN, body: { name: 'Campus Canteen', email: 'cc@example.com' } }); const campus = r.data.vendor.id;
  r = await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: campus, name: 'Campus Meal', price: 50, stock: 10, category_id: 'snacks', dietary: 'veg' } }); const campusDish = r.data.item.id;

  // 1. bad details are refused
  for (const bad of [{ name: '', college: 'X College', phone: '9876543210' }, { name: 'Ravi', college: '', phone: '9876543210' }, { name: 'Ravi', college: 'X College', phone: '12345' }, { name: 'Ravi<script>', college: 'X College', phone: '9876543210' }]) {
    r = await call('POST', '/api/kreya27/guest', { body: bad }); assert.equal(r.status, 400, JSON.stringify(bad));
  }
  // 2. a good one gets a pass (+91 and spaces are cleaned)
  r = await call('POST', '/api/kreya27/guest', { body: { name: '  Ravi  Kumar ', college: 'ABC Institute of Tech', phone: '+91 98765 43210' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); const G = r.data.token; assert.equal(r.data.guest.phone, '9876543210'); assert.equal(r.data.guest.name, 'Ravi Kumar');
  // 3. a forged / altered pass is rejected
  const forged = G.slice(0, -3) + 'abc'; r = await call('GET', '/api/food/orders', { token: forged }); assert.equal(r.status, 401, 'forged pass accepted');
  r = await call('GET', '/api/food/orders', { token: G.replace(/guest_[a-f0-9]{16}/, 'guest_0000000000000000') }); assert.equal(r.status, 401, 'pass for another guest id accepted');

  // 4. guests cannot order campus food
  r = await call('POST', '/api/food/orders/create', { token: G, body: { items: [{ productId: campusDish, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'g_c', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.equal(r.status, 403); assert.equal(r.json.error?.code || r.json.code, 'GUEST_FEST_ONLY');
  r = await call('POST', '/api/food/orders/create', { token: G, body: { items: [{ productId: dish, quantity: 1 }, { productId: campusDish, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'g_m', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.equal(r.status, 403, 'mixed cart accepted');

  // 5. guest orders a fest dish and pays
  r = await call('POST', '/api/food/orders/create', { token: G, body: { items: [{ productId: dish, quantity: 2 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'g_1', pickupSlot: { type: 'quick', minutes: 15 }, useCoins: true } });
  assert.equal(r.status < 300, true, JSON.stringify(r.json)); const x = r.data;
  const v = await call('POST', '/api/food/orders/verify-payment', { token: G, body: { checkoutId: x.checkoutId || x.checkout?.id || x.id, providerOrderId: x.razorpayOrderId || x.razorpay_order_id || x.razorpay?.orderId || x.payment?.providerOrderId || x.paymentData?.providerOrderId, providerPaymentId: 'pay_mock_guest1', providerSignature: 'mock' } });
  assert.equal(v.status, 200, JSON.stringify(v.json));

  // 6. the guest sees the order and its 6-digit pickup code; another guest does not
  r = await call('GET', '/api/food/orders', { token: G }); const list = r.data.orders || r.data;
  assert.equal(list.length, 1); const order = list[0]; assert.match(String(order.token_number || order.tokenNumber), /^F-\d+-\d+$/);
  r = await call('GET', `/api/food/orders/${order.id}`, { token: G }); assert.equal(r.status, 200);
  const g2 = (await call('POST', '/api/kreya27/guest', { body: { name: 'Sita', college: 'Other College', phone: '9123456780' } })).data.token;
  r = await call('GET', `/api/food/orders/${order.id}`, { token: g2 }); assert.notEqual(r.status, 200, "another guest could read someone else's order");
  r = await call('GET', '/api/food/orders', { token: g2 }); assert.equal((r.data.orders || r.data).length, 0);

  // 7. the stall sees who it is: name + college + phone
  const row = d.prepare('SELECT student_name, student_phone, student_id, discount, coin_discount FROM food_orders WHERE vendor_id = ?').get(stall);
  assert.equal(row.student_name, 'Ravi Kumar (ABC Institute of Tech)'); assert.equal(row.student_phone, '9876543210'); assert.match(row.student_id, /^guest_/); assert.equal(row.coin_discount || 0, 0);

  // 8. a guest pass does NOT work outside food (print, admin, profile)
  for (const [m, p] of [['GET', '/api/admin/kreya27/overview'], ['GET', '/api/admin/food/orders'], ['GET', '/api/orders']]) { r = await call(m, p, { token: G }); assert.ok(r.status >= 400, `${p} -> ${r.status}`); }
  // 9. the paused fest still refuses guests
  d.prepare("INSERT OR REPLACE INTO platform_settings (setting_key, setting_value, updated_at) VALUES ('kreya_orders_enabled','false',1)").run();
  r = await call('POST', '/api/food/orders/create', { token: G, body: { items: [{ productId: dish, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'g_p', pickupSlot: { type: 'quick', minutes: 15 } } }); assert.equal(r.status, 403);
  // 10. a phone can't mint endless passes
  d.prepare("DELETE FROM platform_settings WHERE setting_key='kreya_orders_enabled'").run();
  let last; for (let i = 0; i < 6; i++) last = await call('POST', '/api/kreya27/guest', { body: { name: 'Spam', college: 'X College', phone: '9000000099' } });
  assert.equal(last.status, 429);
});
