// Printing order end to end over HTTP on a throwaway SQLite DB (never the live D1):
// student creates order -> payment created -> payment verified (mock gateway) -> order is visible to the student AND in the admin Orders list.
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

test('printing order: place -> pay -> visible in admin orders', async () => {
  const d = env.DB.raw; const now = Date.now();
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch (e) { console.log('seed skip:', e.message.slice(0, 90)); } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  // NO vendor on purpose: a print order must still go straight to admin Orders
  safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id) VALUES
    ('test_student_print','R9','Asha','9000000009','a@x.com','COL-001','b','y','s','A','active',${now},${now},'blk')`);
  safe(`UPDATE students SET academic_profile_completed = 1`);

  const S = 'test_student_print';
  console.log('student row:', JSON.stringify(d.prepare('SELECT id,roll_number,college_id,branch_id,study_year_id,section,block_id,academic_profile_completed,user_type FROM students').all()));
  const items = [{ serviceType: 'custom', manualId: null, documentId: 'doc-e2e-0001', fileName: 'notes.pdf', pages: 12, printOptions: { copies: 1, singleSided: true, color: false, bindingType: 'none', paperSize: 'a4', pages: 12 } }];
  let r = await call('POST', '/api/orders', { token: S, body: { items, deliveryDetails: { mode: 'PICKUP', locationName: 'Campus Quick Print — Campus Xerox Shop' }, fulfilmentMode: 'quick_print' } });
  console.log('create order ->', r.status, JSON.stringify(r.json).slice(0, 300));
  assert.equal(r.status < 300, true, 'order creation failed: ' + JSON.stringify(r.json));
  const orderId = r.data.orderId; assert.ok(orderId);

  r = await call('POST', '/api/payments/create', { token: S, body: { orderId } });
  console.log('create payment ->', r.status, JSON.stringify(r.json).slice(0, 300));
  assert.equal(r.status < 300, true, 'payment creation failed: ' + JSON.stringify(r.json));
  assert.equal(r.data.keyId, 'mock_key');

  r = await call('POST', '/api/payments/verify', { token: S, body: { providerOrderId: r.data.providerOrderId, providerPaymentId: 'mock_txn_1' } });
  console.log('verify payment ->', r.status, JSON.stringify(r.json).slice(0, 300));
  assert.equal(r.status < 300, true, 'verify failed: ' + JSON.stringify(r.json));

  r = await call('GET', '/api/orders', { token: S });
  const mine = (r.data.orders || r.data);
  assert.ok(Array.isArray(mine) && mine.length === 1, 'student cannot see the order');
  console.log('student order status:', mine[0].status, mine[0].payment_status);

  r = await call('GET', '/api/admin/orders', { token: 'dev_admin' });
  console.log('admin orders ->', r.status, JSON.stringify(r.json).slice(0, 400));
  const list = r.data.orders || r.data.items || r.data;
  assert.ok(Array.isArray(list) && list.length >= 1, 'order missing from admin Orders');
  assert.equal(list[0].paymentStatus, 'paid');
  const one = await call('GET', '/api/admin/orders/' + list[0].publicId, { token: 'dev_admin' });
  assert.equal(one.status, 200, 'admin order detail failed: ' + JSON.stringify(one.json).slice(0, 200));
  console.log('admin order detail OK, vendor =', JSON.stringify(list[0].vendor ?? list[0].vendorId ?? null));
});
