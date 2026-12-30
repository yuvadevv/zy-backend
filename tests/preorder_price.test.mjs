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




async function placeOrder(S, productId, key) {
  let r = await call('POST', '/api/food/orders/create', { token: S, body: { items: [{ productId, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: key, pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.equal(r.status < 300, true, 'order failed: ' + JSON.stringify(r.json)); const c = r.data;
  const tot = c.grandTotal ?? c.checkout?.grandTotal ?? c.checkout?.grand_total ?? c.total;
  return { c, tot };
}

test('pre-order price applies before event day, event day price after; staff edits validated', async () => {
  const d = env.DB.raw; const now = Date.now(); const ADMIN = 'dev_admin';
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id) VALUES
    ('test_student_pp1','R5PP1','Asha','9000000021','pp1@x.com','COL-001','b','y','s','A','active',${now},${now},'blk')`);
  safe(`UPDATE students SET academic_profile_completed = 1`);
  const S = 'test_student_pp1';

  let r = await call('POST', '/api/admin/food/vendors/create', { token: ADMIN, body: { name: 'Price Stall', email: 'pp@example.com', category: 'canteen' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); const V = r.data.vendor.id;
  const mk = (extra) => call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId: V, name: 'Biryani', price: 100, stock: 20, category_id: 'biryani', dietary: 'veg', ...extra } });

  // validation: pre-order price must be below the event day price
  r = await mk({ preorderPrice: 120 }); assert.equal(r.status, 400, 'pre-order price above event price accepted');
  r = await mk({ preorderPrice: -5 }); assert.equal(r.status, 400, 'negative pre-order price accepted');
  r = await mk({ preorderPrice: 80 }); assert.equal(r.status, 201, JSON.stringify(r.json)); const dish = r.data.item.id;
  assert.equal(r.data.item.preorder_price, 80);

  // no event-day start set yet: nothing changes for students (safe default), both prices still reported
  const prod = async () => (await call('GET', '/api/food/products')).data.products.find((p) => p.id === dish);
  let p = await prod();
  assert.equal(p.price, 100); assert.equal(p.pricePhase, 'event'); assert.equal(p.preorderPrice, 80); assert.equal(p.eventDayPrice, 100);

  // owner sets the event day to a future date: pre-order phase
  r = await call('PUT', '/api/admin/kreya27/config', { token: ADMIN, body: { config: { pricing: { eventDayAt: Date.now() + 5 * 86400000 } } } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  p = await prod(); assert.equal(p.pricePhase, 'preorder'); assert.equal(p.price, 80); assert.equal(p.eventDayPrice, 100);
  let o = await placeOrder(S, dish, 'pp_1'); assert.equal(env.DB.raw.prepare('SELECT price_phase FROM food_order_items ORDER BY created_at DESC LIMIT 1').get().price_phase, 'preorder'); assert.equal(o.tot, 82, 'pre-order total should be 80 + 2 fee, got ' + JSON.stringify(o.c).slice(0, 200));
  r = await call('GET', '/api/admin/food/menu-items', { token: ADMIN });
  const row = r.data.items.find((i) => i.id === dish); assert.equal(row.preorder_price, 80); assert.equal(row.price, 100); assert.equal(row.live_price, 80); assert.equal(row.price_phase, 'preorder');
  assert.ok(r.data.eventDayAt > Date.now());

  // event day arrives: event day price
  r = await call('PUT', '/api/admin/kreya27/config', { token: ADMIN, body: { config: { pricing: { eventDayAt: Date.now() - 60000 } } } });
  p = await prod(); assert.equal(p.pricePhase, 'event'); assert.equal(p.price, 100);
  o = await placeOrder(S, dish, 'pp_2'); assert.equal(env.DB.raw.prepare('SELECT price_phase FROM food_order_items ORDER BY created_at DESC, rowid DESC LIMIT 1').get().price_phase, 'event'); assert.equal(o.tot, 102, 'event day total should be 100 + 2 fee, got ' + JSON.stringify(o.c).slice(0, 200));

  // staff edits: cannot push event price below the pre-order price, can clear / change the pre-order price
  r = await call('PATCH', '/api/admin/food/menu-items/' + dish, { token: ADMIN, body: { price: 70 } }); assert.equal(r.status, 400, 'event price below pre-order accepted');
  r = await call('PATCH', '/api/admin/food/menu-items/' + dish, { token: ADMIN, body: { preorderPrice: 90 } }); assert.equal(r.status, 200); assert.equal(r.data.item.preorder_price, 90);
  r = await call('PATCH', '/api/admin/food/menu-items/' + dish, { token: ADMIN, body: { preorderPrice: 150 } }); assert.equal(r.status, 400, 'pre-order above event accepted on edit');
  r = await call('PATCH', '/api/admin/food/menu-items/' + dish, { token: ADMIN, body: { price: 95, preorderPrice: 60 } }); assert.equal(r.status, 200); assert.equal(r.data.item.price, 95); assert.equal(r.data.item.preorder_price, 60);
  r = await call('PATCH', '/api/admin/food/menu-items/' + dish, { token: ADMIN, body: { preorderPrice: null } }); assert.equal(r.status, 200); assert.equal(r.data.item.preorder_price, null);
  p = await prod(); assert.equal(p.preorderPrice, null); assert.equal(p.price, 95); assert.equal(p.pricePhase, 'event');

  // dishes with no pre-order price are never affected, even in the pre-order phase
  r = await call('PUT', '/api/admin/kreya27/config', { token: ADMIN, body: { config: { pricing: { eventDayAt: Date.now() + 5 * 86400000 } } } });
  p = await prod(); assert.equal(p.price, 95); assert.equal(p.pricePhase, 'event');
});
