// Full HTTP-level end-to-end run of KREYA'27 through the real worker (routes, auth, payment, pickup) on a throwaway SQLite DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { invalidateKreyaCache } from '../backend/worker/src/services/kreya27Service.js';
import worker from '../backend/worker/src/index.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const raw = fs.readFileSync(new URL('../schema_utf8.sql', import.meta.url), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).join('\n');
  for (const stmt of raw.split(/\n(?=CREATE (?:TABLE|INDEX|UNIQUE INDEX|VIEW|TRIGGER) )/)) { try { sql.exec(stmt.trim()); } catch { /* stale dump bits */ } }
  // these tests were written around a flat ₹2 fee; the real default is now ₹4.9 (see platform_fee.test.mjs)
  try { sql.exec("INSERT OR REPLACE INTO platform_settings (setting_key, setting_value, updated_at) VALUES ('food_platform_fee', '2', 0)"); } catch { /* ignore */ }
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
  return { status: res.status, json, data: json?.data };
};
const ADMIN = 'dev_admin';
const S1 = 'test_student_one', S2 = 'test_student_two';


test('coupons, stall tokens and stock', async () => {
  const d = env.DB.raw; const now = Date.now();
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id) VALUES
    ('${S1}','R1','Rahul Sharma','9000000001','s1@x.com','COL-001','b','y','s','A','active',${now},${now},'blk'),
    ('${S2}','R2','Priya Nair','9000000002','s2@x.com','COL-001','b','y','s','A','active',${now},${now},'blk')`);
  safe(`ALTER TABLE students ADD COLUMN academic_profile_completed INTEGER DEFAULT 0`); safe(`ALTER TABLE students ADD COLUMN avatar_url TEXT`); safe(`UPDATE students SET academic_profile_completed = 1`);

  let r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'Dosa Corner', location: 'Main ground', stallCode: 'f-07' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); const st1 = r.data.stall.id;
  r = await call('POST', '/api/admin/kreya27/stalls', { token: ADMIN, body: { name: 'Juice Bar' } }); const st2 = r.data.stall.id;
  const mk = (vendorId, name, price, stock) => call('POST', '/api/admin/food/menu-items', { token: ADMIN, body: { vendorId, name, price, stock, category_id: 'snacks', dietary: 'veg' } });
  const dosa = (await mk(st1, 'Masala Dosa', 100, 12)).data.item.id; const juice = (await mk(st2, 'Mango Juice', 50, 5)).data.item.id;

  // overview shows portions left / low stock
  r = await call('GET', '/api/admin/kreya27/overview', { token: ADMIN });
  const s1 = r.data.stalls.find((x) => x.id === st1); assert.equal(s1.portions_left, 12); assert.equal(s1.stall_code, 'F-07');
  assert.equal(r.data.stalls.find((x) => x.id === st2).low_stock, 1);

  // coupons: stall coupon, fest-wide percent coupon, wrong-scope check
  r = await call('POST', '/api/admin/food/coupons', { token: ADMIN, body: { code: 'dosa20', vendorId: st1, discountType: 'flat', discountValue: 20, minOrder: 100 } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  r = await call('POST', '/api/admin/food/coupons', { token: ADMIN, body: { code: 'DOSA20', vendorId: st1, discountType: 'flat', discountValue: 20 } }); assert.equal(r.status, 409);
  r = await call('POST', '/api/admin/food/coupons', { token: ADMIN, body: { code: 'FEST10', scope: 'kreya27', discountType: 'percent', discountValue: 10, maxDiscount: 15, perStudentLimit: 2 } }); assert.equal(r.status, 201);
  r = await call('GET', '/api/admin/food/coupons?scope=kreya27', { token: ADMIN }); assert.equal(r.data.coupons.length, 2);
  r = await call('GET', '/api/food/coupons'); assert.equal(r.data.coupons.length, 2);

  // staff of stall 2 can only manage stall 2 coupons
  const { handleCreateFoodCoupon, handleListFoodCouponsAdmin, handleDeleteFoodCoupon } = await import('../backend/worker/src/routes/admin/foodCoupons.js');
  const staff = { admin: { id: 'staff2', role: 'sub_admin', permissions: ['food', 'food.inventory', `foodvendor:${st2}`] } };
  const mkReq = (b) => new Request('http://t/x', { method: 'POST', body: JSON.stringify(b) });
  let res = await handleCreateFoodCoupon(mkReq({ code: 'JUICE5', discountType: 'flat', discountValue: 5 }), env, staff); assert.equal(res.status, 201);
  res = await handleCreateFoodCoupon(mkReq({ code: 'HACK', vendorId: st1, discountType: 'flat', discountValue: 5 }), env, staff);
  assert.equal(d.prepare("SELECT vendor_id FROM food_coupons WHERE code='HACK'").get()?.vendor_id, st2, 'staff coupon forced to own stall');
  res = await handleListFoodCouponsAdmin(new Request('http://t/x'), env, staff); const sl = (await res.json()).data.coupons; assert.ok(sl.every((c) => c.vendorId === st2));
  const dosaCoupon = d.prepare("SELECT id FROM food_coupons WHERE code='DOSA20'").get();
  res = await handleDeleteFoodCoupon(new Request('http://t/x'), env, staff, dosaCoupon.id); assert.equal(res.status, 404, 'staff cannot touch another stall coupon');

  // validate: stall coupon works only for its stall
  r = await call('POST', '/api/food/coupons/validate', { token: S1, body: { code: 'dosa20', items: [{ productId: dosa, quantity: 2 }] } });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.data.discount, 20); assert.equal(r.data.newTotal, 180);
  r = await call('POST', '/api/food/coupons/validate', { token: S1, body: { code: 'DOSA20', items: [{ productId: juice, quantity: 1 }] } }); assert.equal(r.status, 400); assert.match(r.json.error?.message || r.json.message || JSON.stringify(r.json), /works only on/);
  r = await call('POST', '/api/food/coupons/validate', { token: S1, body: { code: 'DOSA20', items: [{ productId: dosa, quantity: 1 }] } }); assert.equal(r.status, 200, 'min order 100 met by 1 dosa');
  r = await call('POST', '/api/food/coupons/validate', { token: S1, body: { code: 'FEST10', items: [{ productId: dosa, quantity: 2 }] } }); assert.equal(r.data.discount, 15, '10% of 200 capped at 15');

  // order with the stall coupon, then token + discount
  r = await call('POST', '/api/food/orders/create', { token: S1, body: { items: [{ productId: dosa, quantity: 2 }], paymentMethod: 'ONLINE_UPI', couponCode: 'dosa20', idempotencyKey: 'c1', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.ok(r.status < 300, JSON.stringify(r.json));
  const ck = r.data; assert.equal(ck.checkout.grandTotal ?? ck.grandTotal, 182);
  const o = d.prepare('SELECT token_number, grand_total, discount FROM food_orders ORDER BY created_at DESC LIMIT 1').get();
  assert.equal(o.token_number, 'F-07-001'); assert.equal(o.grand_total, 182); assert.equal(o.discount, 20);
  r = await call('POST', '/api/food/orders/create', { token: S1, body: { items: [{ productId: dosa, quantity: 2 }], paymentMethod: 'ONLINE_UPI', couponCode: 'DOSA20', idempotencyKey: 'c2', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.equal(r.status, 400, 'one use per student'); 
  assert.equal(d.prepare("SELECT used_count FROM food_coupons WHERE code='DOSA20'").get().used_count, 1);
  // stock dropped
  assert.equal(d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(dosa).stock, 10);
  // a fest stall made without a number is numbered automatically (F-08 after F-07), so its tokens carry that number
  r = await call('POST', '/api/food/orders/create', { token: S2, body: { items: [{ productId: juice, quantity: 1 }], paymentMethod: 'ONLINE_UPI', couponCode: 'JUICE5', idempotencyKey: 'c3', pickupSlot: { type: 'quick', minutes: 15 } } });
  assert.ok(r.status < 300, JSON.stringify(r.json));
  assert.match(d.prepare('SELECT token_number FROM food_orders ORDER BY created_at DESC LIMIT 1').get().token_number, /^F-08-001$/);
});

test('money: fee, stall earnings, BLINTZY share, payouts and security', async () => {
  const d = env.DB.raw;
  const { handleMoneySummary, handleMoneyOrders, handleCreatePayout, handleVoidPayout, handleSetPlatformFee } = await import('../backend/worker/src/routes/admin/foodMoney.js');
  const owner = { admin: { id: 'owner', role: 'super_admin', permissions: ['*'] } };
  const vend = d.prepare("SELECT id FROM food_vendors WHERE name='Dosa Corner'").get().id;
  const other = d.prepare("SELECT id FROM food_vendors WHERE name='Juice Bar'").get().id;
  const staffA = { admin: { id: 'sa', role: 'sub_admin', permissions: ['food', `foodvendor:${vend}`] } };
  const get = async (h, ctx, qs = '') => (await (await h(new Request(`http://t/x${qs}`), env, ctx)).json());
  // pay the dosa order (online, stall coupon of 20, fee 2): student paid 182, stall earns 200-20=180, BLINTZY keeps 2
  d.prepare("UPDATE food_orders SET payment_status='paid', order_status='confirmed' WHERE vendor_id = ?").run(vend);
  d.prepare("UPDATE food_orders SET payment_status='paid', order_status='confirmed' WHERE vendor_id = ?").run(other);
  let sum = (await get(handleMoneySummary, owner)).data;
  const dosa = sum.stalls.find((s) => s.vendorId === vend);
  assert.equal(dosa.orders, 1); assert.equal(dosa.stallEarns, 180); assert.equal(dosa.platformFees, 2); assert.equal(dosa.blintzyKeeps, 2); assert.equal(dosa.balanceDue, 180); assert.equal(dosa.onlineCollected, 182);
  const juice = sum.stalls.find((s) => s.vendorId === other); // juice 50 with JUICE5 (stall coupon) + fee 2 => paid 47, earns 45, keeps 2
  assert.equal(juice.stallEarns, 45); assert.equal(juice.blintzyKeeps, 2);
  assert.equal(sum.totals.blintzyKeeps, 4); assert.equal(sum.platformFee, 2);
  // coins: a student who burns 30 coins at the dosa stall shows up as "coins used" for that stall only (stall still earns 180)
  assert.equal(dosa.coinsUsed, 0);
  d.prepare("UPDATE food_orders SET coins_used = 30, coin_discount = 30 WHERE vendor_id = ?").run(vend);
  const withCoins = (await get(handleMoneySummary, staffA)).data;
  assert.equal(withCoins.stalls[0].coinsUsed, 30); assert.equal(withCoins.stalls[0].coinValue, 30); assert.equal(withCoins.stalls[0].coinOrders, 1); assert.equal(withCoins.totals.coinsUsed, 30);
  assert.equal(withCoins.stalls[0].stallEarns, 180);
  assert.equal((await get(handleMoneyOrders, staffA)).data.orders[0].coinsUsed, 30);
  d.prepare("UPDATE food_orders SET coins_used = 0, coin_discount = 0 WHERE vendor_id = ?").run(vend);
  // coupons: the stall sees the code, the value and who pays for it
  assert.equal(dosa.couponValue, 20); assert.equal(dosa.couponByStall, 20); assert.equal(dosa.couponByBlintzy, 0); assert.equal(dosa.couponOrders, 1);
  const lg = (await get(handleMoneyOrders, staffA)).data.orders[0];
  assert.equal(lg.couponValue, 20); assert.equal(lg.couponPaidBy, 'stall'); assert.ok(lg.couponCode, 'coupon code missing from the ledger');
  assert.ok(d.prepare("SELECT coupon_code FROM food_orders WHERE vendor_id = ?").get(vend).coupon_code, 'coupon code must be saved on the order itself');
  // staff A sees only their own stall, even when asking for another
  sum = (await get(handleMoneySummary, staffA)).data; assert.deepEqual(sum.stalls.map((s) => s.vendorId), [vend]); assert.equal(sum.canPayout, false);
  let res = await handleMoneySummary(new Request(`http://t/x?vendorId=${other}`), env, staffA); assert.equal(res.status, 403);
  res = await handleMoneyOrders(new Request(`http://t/x?vendorId=${other}`), env, staffA); assert.equal(res.status, 403);
  const led = (await get(handleMoneyOrders, staffA)).data; assert.equal(led.total, 1); assert.equal(led.orders[0].blintzyKeeps, 2);
  // payouts: owner only, overpay needs confirmation, voiding restores the balance
  const post = (b) => new Request('http://t/x', { method: 'POST', body: JSON.stringify(b) });
  assert.equal((await handleCreatePayout(post({ vendorId: vend, amount: 50 }), env, staffA)).status, 403);
  assert.equal((await handleCreatePayout(post({ vendorId: vend, amount: 500 }), env, owner)).status, 409);
  res = await handleCreatePayout(post({ vendorId: vend, amount: 100, method: 'upi', reference: 'UTR1' }), env, owner); assert.equal(res.status, 200);
  const poId = (await res.json()).data.id;
  assert.equal((await get(handleMoneySummary, owner)).data.stalls.find((s) => s.vendorId === vend).balanceDue, 80);
  assert.equal((await handleVoidPayout(post({ reason: 'x' }), env, staffA, poId)).status, 403);
  assert.equal((await handleVoidPayout(post({ reason: 'typed twice' }), env, owner, poId)).status, 200);
  assert.equal((await get(handleMoneySummary, owner)).data.stalls.find((s) => s.vendorId === vend).balanceDue, 180);
  // cancelled orders drop out; cash order: stall holds the cash and owes BLINTZY the fee
  d.prepare("UPDATE food_orders SET order_status='cancelled' WHERE vendor_id = ?").run(other);
  assert.equal((await get(handleMoneySummary, owner)).data.stalls.find((s) => s.vendorId === other)?.orders ?? 0, 0);
  d.prepare("UPDATE food_orders SET payment_method='CASH_AT_COUNTER' WHERE vendor_id = ?").run(vend);
  assert.equal((await get(handleMoneySummary, owner)).data.stalls.find((s) => s.vendorId === vend).balanceDue, -2);
  // fee setting
  assert.equal((await handleSetPlatformFee(new Request('http://t/x', { method: 'PUT', body: JSON.stringify({ fee: 3 }) }), env, staffA)).status, 403);
  assert.equal((await handleSetPlatformFee(new Request('http://t/x', { method: 'PUT', body: JSON.stringify({ fee: 999 }) }), env, owner)).status, 400);
  assert.equal((await handleSetPlatformFee(new Request('http://t/x', { method: 'PUT', body: JSON.stringify({ fee: 3 }) }), env, owner)).status, 200);
  assert.equal((await get(handleMoneySummary, owner)).data.platformFee, 3);
});
