import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleAdminVerifyFoodPickup } from '../backend/worker/src/routes/admin/food.js';

const raw = new DatabaseSync(':memory:');
const db = { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a),
  first: async () => raw.prepare(sql).get(...p) ?? null,
  all: async () => ({ results: raw.prepare(sql).all(...p) }),
  run: async () => { const r = raw.prepare(sql).run(...p); return { meta: { changes: Number(r.changes) } }; } }); return mk([]); },
  async batch(st) { return []; } };
// ensureFoodTables creates the real schema; then we insert fixtures
const { ensureFoodTables } = await import('../backend/worker/src/routes/food.js');
await ensureFoodTables(db);
const now = Date.now();
const ins = (id, otp, status, pay, method) => raw.prepare(`INSERT INTO food_orders (id, order_number, token_number, student_id, student_name, student_phone, vendor_id, vendor_name, counter_location, payment_method, payment_status, order_status, subtotal, discount, grand_total, pickup_otp, pickup_qr_secret, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,0,100,?,?,?,?)`)
  .run(id, 'N' + id, 'T1', 's1', 'Stu', '9999999999', 'v1', 'V', 'C', method, pay, status, otp, 'qr_' + id, now, now);
ins('a', '123456', 'ready_for_pickup', 'paid', 'ONLINE_UPI');
ins('b', '222222', 'confirmed', 'pending', 'CASH_AT_COUNTER');
ins('c', '333333', 'payment_pending', 'pending', 'ONLINE_UPI');
ins('d', '444444', 'cancelled', 'failed', 'ONLINE_UPI');
const call = async (id, code) => {
  const res = await handleAdminVerifyFoodPickup({ json: async () => ({ code }) }, { DB: db }, { admin: { id: 'adm', role: 'super' } }, id);
  return { status: res.status, body: await res.json() };
};
test('wrong code refused', async () => { assert.equal((await call('a', '000000')).status, 403); });
test('bad format refused', async () => { assert.equal((await call('a', '12')).status, 400); });
test('correct code collects paid online order', async () => {
  const r = await call('a', '123456'); assert.equal(r.status, 200);
  assert.equal(raw.prepare(`SELECT order_status s FROM food_orders WHERE id='a'`).get().s, 'collected');
});
test('cannot reuse the code', async () => { assert.equal((await call('a', '123456')).status, 409); });
test('cash order becomes paid on verify', async () => {
  assert.equal((await call('b', '222222')).status, 200);
  assert.equal(raw.prepare(`SELECT payment_status s FROM food_orders WHERE id='b'`).get().s, 'paid');
});
test('unpaid online order must not be released', async () => { assert.equal((await call('c', '333333')).status, 402); });
test('cancelled order refused', async () => { assert.equal((await call('d', '444444')).status, 409); });
