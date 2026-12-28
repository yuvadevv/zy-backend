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



test('create a campus stall, add dishes + combo, student orders, admin sees it', async () => {
  const d = env.DB.raw; const now = Date.now(); const ADMIN = 'dev_admin';
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id) VALUES
    ('test_student_st1','R5STUD1','Asha','9000000011','st1@x.com','COL-001','b','y','s','A','active',${now},${now},'blk')`);
  safe(`UPDATE students SET academic_profile_completed = 1`);

  // 1. owner creates the stall
  let r = await call('POST', '/api/admin/food/vendors/create', { token: ADMIN, body: { name: 'Test Tiffins', email: 'tiffins@example.com', category: 'canteen' } });
  assert.equal(r.status, 201, 'stall creation failed: ' + JSON.stringify(r.json)); const V = r.data.vendor.id;
  r = await call('POST', '/api/admin/food/vendors/create', { token: ADMIN, body: { name: 'test tiffins', email: 'other@example.com' } }); assert.equal(r.status, 409, 'duplicate stall name accepted');
  r = await call('POST', '/api/admin/food/vendors/create', { token: ADMIN, body: { name: 'X', email: 'not-an-email' } }); assert.equal(r.status, 400, 'bad email accepted');

  // 2. dishes linked to that stall (validation too)
  const mk = async (name, price, cat, stock = 20) => (await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: V, name, price, stock, category_id: cat, dietary: 'veg', image: '/images/food/veg_fried_rice.webp' } }));
  r = await mk('Idli', 40, 'south-indian'); assert.equal(r.status, 201, JSON.stringify(r.json)); const idli = r.data.item.id;
  r = await mk('Vada', 30, 'south-indian'); assert.equal(r.status, 201); const vada = r.data.item.id;
  r = await mk('Idli', 40, 'south-indian'); assert.equal(r.status, 409, 'duplicate dish name accepted');
  r = await mk('Bad', 40, 'not-a-category'); assert.equal(r.status, 400, 'invalid category accepted');
  r = await mk('Free', 0, 'snacks'); assert.equal(r.status, 400, 'zero price accepted');
  r = await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: 'fv_missing', name: 'Ghost', price: 10, stock: 5, category_id: 'snacks' } }); assert.equal(r.status, 404, 'dish for a missing stall accepted');

  // 3. a combo of two of the stall's dishes
  r = await call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: V, name: 'Idli + Vada', price: 60, stock: 10, category_id: 'meals', comboItems: [{ id: idli, qty: 1 }, { id: vada, qty: 1 }] } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); const combo = r.data.item.id;

  // 4. students see the stall and its dishes (combo flagged with savings)
  r = await call('GET', '/api/food/vendors'); assert.ok((r.data.vendors || []).some((v) => v.id === V), 'new stall not visible to students');
  r = await call('GET', '/api/food/products'); const mine = (r.data.products || []).filter((p) => p.vendorId === V);
  assert.equal(mine.length, 3, 'expected 3 dishes, got ' + mine.length);
  const cp = mine.find((p) => p.id === combo); assert.ok(cp.isCombo && cp.comboSavings === 10 && cp.comboItems.length === 2, 'combo not linked correctly');

  // 5. student orders the combo online (fee 4.9 added) and pays
  const S = 'test_student_st1';
  r = await call('POST', '/api/food/orders/create', { token: S, body: { items: [{ productId: combo, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'st_1', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.equal(r.status < 300, true, 'order failed: ' + JSON.stringify(r.json)); const c = r.data;
  const tot = c.grandTotal ?? c.checkout?.grandTotal ?? c.checkout?.grand_total ?? c.total; assert.equal(tot, 64.9, 'total should be 60 + 4.9 fee, got ' + JSON.stringify(c).slice(0, 300));
  const v = await call('POST', '/api/food/orders/verify-payment', { token: S, body: { checkoutId: c.checkoutId || c.checkout?.id || c.id, providerOrderId: c.razorpayOrderId || c.razorpay_order_id || c.razorpay?.orderId || c.payment?.providerOrderId || c.paymentData?.providerOrderId, providerPaymentId: 'pay_mock_st1', providerSignature: 'mock' } });
  assert.equal(v.status, 200, 'payment verify failed: ' + JSON.stringify(v.json));

  // 6. the order shows up for the admin, stock went down, money adds up
  r = await call('GET', '/api/admin/food/orders?limit=20', { token: ADMIN });
  const list = r.data.orders || r.data.items || []; assert.ok(list.some((o) => o.vendor_id === V && o.payment_status === 'paid'), 'order missing from admin food orders');
  const idliRow = d.prepare('SELECT stock FROM food_menu_items WHERE id = ?').get(combo); assert.equal(idliRow.stock, 9, 'combo stock not reduced');
  r = await call('GET', '/api/admin/food/money/summary', { token: ADMIN });
  const st = r.data.stalls.find((s) => s.vendorId === V); assert.equal(st.orders, 1); assert.equal(st.stallEarns, 60); assert.equal(st.platformFees, 4.9); assert.equal(st.balanceDue, 60);
});
