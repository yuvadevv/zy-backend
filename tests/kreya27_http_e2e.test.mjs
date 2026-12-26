// Full HTTP-level end-to-end run of KREYA'27 through the real worker (routes, auth, payment, pickup) on a throwaway SQLite DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { invalidateKreyaCache } from '../backend/worker/src/services/kreya27Service.js';
import worker from '../backend/worker/src/index.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const raw = fs.readFileSync(new URL('../schema_utf8.sql', import.meta.url), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).join('\n');
  for (const stmt of raw.split(/\n(?=CREATE (?:TABLE|INDEX|UNIQUE INDEX|VIEW|TRIGGER) )/)) { try { sql.exec(stmt.trim()); } catch { /* stale dump bits */ } }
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

const env = { DB: makeDB(), ENVIRONMENT: 'development', PAYMENT_MODE: 'mock' };
const call = async (method, path, { token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await worker.fetch(new Request('http://t' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, data: json?.data };
};
const ADMIN = 'dev_admin';
const S1 = 'test_student_one', S2 = 'test_student_two';
const log = [];
const step = (n, ok) => log.push(`${ok ? 'PASS' : 'FAIL'}  ${n}`);

test('KREYA27 end to end over HTTP', async () => {
  const d = env.DB.raw; const now = Date.now();
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch (e) { console.log('seed skip:', e.message); } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id) VALUES
    ('${S1}','R1','Rahul Sharma','9000000001','s1@x.com','COL-001','b','y','s','A','active',${now},${now},'blk'),
    ('${S2}','R2','Priya Nair','9000000002','s2@x.com','COL-001','b','y','s','A','active',${now},${now},'blk')`);
  safe(`ALTER TABLE students ADD COLUMN academic_profile_completed INTEGER DEFAULT 0`);
  safe(`ALTER TABLE students ADD COLUMN avatar_url TEXT`);
  safe(`UPDATE students SET academic_profile_completed = 1`);

  // admin creates two stalls
  let r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'Dosa Corner', cuisine: 'South Indian', location: 'Main ground' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); step('admin creates stall 1', true);
  const st1 = r.data.stall.id;
  r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'Juice Bar', cuisine: 'Drinks' } });
  const st2 = r.data.stall.id; step('admin creates stall 2', r.status === 201);

  // admin adds dishes
  const mk = async (vendorId, name, price, cat) => (await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId, name, price, stock: 10, category_id: cat, dietary: 'veg' } }));
  r = await mk(st1, 'Masala Dosa', 60, 'south-indian'); assert.equal(r.status, 201, JSON.stringify(r.json)); const dosa = r.data.item.id;
  r = await mk(st2, 'Mango Juice', 40, 'beverages'); assert.equal(r.status, 201); const juice = r.data.item.id;
  step('admin adds dishes via food-hub endpoint', true);

  // admin config + banner
  r = await call('PUT', '/api/admin/kreya27/config', { token: ADMIN, body: { config: { notice: 'Welcome to KREYA', banners: [{ title: 'Big Day', theme: 'berry' }] } } });
  assert.equal(r.status, 200); step('admin saves banners/config', true);

  // student sees fest content (no login needed for stalls/event)
  r = await call('GET', '/api/kreya27/event'); assert.equal(r.data.event.banners[0].title, 'Big Day'); step('public event endpoint shows banner', true);
  r = await call('GET', '/api/food/vendors?scope=kreya27'); assert.equal(r.data.vendors.length, 2); step('public stalls list = 2 fest stalls', true);
  r = await call('GET', '/api/food/products?scope=kreya27'); assert.equal(r.data.products.length, 2); step('public dishes list = 2 fest dishes', true);
  r = await call('GET', '/api/food/products'); assert.equal(r.data.products.length, 0); step('campus food list excludes fest dishes', true);

  // student 1 orders from stall 1 (2 dosas) with mock payment
  r = await call('POST', '/api/food/orders/create', { token: S1, body: { items: [{ productId: dosa, quantity: 2 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'k1', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.ok(r.status === 200 || r.status === 201, `create order: ${r.status} ${JSON.stringify(r.json)}`);
  const ck = r.data;
  step('student creates fest order (payment pending)', true);
  const checkoutId = ck.checkoutId || ck.checkout?.id || ck.id;
  const rzp = ck.razorpayOrderId || ck.razorpay_order_id || ck.razorpay?.orderId || ck.payment?.providerOrderId || ck.paymentData?.providerOrderId;
  r = await call('POST', '/api/food/orders/verify-payment', { token: S1, body: { checkoutId, providerOrderId: rzp, providerPaymentId: 'pay_mock_1', providerSignature: 'mock' } });
  assert.equal(r.status, 200, `verify: ${JSON.stringify(r.json)}`); step('mock payment verified, order paid', true);

  // student 2 orders from both stalls
  r = await call('POST', '/api/food/orders/create', { token: S2, body: { items: [{ productId: dosa, quantity: 1 }, { productId: juice, quantity: 3 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'k2', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.ok(r.status === 200 || r.status === 201, `order2: ${JSON.stringify(r.json)}`);
  const c2 = r.data;
  r = await call('POST', '/api/food/orders/verify-payment', { token: S2, body: { checkoutId: c2.checkoutId || c2.checkout?.id || c2.id, providerOrderId: c2.razorpayOrderId || c2.razorpay_order_id || c2.razorpay?.orderId || c2.payment?.providerOrderId || c2.paymentData?.providerOrderId, providerPaymentId: 'pay_mock_2', providerSignature: 'mock' } });
  assert.equal(r.status, 200, JSON.stringify(r.json)); step('multi-stall order paid (split per stall)', true);

  // the app's public board/total caches live ~8s; skip the wait in the test
  invalidateKreyaCache();
  // admin monitoring
  r = await call('GET', '/api/admin/kreya27/orders', { token: ADMIN }); assert.equal(r.data.total, 3, JSON.stringify(r.data?.summary)); step('admin orders list = 3 orders (3 stall-orders)', true);
  r = await call('GET', `/api/admin/kreya27/orders?vendorId=${st2}`, { token: ADMIN }); assert.equal(r.data.total, 1); step('admin stall filter works', true);
  r = await call('GET', '/api/admin/kreya27/export', { token: ADMIN }); assert.equal(r.data.orders.length, 3); assert.ok(r.data.orders.every((o) => o.items.length)); step('excel export data has orders + items', true);
  r = await call('GET', '/api/admin/kreya27/overview', { token: ADMIN }); assert.equal(r.data.totals.orders, 3); assert.equal(r.data.totals.revenue, 300); step('overview totals ₹300 / 3 orders', true);

  // leaderboard
  r = await call('GET', '/api/kreya27/leaderboard', { token: S1 }); const top = r.data.top;
  assert.deepEqual(top.map((t) => [t.name, t.spent]), [['Priya N.', 180], ['Rahul S.', 120]]); assert.equal(r.data.me.rank, 2); step('top spenders board ranked + masked + my rank', true);
  r = await call('GET', '/api/kreya27/leaderboard'); assert.equal(r.status, 200); step('board readable without login', true);

  // stall flow: order → preparing → ready → collected via pickup code
  r = await call('GET', `/api/admin/kreya27/orders?vendorId=${st1}&search=Rahul`, { token: ADMIN }); const ord = r.data.orders[0];
  r = await call('PATCH', `/api/admin/food/orders/${ord.id}/status`, { token: ADMIN, body: { status: 'preparing', reason: 'e2e' } }); assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await call('PATCH', `/api/admin/food/orders/${ord.id}/status`, { token: ADMIN, body: { status: 'ready_for_pickup', reason: 'e2e' } }); assert.equal(r.status, 200);
  const otp = d.prepare('SELECT pickup_otp FROM food_orders WHERE id = ?').get(ord.id).pickup_otp;
  r = await call('POST', `/api/admin/food/orders/${ord.id}/verify-pickup`, { token: ADMIN, body: { code: otp } }); assert.equal(r.status, 200, JSON.stringify(r.json)); step('stall prepares → ready → pickup code verified → collected', true);
  r = await call('GET', `/api/admin/kreya27/orders?status=collected`, { token: ADMIN }); assert.equal(r.data.total, 1); step('collected filter reflects it', true);

  // pause stalls: dishes vanish, ordering refused
  await call('POST', '/api/admin/kreya27/ordering', { token: ADMIN, body: { open: false } });
  r = await call('GET', '/api/food/products?scope=kreya27'); assert.equal(r.data.products.length, 0);
  r = await call('POST', '/api/food/orders/create', { token: S1, body: { items: [{ productId: dosa, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'k3' } });
  assert.ok(r.status >= 400, `paused order should fail: ${r.status}`); step('master switch pauses menus and blocks new orders', true);

  // security: students cannot hit admin KREYA endpoints
  r = await call('GET', '/api/admin/kreya27/orders', { token: S1 }); assert.ok([401, 403].includes(r.status)); step('student blocked from admin KREYA API', true);
  r = await call('GET', '/api/admin/kreya27/orders'); assert.equal(r.status, 401); step('anonymous blocked from admin KREYA API', true);
});
test.after(() => console.log('\n' + log.join('\n')));
