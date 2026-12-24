import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleCreateFoodOrder, handleStudentCancelFoodOrder, ensureFoodTables } from '../backend/worker/src/routes/food.js';

// Mini D1 on node:sqlite. batch() runs statements in one transaction like real D1.
const raw = new DatabaseSync(':memory:');
const mk = (sql, p = []) => ({
  bind: (...a) => mk(sql, a),
  first: async () => raw.prepare(sql).get(...p) ?? null,
  all: async () => ({ results: raw.prepare(sql).all(...p) }),
  run: async () => { const r = raw.prepare(sql).run(...p); return { meta: { changes: Number(r.changes) } }; },
  _run: () => raw.prepare(sql).run(...p),
});
const db = {
  prepare: (sql) => mk(sql),
  async batch(stmts) { raw.exec('BEGIN'); try { for (const s of stmts) s._run(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } return []; },
};
await ensureFoodTables(db);
const now = Date.now();
raw.exec(`CREATE TABLE IF NOT EXISTS platform_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT)`);
raw.exec(`CREATE TABLE IF NOT EXISTS sequences (prefix_key TEXT PRIMARY KEY, last_sequence INTEGER)`);
const sc = raw.prepare("select name from sqlite_master where name='students'").get();
if (!sc) raw.exec(`CREATE TABLE students (id TEXT PRIMARY KEY, name TEXT, roll_number TEXT, phone TEXT, email TEXT, avatar_url TEXT, college_id TEXT, branch_id TEXT, study_year_id TEXT, semester_id TEXT, section TEXT, block_id TEXT, academic_profile_completed INTEGER, account_status TEXT, created_at INTEGER, updated_at INTEGER)`);
for (const t of ['colleges', 'branches', 'academic_years', 'semesters', 'sections', 'blocks']) raw.exec(`CREATE TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY, name TEXT, label TEXT)`);
const STUDENTS = 10;
for (let i = 0; i < STUDENTS; i++) raw.prepare(`INSERT INTO students (id,name,roll_number,phone,college_id,branch_id,study_year_id,section,block_id,academic_profile_completed) VALUES (?,?,?,?,?,?,?,?,?,1)`).run('s' + i, 'S' + i, 'R' + i, '900000000' + i, 'c', 'b', 'y', 'A', 'bl');
raw.prepare(`INSERT INTO food_vendors (id,name,counter_location,status,is_accepting_orders,opening_hours,created_at,updated_at) VALUES ('v1','Shop','Counter','active',1,'00:00 - 23:59',?,?)`).run(now, now);
raw.prepare(`INSERT INTO food_vendors (id,name,counter_location,status,is_accepting_orders,opening_hours,created_at,updated_at) VALUES ('v2','Shop2','Counter2','active',1,'00:00 - 23:59',?,?)`).run(now, now);
const item = (id, v, stock) => raw.prepare(`INSERT INTO food_menu_items (id,vendor_id,name,price,category_id,dietary,is_available,stock,created_at,updated_at) VALUES (?,?,?,100,'c','veg',1,?,?,?)`).run(id, v, id, stock, now, now);
item('last', 'v1', 1); item('plenty', 'v2', 50); item('five', 'v1', 5);

const env = { DB: db, ENVIRONMENT: 'development', PAYMENT_MODE: 'mock' };
const place = (sid, items) => handleCreateFoodOrder(
  { json: async () => ({ items, paymentMethod: 'ONLINE_UPI', idempotencyKey: `k_${sid}_${Math.random()}` }) },
  env, { user: { id: sid, name: sid } });
const stock = (id) => raw.prepare('select stock,is_available from food_menu_items where id=?').get(id);

test('10 students race for the last portion: exactly one wins, stock never negative', async () => {
  const res = await Promise.all(Array.from({ length: STUDENTS }, (_, i) => place('s' + i, [{ productId: 'last', quantity: 1 }])));
  const codes = res.map((r) => r.status);
  assert.equal(codes.filter((c) => c === 200 || c === 201).length, 1, JSON.stringify(codes));
  assert.equal(codes.filter((c) => c === 409 || c === 400).length, STUDENTS - 1);
  assert.deepEqual({ ...stock('last') }, { stock: 0, is_available: 0 });
  assert.equal(raw.prepare("select count(*) c from food_order_items where product_id='last'").get().c, 1);
});

test('a loser in a multi-counter cart gets stock fully restored on the other counter', async () => {
  const before = stock('plenty').stock;
  const r = await place('s1', [{ productId: 'plenty', quantity: 2 }, { productId: 'last', quantity: 1 }]);
  assert.ok(r.status >= 400);
  assert.equal(stock('plenty').stock, before, 'plenty must be restored after the failed cart');
});

test('10 students want 5 portions (2 each): never oversells', async () => {
  const res = await Promise.all(Array.from({ length: STUDENTS }, (_, i) => place('s' + i, [{ productId: 'five', quantity: 2 }])));
  const won = res.filter((r) => r.status === 200 || r.status === 201).length;
  assert.equal(won, 2);
  assert.equal(stock('five').stock, 1);
});

test('tokens and order numbers stay unique under load', async () => {
  const res = await Promise.all(Array.from({ length: STUDENTS }, (_, i) => place('s' + i, [{ productId: 'plenty', quantity: 1 }])));
  assert.ok(res.every((r) => r.status === 200 || r.status === 201));
  const rows = raw.prepare("select token_number t, order_number n from food_orders where vendor_id='v2'").all();
  assert.equal(new Set(rows.map((r) => r.t)).size, rows.length, 'duplicate token');
  assert.equal(new Set(rows.map((r) => r.n)).size, rows.length, 'duplicate order number');
});

test('cancel gives the portion back, but never re-enables a dish the counter switched off', async () => {
  const o = raw.prepare("select id, student_id from food_orders where vendor_id='v2' limit 1").get();
  raw.prepare("update food_menu_items set is_available=0 where id='plenty'").run(); // counter staff switched the dish off
  const before = stock('plenty').stock;
  await handleStudentCancelFoodOrder({ json: async () => ({}) }, env, { user: { id: o.student_id } }, o.id);
  const after = stock('plenty');
  assert.equal(after.stock, before + 1);
  assert.equal(after.is_available, 0, 'cancel must not switch a staff-disabled dish back on');
});
