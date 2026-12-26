// Drives the real KREYA'27 + food route handlers against a throwaway in-memory SQLite DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleGetFoodProducts, handleGetFoodVendors, handleGetFoodCategories } from '../backend/worker/src/routes/food.js';
import {
  handleAdminKreyaCreateStall, handleAdminKreyaUpdateStall, handleAdminKreyaOverview, handleAdminKreyaOrders,
  handleAdminKreyaExport, handleAdminKreyaSetOrdering, handleKreyaEvent, handleKreyaLeaderboard, handleAdminKreyaSaveConfig,
} from '../backend/worker/src/routes/kreya27.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const wrap = (stmt, params = []) => ({
    bind: (...p) => wrap(stmt, p),
    async first() { return stmt.get(...params) ?? null; },
    async all() { return { results: stmt.all(...params) }; },
    async run() { const r = stmt.run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
    _stmt: stmt, _params: params,
  });
  return {
    prepare: (q) => wrap(sql.prepare(q)),
    async batch(list) { sql.exec('BEGIN'); try { const o = list.map((s) => { const r = s._stmt.run(...s._params); return { meta: { changes: Number(r.changes) } }; }); sql.exec('COMMIT'); return o; } catch (e) { sql.exec('ROLLBACK'); throw e; } },
    exec: (q) => sql.exec(q), raw: sql,
  };
}
const req = (path, body, method = 'GET') => new Request('http://x' + path, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) });
const j = async (res) => (await res.json()).data;
const ctx = { admin: { id: 'adm1', email: 'a@b.c', role: 'super_admin', permissions: ['*'] } };

test('fest stalls are separate from campus counters end to end', async () => {
  const db = makeDB();
  db.exec(`CREATE TABLE IF NOT EXISTS platform_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_at INTEGER, updated_by TEXT);
           CREATE TABLE IF NOT EXISTS vendors (id TEXT PRIMARY KEY, name TEXT, email TEXT, created_at INTEGER);
           CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, full_name TEXT, user_type TEXT);`);
  const env = { DB: db, ENVIRONMENT: 'development' };

  // 1. admin creates a fest stall (this also self-heals the schema on a fresh DB)
  const created = await j(await handleAdminKreyaCreateStall(req('/s', { name: 'Dosa Corner', cuisine: 'South Indian', tagline: 'Crispy', location: 'Main ground', banner: 'https://x.test/b.jpg' }, 'POST'), env, ctx));
  const id = created.stall.id;
  assert.equal(created.stall.event_scope, 'kreya27');
  const dup = await handleAdminKreyaCreateStall(req('/s', { name: 'dosa corner' }, 'POST'), env, ctx);
  assert.equal(dup.status, 409);

  // 2. a campus counter + one dish at each
  const now = Date.now();
  db.exec(`INSERT INTO food_vendors (id,name,vendor_type,counter_location,status,onboarding_status,created_at,updated_at) VALUES ('campus1','Chopsticks','canteen','Block A','active','approved',${now},${now})`);
  const dish = (i, v, n, c) => db.exec(`INSERT INTO food_menu_items (id,vendor_id,name,description,price,category_id,dietary,stock,is_available,created_at,updated_at) VALUES ('${i}','${v}','${n}','',60,'${c}','veg',20,1,${now},${now})`);
  dish('d1', id, 'Masala Dosa', 'south-indian'); dish('d2', 'campus1', 'Veg Biryani', 'biryani');

  // 3. scoping: campus list never shows fest stuff and vice versa
  const names = async (h, qs) => (await j(await h(req('/x' + qs), env, {})));
  assert.deepEqual((await names(handleGetFoodProducts, '')).products.map((p) => p.name), ['Veg Biryani']);
  assert.deepEqual((await names(handleGetFoodProducts, '?scope=kreya27')).products.map((p) => p.name), ['Masala Dosa']);
  assert.equal((await names(handleGetFoodProducts, '?scope=all')).products.length, 2);
  const stalls = (await names(handleGetFoodVendors, '?scope=kreya27')).vendors;
  assert.deepEqual(stalls.map((s) => [s.name, s.tagline, s.cuisine, s.bannerUrl]), [['Dosa Corner', 'Crispy', 'South Indian', 'https://x.test/b.jpg']]);
  assert.deepEqual((await names(handleGetFoodVendors, '')).vendors.map((v) => v.name), ['Chopsticks']);
  assert.deepEqual((await names(handleGetFoodCategories, '?scope=kreya27')).categories.map((c) => c.id), ['south-indian']);

  // 4. master switch closes the stall for ordering and hides it from the product list
  const off = await j(await handleAdminKreyaSetOrdering(req('/o', { open: false }, 'POST'), env, ctx));
  assert.equal(off.stalls, 1);
  assert.equal((await names(handleGetFoodProducts, '?scope=kreya27')).products.length, 0);
  await handleAdminKreyaSetOrdering(req('/o', { open: true }, 'POST'), env, ctx);
  const upd = await j(await handleAdminKreyaUpdateStall(req('/s', { tagline: 'Hot & fresh', isAccepting: true }, 'PATCH'), env, ctx, id));
  assert.equal(upd.stall.stall_tagline, 'Hot & fresh');
  assert.equal((await handleAdminKreyaUpdateStall(req('/s', { x: 1 }, 'PATCH'), env, ctx, 'campus1')).status, 404);

  // 5. paid orders feed admin views + leaderboard (campus orders excluded)
  const order = (oid, st, name, v, vn, pay, ord, total) => db.raw.prepare(`INSERT INTO food_orders (id,order_number,token_number,student_id,student_name,student_phone,vendor_id,vendor_name,counter_location,payment_method,payment_status,order_status,subtotal,discount,grand_total,pickup_otp,pickup_qr_secret,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'loc','ONLINE_UPI',?,?,?,0,?,'123456',?, ?, ?)`).run(oid, 'ORD' + oid, 'T' + oid, st, name, '90000', v, vn, pay, ord, total, total, 'qr' + oid, now, now);
  order('o1', 's1', 'Rahul Sharma', id, 'Dosa Corner', 'paid', 'preparing', 120);
  order('o2', 's2', 'Priya Nair', id, 'Dosa Corner', 'paid', 'collected', 300);
  order('o3', 's1', 'Rahul Sharma', 'campus1', 'Chopsticks', 'paid', 'collected', 9999);
  db.raw.prepare(`INSERT INTO food_order_items (id,order_id,product_id,product_name,unit_price,quantity,item_total,created_at) VALUES ('i1','o1','d1','Masala Dosa',60,2,120,${now})`).run();

  const ov = await j(await handleAdminKreyaOverview(req('/ov'), env, ctx));
  assert.equal(ov.totals.orders, 2); assert.equal(ov.totals.revenue, 420);
  assert.equal(ov.stalls[0].orders, 2); assert.equal(ov.topItems[0].name, 'Masala Dosa');
  const ol = await j(await handleAdminKreyaOrders(req('/orders?status=collected'), env, ctx));
  assert.equal(ol.total, 1); assert.equal(ol.orders[0].student_name, 'Priya Nair');
  const all = await j(await handleAdminKreyaOrders(req('/orders'), env, ctx));
  assert.equal(all.total, 2); assert.equal(all.orders.find((o) => o.id === 'o1').items[0].product_name, 'Masala Dosa');
  const ex = await j(await handleAdminKreyaExport(req('/export?vendorId=' + id), env, ctx));
  assert.equal(ex.orders.length, 2); assert.equal(ex.topSpenders[0].name, 'Priya Nair');

  const lb = await j(await handleKreyaLeaderboard(req('/lb'), env, { user: { id: 's1' } }));
  assert.deepEqual(lb.top.map((t) => [t.name, t.spent]), [['Priya N.', 300], ['Rahul S.', 120]]);
  assert.equal(lb.me.rank, 2); assert.equal(lb.me.gapToNext, 181);

  // 6. config: banners saved by admin appear (active only) on the public event endpoint
  await handleAdminKreyaSaveConfig(req('/c', { config: { notice: 'Gates 9AM', banners: [{ title: 'Live', theme: 'berry' }, { title: 'Hidden', active: false }] } }, 'PUT'), env, ctx);
  const evt = await j(await handleKreyaEvent(req('/e'), env));
  assert.equal(evt.event.notice, 'Gates 9AM'); assert.deepEqual(evt.event.banners.map((b) => b.title), ['Live']);
  await handleAdminKreyaSaveConfig(req('/c', { config: { leaderboardEnabled: false } }, 'PUT'), env, ctx);
  assert.equal((await j(await handleKreyaLeaderboard(req('/lb'), env, {}))).enabled, false);
});
