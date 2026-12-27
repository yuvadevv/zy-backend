import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleAdminGetFoodOrders, handleAdminVerifyFoodPickup, handleAdminGetFoodOrderById, handleAdminExportFoodOrders, handleAdminGetFoodAnalytics } from '../backend/worker/src/routes/admin/food.js';
import { ensureFoodTables } from '../backend/worker/src/routes/food.js';

const raw = new DatabaseSync(':memory:');
const db = { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a),
  first: async () => raw.prepare(sql).get(...p) ?? null,
  all: async () => ({ results: raw.prepare(sql).all(...p) }),
  run: async () => { const r = raw.prepare(sql).run(...p); return { meta: { changes: Number(r.changes) } }; } }); return mk([]); }, async batch() { return []; } };
await ensureFoodTables(db);
const now = Date.now();
const ins = (id, vendor, otp) => raw.prepare(`INSERT INTO food_orders (id, order_number, token_number, student_id, student_name, student_phone, vendor_id, vendor_name, counter_location, payment_method, payment_status, order_status, subtotal, discount, grand_total, pickup_otp, pickup_qr_secret, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,'ONLINE_UPI','paid','ready_for_pickup',0,0,100,?,?,?,?)`)
  .run(id, 'N' + id, 'T' + id, 's1', 'Stu', '9999999999', vendor, vendor, 'C', otp, 'qr' + id, now, now);
ins('a', 'v1', '111111'); ins('b', 'v2', '222222');
const scoped = { admin: { id: 'x', role: 'sub_admin', permissions: ['food', 'foodvendor:v1'] } };
const boss = { admin: { id: 'y', role: 'super_admin', permissions: [] } };
const req = (body) => ({ url: 'http://x/api?status=all&dateRange=all', json: async () => body });

test('scoped staff sees only own counter orders', async () => {
  const r = await (await handleAdminGetFoodOrders(req(), { DB: db }, scoped)).json();
  assert.deepEqual(r.data.orders.map((o) => o.id), ['a']);
  const all = await (await handleAdminGetFoodOrders(req(), { DB: db }, boss)).json();
  assert.equal(all.data.orders.length, 2);
});
test('scoped staff cannot open or collect another counter order', async () => {
  assert.equal((await handleAdminGetFoodOrderById(req(), { DB: db }, scoped, 'b')).status, 404);
  assert.equal((await handleAdminVerifyFoodPickup(req({ code: '222222' }), { DB: db }, scoped, 'b')).status, 404);
  assert.equal((await handleAdminVerifyFoodPickup(req({ code: '111111' }), { DB: db }, scoped, 'a')).status, 200);
});
test('export is scoped too', async () => {
  const t = await (await handleAdminExportFoodOrders(req(), { DB: db }, scoped)).text();
  assert.ok(t.includes('Na') && !t.includes('Nb'));
});

test('analytics and pickup code are scoped for counter staff', async () => {
  const mine = await (await handleAdminGetFoodAnalytics({ url: 'http://x/api?days=14' }, { DB: db }, scoped)).json();
  assert.equal(mine.data.summary.totalOrders, 1);
  assert.deepEqual(mine.data.vendorComparison.map((v) => v.vendor_id), ['v1']);
  const all = await (await handleAdminGetFoodAnalytics({ url: 'http://x/api?days=14' }, { DB: db }, boss)).json();
  assert.equal(all.data.summary.totalOrders, 2);
  const list = await (await handleAdminGetFoodOrders(req(), { DB: db }, scoped)).json();
  assert.ok(list.data.orders[0].pickup_otp);   // staff see the code to match it against the student's screen
  const bossList = await (await handleAdminGetFoodOrders(req(), { DB: db }, boss)).json();
  assert.ok(bossList.data.orders[0].pickup_otp);
});

test('staff and admin order lists show the student branch, year, section and block', async () => {
  raw.exec(`CREATE TABLE branches (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE academic_years (id TEXT PRIMARY KEY, label TEXT);
            CREATE TABLE sections (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE blocks (id TEXT PRIMARY KEY, name TEXT);
            CREATE TABLE students (id TEXT PRIMARY KEY, roll_number TEXT, branch_id TEXT, study_year_id TEXT, section TEXT, block_id TEXT);
            INSERT INTO branches VALUES ('b1','CSE'); INSERT INTO academic_years VALUES ('y3','3rd Year'); INSERT INTO sections VALUES ('sa','A'); INSERT INTO blocks VALUES ('bk2','2');
            INSERT INTO students VALUES ('s1','21RCE001','b1','y3','sa','bk2');`);
  const staff = await (await handleAdminGetFoodOrders(req(), { DB: db }, scoped)).json();
  const o = staff.data.orders[0];
  assert.equal(o.student_branch, 'CSE'); assert.equal(o.student_year, '3rd Year');
  assert.equal(o.student_section, 'A'); assert.equal(o.student_block, '2'); assert.equal(o.student_roll_number, '21RCE001');
  const one = await (await handleAdminGetFoodOrderById(req(), { DB: db }, scoped, 'a')).json();
  assert.equal(one.data.order.student_block, '2');
});
