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

const env = { DB: makeDB(), ENVIRONMENT: 'development', PAYMENT_MODE: 'mock' };
const call = async (method, path, { token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await worker.fetch(new Request('http://t' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, data: json?.data ?? json };
};



test('KREYA: many stalls get unique stall numbers, tokens stay per stall', async () => {
  const d = env.DB.raw; const now = Date.now(); const ADMIN = 'dev_admin';
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  for (let i = 1; i <= 3; i++) safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id) VALUES ('test_student_m${i}','RM00${i}XX','S${i}','900000010${i}','m${i}@x.com','COL-001','b','y','s','A','active',${now},${now},'blk')`);
  safe(`UPDATE students SET academic_profile_completed = 1`);

  const stalls = [];
  for (let i = 1; i <= 12; i++) {
    const r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: `Stall ${i}`, cuisine: 'Food' } }); // no number typed: the system assigns one
    assert.equal(r.status, 201, 'create stall ' + i + ': ' + JSON.stringify(r.json)); stalls.push(r.data.stall);
  }
  const codes = stalls.map((s) => s.stall_code); assert.equal(new Set(codes).size, 12, 'stall numbers not unique: ' + codes);
  assert.deepEqual(codes.slice(0, 3), ['F-01', 'F-02', 'F-03']); assert.equal(codes[11], 'F-12');

  let r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'Clash', stall_code: 'F-05' } }); assert.equal(r.status, 409, 'duplicate stall number accepted on create');
  r = await call('PATCH', `/api/admin/kreya27/stalls/${stalls[0].id}`, { token: ADMIN, body: { stall_code: 'F-02' } }); assert.equal(r.status, 409, 'duplicate stall number accepted on update');
  r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'stall 3' } }); assert.equal(r.status, 409, 'duplicate stall name accepted');
  r = await call('PATCH', `/api/admin/kreya27/stalls/${stalls[0].id}`, { token: ADMIN, body: { stall_code: 'F-01', tagline: 'fine' } }); assert.equal(r.status, 200, 'keeping its own number must work');

  // each stall gets a dish; students order from different stalls; tokens carry their own stall number
  const dishes = [];
  for (const s of stalls.slice(0, 3)) {
    const m = await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: s.id, name: 'Dish ' + s.stall_code, price: 50, stock: 30, category_id: 'snacks', dietary: 'veg' } });
    assert.equal(m.status, 201, JSON.stringify(m.json)); dishes.push(m.data.item.id);
  }
  const order = async (stu, dish) => {
    const c = await call('POST', '/api/food/orders/create', { token: stu, body: { items: [{ productId: dish, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'm_' + stu + dish, pickupSlot: { type: 'quick', minutes: 15 } } });
    assert.equal(c.status < 300, true, JSON.stringify(c.json)); const x = c.data;
    const v = await call('POST', '/api/food/orders/verify-payment', { token: stu, body: { checkoutId: x.checkoutId || x.checkout?.id || x.id, providerOrderId: x.razorpayOrderId || x.razorpay_order_id || x.razorpay?.orderId || x.payment?.providerOrderId || x.paymentData?.providerOrderId, providerPaymentId: 'pay_mock_' + stu + dish, providerSignature: 'mock' } });
    assert.equal(v.status, 200, JSON.stringify(v.json));
  };
  await order('test_student_m1', dishes[0]); await order('test_student_m2', dishes[1]); await order('test_student_m3', dishes[2]); await order('test_student_m2', dishes[0]);
  const toks = d.prepare('SELECT vendor_name, token_number FROM food_orders ORDER BY created_at').all().map((o) => o.token_number);
  assert.deepEqual(toks, ['F-01-001', 'F-02-001', 'F-03-001', 'F-01-002']);

  // fest overview lists all 12 stalls for the owner
  r = await call('GET', '/api/admin/kreya27/overview', { token: ADMIN }); assert.equal(r.status, 200); assert.equal((r.data.stalls || []).length, 12);
});

test('stall order: new stalls go last, admin can reorder in one call, students see that order', async () => {
  const mk = async (name) => (await call('POST', '/api/admin/kreya27/stalls', { token: 'dev_admin', body: { name } })).data.stall.id;
  const a = await mk('Order A'); const b = await mk('Order B'); const c = await mk('Order C');
  let r = await call('GET', '/api/food/vendors?scope=kreya27');
  const names = () => (r.data.vendors || []).map((v) => v.name).filter((n) => n.startsWith('Order '));
  assert.deepEqual(names(), ['Order A', 'Order B', 'Order C'], 'new stalls appear in creation order');
  r = await call('POST', '/api/admin/kreya27/stall-order', { token: 'dev_admin', body: { ids: [c, a, b] } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await call('GET', '/api/food/vendors?scope=kreya27');
  assert.deepEqual(names(), ['Order C', 'Order A', 'Order B'], 'students see the new order');
  r = await call('POST', '/api/admin/kreya27/stall-order', { token: 'dev_admin', body: { ids: [] } });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/admin/kreya27/stall-order', { token: 'test_student_x', body: { ids: [a] } });
  assert.ok(r.status === 401 || r.status === 403, 'students cannot reorder');
});
