import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { validateAndPriceFoodMultiOrder } from '../backend/worker/src/config/foodMenu.js';

function makeDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`
    CREATE TABLE food_vendors(id TEXT PRIMARY KEY, name TEXT, counter_location TEXT, status TEXT, is_accepting_orders INTEGER DEFAULT 1, opening_hours TEXT);
    CREATE TABLE food_menu_items(id TEXT PRIMARY KEY, vendor_id TEXT, name TEXT, price REAL, category_id TEXT, dietary TEXT, stock INTEGER, is_available INTEGER);
    INSERT INTO food_vendors(id,name,counter_location,status,is_accepting_orders) VALUES ('v1','Chopsticks','Chopsticks Counter','active',1);
    INSERT INTO food_vendors(id,name,counter_location,status,is_accepting_orders) VALUES ('v2','Closed Co','Closed Counter','suspended',1);
    INSERT INTO food_vendors(id,name,counter_location,status,is_accepting_orders) VALUES ('v3','Busy Co','Busy Counter','active',0);
    INSERT INTO food_menu_items VALUES ('ok','v1','Biryani',150,'biryani','non-veg',10,1);
    INSERT INTO food_menu_items VALUES ('ok2','v1','Noodles',100,'noodles','veg',10,1);
    INSERT INTO food_menu_items VALUES ('orphan',NULL,'Ghost',99,'x','veg',10,1);
    INSERT INTO food_menu_items VALUES ('gone','v-deleted','Ghost2',99,'x','veg',10,1);
    INSERT INTO food_menu_items VALUES ('susp','v2','Suspended Item',50,'x','veg',10,1);
    INSERT INTO food_vendors(id,name,counter_location,status,is_accepting_orders,opening_hours) VALUES ('v4','Night Co','Night Counter','active',1,'12:00 AM - 12:01 AM');
    INSERT INTO food_menu_items VALUES ('busy','v3','Busy Item',50,'x','veg',10,1);
    INSERT INTO food_menu_items VALUES ('late','v4','Late Item',50,'x','veg',10,1);
  `);
  return { prepare(sql) { const mk = (p) => ({ bind: (...a) => mk(a), first: async () => raw.prepare(sql).get(...p) ?? null }); return mk([]); } };
}

test('prices come from the DB and vendor details come from the vendor row', async () => {
  const r = await validateAndPriceFoodMultiOrder(makeDb(), [{ productId: 'ok', quantity: 2 }, { productId: 'ok2', quantity: 1 }]);
  assert.equal(r.success, true);
  assert.equal(r.checkoutSubtotal, 400);
  assert.equal(r.vendorGroups.length, 1);
  assert.equal(r.vendorGroups[0].vendorId, 'v1');
  assert.equal(r.vendorGroups[0].vendorName, 'Chopsticks');
});

for (const [id, label] of [['orphan', 'no vendor'], ['gone', 'deleted vendor'], ['susp', 'suspended vendor'], ['busy', 'vendor not accepting orders'], ['late', 'counter closed (outside opening hours)']]) {
  test(`rejects item with ${label}`, async () => {
    const r = await validateAndPriceFoodMultiOrder(makeDb(), [{ productId: id, quantity: 1 }]);
    assert.equal(r.success, false);
  });
}

test('unknown product is rejected and never falls back to the hard-coded catalogue when a DB is present', async () => {
  const r = await validateAndPriceFoodMultiOrder(makeDb(), [{ productId: 'chopsticks_chk_01', quantity: 1 }]);
  assert.equal(r.success, false);
});
