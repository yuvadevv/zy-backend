// KREYA'27 fest queries against a throwaway in-memory SQLite DB (nothing touches the live D1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getTopSpenders, getStudentStanding, getFestTotals, buildOrderFilter, attachItems, maskDisplayName, sanitizeKreyaConfig, saveKreyaConfig, getKreyaConfig, istDayStart } from '../backend/worker/src/services/kreya27Service.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`
    CREATE TABLE students (id TEXT PRIMARY KEY, full_name TEXT, user_type TEXT);
    CREATE TABLE platform_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_at INTEGER, updated_by TEXT);
    CREATE TABLE food_vendors (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active', event_scope TEXT, is_accepting_orders INTEGER DEFAULT 1);
    CREATE TABLE food_orders (id TEXT PRIMARY KEY, order_number TEXT, token_number TEXT, student_id TEXT, student_name TEXT, student_phone TEXT, vendor_id TEXT, vendor_name TEXT,
      payment_method TEXT, payment_status TEXT, order_status TEXT, grand_total REAL, created_at INTEGER);
    CREATE TABLE food_order_items (id TEXT PRIMARY KEY, order_id TEXT, product_name TEXT, quantity INTEGER, unit_price REAL, item_total REAL, cooking_notes TEXT);
  `);
  const wrap = (stmt, params = []) => ({
    bind: (...p) => wrap(stmt, p),
    async first() { return stmt.get(...params) ?? null; },
    async all() { return { results: stmt.all(...params) }; },
    async run() { const r = stmt.run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return { prepare: (q) => wrap(sql.prepare(q)), raw: sql };
}

function seed(db) {
  const r = db.raw;
  r.exec(`INSERT INTO food_vendors VALUES ('s1','Dosa Stall','active','kreya27',1),('s2','Juice Bar','active','kreya27',1),('c1','Campus Canteen','active',NULL,1)`);
  r.exec(`INSERT INTO students VALUES ('a','Rahul Sharma','student'),('b','priya','student'),('c','Dr Rao Kumar','faculty')`);
  const o = (id, st, name, v, vn, pay, ord, total, at = 1_800_000_000_000) =>
    r.prepare(`INSERT INTO food_orders VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, 'ORD' + id, 'T' + id, st, name, '99', v, vn, 'ONLINE_UPI', pay, ord, total, at);
  o('1', 'a', 'Rahul Sharma', 's1', 'Dosa Stall', 'paid', 'collected', 120);
  o('2', 'a', 'Rahul Sharma', 's2', 'Juice Bar', 'paid', 'preparing', 80);
  o('3', 'b', 'priya', 's1', 'Dosa Stall', 'paid', 'confirmed', 300);
  o('4', 'b', 'priya', 's1', 'Dosa Stall', 'paid', 'cancelled', 999); // cancelled never counts
  o('5', 'c', 'Dr Rao Kumar', 's2', 'Juice Bar', 'pending', 'payment_pending', 500); // unpaid never counts
  o('6', 'a', 'Rahul Sharma', 'c1', 'Campus Canteen', 'paid', 'collected', 5000); // campus order never counts
  r.exec(`INSERT INTO food_order_items VALUES ('i1','1','Masala Dosa',2,60,120,NULL),('i2','3','Ghee Dosa',3,100,300,'extra crispy')`);
}

test('top spenders count only paid, non-cancelled FEST orders and mask names publicly', async () => {
  const db = makeDB(); seed(db);
  const top = await getTopSpenders(db, { limit: 10 });
  assert.deepEqual(top.map((t) => [t.name, t.spent, t.orders]), [['Priya', 300, 1], ['Rahul S.', 200, 2]]);
  assert.equal(top[0].studentId, undefined);
  const full = await getTopSpenders(db, { limit: 10, full: true });
  assert.equal(full[1].name, 'Rahul Sharma');
  assert.equal(full[1].phone, '99');
});

test('student standing gives rank and the gap to the next place', async () => {
  const db = makeDB(); seed(db);
  const me = await getStudentStanding(db, 'a');
  assert.equal(me.rank, 2); assert.equal(me.spent, 200); assert.equal(me.gapToNext, 101);
  const nobody = await getStudentStanding(db, 'c');
  assert.equal(nobody.rank, null); assert.equal(nobody.spent, 0);
});

test('fest totals', async () => {
  const db = makeDB(); seed(db);
  const t = await getFestTotals(db);
  assert.deepEqual(t, { orders: 3, foodies: 2, revenue: 500, stalls: 2, openStalls: 2 });
});

test('admin order filter limits to fest and applies stall/status/search/date filters', async () => {
  const db = makeDB(); seed(db);
  const run = async (qs) => {
    const { where, params } = buildOrderFilter(new URL('http://x/?' + qs));
    return (await db.prepare(`SELECT o.id FROM food_orders o JOIN food_vendors v ON v.id = o.vendor_id WHERE ${where} ORDER BY o.id`).bind(...params).all()).results.map((r) => r.id);
  };
  assert.deepEqual(await run(''), ['1', '2', '3', '4', '5']);
  assert.deepEqual(await run('vendorId=s2'), ['2', '5']);
  assert.deepEqual(await run('status=cancelled'), ['4']);
  assert.deepEqual(await run('paymentStatus=paid&search=priya'), ['3', '4']);
  assert.deepEqual(await run('minAmount=300'), ['3', '4', '5']);
  assert.deepEqual(await run('from=2099-01-01'), []);
  assert.equal(istDayStart('2027-01-06'), Date.UTC(2027, 0, 6) - 19800000);
  const withItems = await attachItems(db, [{ id: '1' }, { id: '3' }, { id: '2' }]);
  assert.equal(withItems[0].items[0].product_name, 'Masala Dosa');
  assert.equal(withItems[2].items.length, 0);
});

test('config is sanitised, saved and read back', async () => {
  assert.equal(maskDisplayName('  anil  kumar reddy '), 'Anil R.');
  const c = sanitizeKreyaConfig({ name: '', banners: [{ title: 'Hi', image: 'javascript:alert(1)', link: '/app/kreya', theme: 'nope' }, { title: '' }], festDays: [{ date: '2027-01-06' }, { date: 'bad' }] });
  assert.equal(c.banners.length, 1); assert.equal(c.banners[0].image, ''); assert.equal(c.banners[0].theme, 'sunset'); assert.equal(c.festDays.length, 1);
  const db = makeDB();
  await saveKreyaConfig(db, { notice: 'Welcome', banners: [{ title: 'Big Day' }] }, 'admin1');
  const back = await getKreyaConfig(db);
  assert.equal(back.notice, 'Welcome'); assert.equal(back.banners[0].title, 'Big Day');
});
