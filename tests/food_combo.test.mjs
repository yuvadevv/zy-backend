import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureComboColumn, validateComboItems, attachComboInfo, findUnservableCombo } from '../backend/worker/src/services/foodComboService.js';

const sql = new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE food_menu_items (id TEXT PRIMARY KEY, vendor_id TEXT, name TEXT, price REAL, dietary TEXT, image TEXT, stock INTEGER, is_available INTEGER DEFAULT 1);`);
const wrap = (st, p = []) => ({ bind: (...x) => wrap(st, x), async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { return { meta: { changes: Number(st.run(...p).changes) } }; } });
const db = { prepare: (q) => wrap(sql.prepare(q)) };
const add = (id, v, name, price, diet = 'veg', stock = 10) => sql.prepare('INSERT INTO food_menu_items (id,vendor_id,name,price,dietary,image,stock) VALUES (?,?,?,?,?,?,?)').run(id, v, name, price, diet, '', stock);

test('combo validation, availability and order-line naming', async () => {
  add('b', 'v1', 'Chicken Biryani', 150, 'non-veg'); add('d', 'v1', 'Cold Drink', 30); add('x', 'v2', 'Other stall dish', 40);
  await ensureComboColumn(db);
  assert.match((await validateComboItems(db, 'v1', [{ id: 'b', qty: 1 }])).error, /at least 2/);
  assert.match((await validateComboItems(db, 'v1', [{ id: 'b', qty: 1 }, { id: 'x', qty: 1 }])).error, /same stall/);
  assert.match((await validateComboItems(db, 'v1', [{ id: 'b', qty: 9 }, { id: 'd', qty: 1 }])).error, /1 to 5/);
  const ok = await validateComboItems(db, 'v1', [{ id: 'b', qty: 1 }, { id: 'd', qty: 2 }]);
  assert.equal(ok.value, 210); assert.equal(ok.dietary, 'non-veg');

  sql.prepare('INSERT INTO food_menu_items (id,vendor_id,name,price,dietary,image,stock,combo_items) VALUES (?,?,?,?,?,?,?,?)').run('c', 'v1', 'Biryani Combo', 179, 'non-veg', '', 20, JSON.stringify(ok.items));
  assert.match((await validateComboItems(db, 'v1', [{ id: 'c', qty: 1 }, { id: 'd', qty: 1 }])).error, /another combo/);

  const rows = new Map(sql.prepare('SELECT * FROM food_menu_items').all().map((r) => [r.id, r]));
  const [p] = await attachComboInfo(db, [{ id: 'c', price: 179, isAvailable: true }], rows);
  assert.equal(p.comboSavings, 31); assert.equal(p.isAvailable, true); assert.equal(p.comboItems.length, 2);

  const line = { productId: 'c', name: 'Biryani Combo' };
  assert.equal(await findUnservableCombo(db, [line]), null);
  assert.equal(line.name, 'Biryani Combo (Chicken Biryani + 2× Cold Drink)');

  sql.prepare("UPDATE food_menu_items SET stock = 1 WHERE id = 'd'").run(); // only 1 drink left, combo needs 2
  const [p2] = await attachComboInfo(db, [{ id: 'c', price: 179, isAvailable: true }], rows);
  assert.equal(p2.isAvailable, false);
  assert.equal(await findUnservableCombo(db, [{ productId: 'c', name: 'Biryani Combo' }]), 'Biryani Combo');
});
