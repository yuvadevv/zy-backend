import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { settleFoodPayment } from '../backend/worker/src/services/foodPaymentService.js';
const raw = new DatabaseSync(':memory:');
raw.exec(`CREATE TABLE food_orders(id TEXT PRIMARY KEY, checkout_id TEXT, payment_status TEXT, order_status TEXT, razorpay_payment_id TEXT, updated_at INT, cancelled_at INT);
CREATE TABLE food_order_items(order_id TEXT, product_id TEXT, quantity INT);
CREATE TABLE food_menu_items(id TEXT PRIMARY KEY, stock INT, is_available INT, updated_at INT);
CREATE TABLE food_checkouts(id TEXT PRIMARY KEY, payment_status TEXT, razorpay_payment_id TEXT, updated_at INT);
CREATE TABLE food_order_status_history(id TEXT, order_id TEXT, from_status TEXT, to_status TEXT, actor_type TEXT, actor_id TEXT, reason TEXT, created_at INT);`);
const db = { prepare(sql){ const mk=(p)=>({ bind:(...a)=>mk(a),
  first:async()=>raw.prepare(sql).get(...p)??null, all:async()=>({results:raw.prepare(sql).all(...p)}),
  run:async()=>{const r=raw.prepare(sql).run(...p);return {meta:{changes:Number(r.changes)}}}, _s:sql,_p:p}); return mk([]);},
  async batch(st){ return st.map(s=>{const r=raw.prepare(s._s).run(...s._p);return {meta:{changes:Number(r.changes)}}}) } };
const ok=(c,m)=>assert.ok(c,m);
test('food payment settlement (confirm, idempotent, revive expired; paid orders always honoured, no refunds)', async () => {
// case A: pending order -> confirmed
raw.exec(`INSERT INTO food_checkouts VALUES('c1','pending',NULL,0); INSERT INTO food_orders VALUES('o1','c1','pending','payment_pending',NULL,0,NULL); INSERT INTO food_order_items VALUES('o1','m1',2); INSERT INTO food_menu_items VALUES('m1',5,1,0)`);
let r=await settleFoodPayment(db,{checkoutId:'c1'},'pay1');
ok(raw.prepare("select order_status s from food_orders where id='o1'").get().s==='confirmed','pending -> confirmed');
r=await settleFoodPayment(db,{checkoutId:'c1'},'pay1'); ok(r.alreadyPaid,'idempotent second call');
// case B: expired order, stock available -> revived and stock re-reserved
raw.exec(`INSERT INTO food_checkouts VALUES('c2','pending',NULL,0); INSERT INTO food_orders VALUES('o2','c2','failed','cancelled',NULL,0,NULL); INSERT INTO food_order_items VALUES('o2','m2',2); INSERT INTO food_menu_items VALUES('m2',5,1,0)`);
r=await settleFoodPayment(db,{checkoutId:'c2'},'pay2');
ok(raw.prepare("select stock s from food_menu_items where id='m2'").get().s===3,'expired + stock ok -> revived, stock 5->3');
// case C: expired, stock short -> payment still wins: order confirmed, stock clamped at 0 (never negative)
raw.exec(`INSERT INTO food_checkouts VALUES('c3','pending',NULL,0); INSERT INTO food_orders VALUES('o3','c3','failed','cancelled',NULL,0,NULL); INSERT INTO food_order_items VALUES('o3','m3',2); INSERT INTO food_order_items VALUES('o3','m4',9); INSERT INTO food_menu_items VALUES('m3',5,1,0); INSERT INTO food_menu_items VALUES('m4',1,1,0)`);
r=await settleFoodPayment(db,{checkoutId:'c3'},'pay3');
ok(raw.prepare("select order_status s from food_orders where id='o3'").get().s==='confirmed' && raw.prepare("select stock s from food_menu_items where id='m4'").get().s===0 && raw.prepare("select stock s from food_menu_items where id='m3'").get().s===3,'expired + low stock -> still confirmed, stock never negative');

});
