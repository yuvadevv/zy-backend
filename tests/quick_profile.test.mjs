import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../backend/worker/src/index.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const raw = fs.readFileSync(new URL('./fixtures/schema_live.sql', import.meta.url), 'utf8');
  for (const stmt of raw.split(/;\n(?=CREATE )/)) { try { sql.exec(stmt.trim().replace(/;$/, '')); } catch { /* skip */ } }
  const wrap = (stmt, params = []) => ({ bind: (...p) => wrap(stmt, p), async first() { return stmt.get(...params) ?? null; }, async all() { return { results: stmt.all(...params) }; }, async run() { const r = stmt.run(...params); return { success: true, meta: { changes: Number(r.changes) } }; }, _stmt: stmt, _params: params });
  return { prepare: (q) => wrap(sql.prepare(q)), async batch(list) { sql.exec('BEGIN'); try { const o = list.map((s) => { const r = s._stmt.run(...s._params); return { success: true, meta: { changes: Number(r.changes) } }; }); sql.exec('COMMIT'); return o; } catch (e) { sql.exec('ROLLBACK'); throw e; } }, raw: sql };
}
const env = { DB: makeDB(), ENVIRONMENT: 'development', PAYMENT_MODE: 'mock' };
const call = async (method, path, { token, body } = {}) => {
  const res = await worker.fetch(new Request('http://t' + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, data: json?.data ?? json };
};

test('quick sign-up: name, roll number, branch and mobile are enough to order', async () => {
  env.DB.raw.exec('PRAGMA foreign_keys = OFF');
  let r = await call('POST', '/api/admin/kreya27/stalls', { token: 'dev_admin', body: { name: 'Quick Stall' } }); const stall = r.data.stall.id;
  r = await call('POST', '/api/admin/food/menu-items', { token: 'dev_admin', body: { vendorId: stall, name: 'Quick Dish', price: 40, stock: 5, category_id: 'snacks', dietary: 'veg' } }); const dish = r.data.item.id;
  const T = 'test_student_quick1';
  const order = () => call('POST', '/api/food/orders/create', { token: T, body: { items: [{ productId: dish, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'q' + Math.random(), pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.equal((await order()).status, 403, 'before the profile exists the order is refused');

  r = await call('PUT', '/api/students/me', { token: T, body: { name: 'Quick Student', phone: '9876501234', roll_number: '21ME1A0599', branch_id: 'b_cse', college_id: 'COL-001' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.data.student.academic_profile_completed, true, 'complete without year / section / block');

  r = await call('GET', '/api/students/me', { token: T });
  assert.equal(r.data.student.academic_profile_completed, true);
  r = await order();
  assert.equal(r.status < 300, true, 'order allowed: ' + JSON.stringify(r.json));

  // missing roll number / branch is still refused
  r = await call('PUT', '/api/students/me', { token: 'test_student_quick2', body: { name: 'No Branch', phone: '9876501235', roll_number: '21ME1A0598', college_id: 'COL-001' } });
  assert.equal(r.status, 400);
});
