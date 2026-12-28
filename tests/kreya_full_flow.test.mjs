// Full HTTP-level end-to-end run of KREYA'27 through the real worker (routes, auth, payment, pickup) on a throwaway SQLite DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { invalidateKreyaCache } from '../backend/worker/src/services/kreya27Service.js';
import worker from '../backend/worker/src/index.js';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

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


// ---- real staff logins: sign JWTs with a local key and serve it as the Supabase JWKS ----
const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, ...r) => (String(u).includes('sb.test/auth/v1/.well-known/jwks.json') ? new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'content-type': 'application/json' } }) : realFetch(u, ...r));
const jwt = (sub, opts = {}) => new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'k1' }).setSubject(sub).setIssuer('https://sb.test/auth/v1').setAudience('authenticated').setIssuedAt().setExpirationTime(opts.exp || '1h').sign(privateKey);

const env = { DB: makeDB(), ENVIRONMENT: 'development', PAYMENT_MODE: 'mock', SUPABASE_URL: 'https://sb.test' };
const call = async (method, path, { token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await worker.fetch(new Request('http://t' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, json, data: json?.data };
};
const OWNER = 'dev_admin';
const N = 40; // students
const stu = (i) => `test_student_k${i}`;
const rows = [];
const check = (name, ok, extra = '') => { rows.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); assert.ok(ok, `${name} ${extra}`); };

async function pay(token, items, extra = {}) {
  const r = await call('POST', '/api/food/orders/create', { token, body: { items, paymentMethod: extra.cash ? 'CASH_AT_COUNTER' : 'ONLINE_UPI', idempotencyKey: `k_${Math.random()}`, pickupSlot: { type: 'quick', minutes: 15 }, couponCode: extra.coupon } });
  if (r.status >= 300) return { ok: false, r };
  const c = r.data;
  if (extra.cash) return { ok: true, r, checkoutId: c.checkoutId || c.checkout?.id || c.id };
  const v = await call('POST', '/api/food/orders/verify-payment', { token, body: { checkoutId: c.checkoutId || c.checkout?.id || c.id, providerOrderId: c.razorpayOrderId || c.razorpay_order_id || c.razorpay?.orderId || c.payment?.providerOrderId || c.paymentData?.providerOrderId, providerPaymentId: `pay_mock_${Math.random()}`, providerSignature: 'mock' } });
  return { ok: v.status === 200, r, v, checkoutId: c.checkoutId || c.checkout?.id || c.id };
}

test('KREYA full flow: students, stall staff, owner, tokens', async () => {
  const d = env.DB.raw; const now = Date.now();
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`ALTER TABLE students ADD COLUMN academic_profile_completed INTEGER DEFAULT 0`); safe(`ALTER TABLE students ADD COLUMN avatar_url TEXT`);
  safe(`ALTER TABLE admin_users ADD COLUMN permissions TEXT`); safe(`ALTER TABLE admin_users ADD COLUMN role TEXT`);
  for (let i = 0; i < N; i++) safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id,academic_profile_completed) VALUES ('${stu(i)}','R${i}','Student ${i}','90000${String(i).padStart(5, '0')}','s${i}@x.com','COL-001','b','y','s','A','active',${now},${now},'blk',1)`);

  // OWNER builds three stalls with numbers and dishes
  const mkStall = async (name, code) => (await call('POST', '/api/admin/kreya27/stalls', { token: OWNER, body: { name, stallCode: code, cuisine: 'Food', location: 'Ground' } })).data.stall.id;
  const A = await mkStall('Biryani Hub', 'F-01'), B = await mkStall('Wok Express', 'F-02'), C = await mkStall('Chill Zone', 'F-03');
  const mk = async (v, name, price, stock, cat = 'snacks') => (await call('POST', '/api/admin/food/menu-items', { token: OWNER, body: { vendorId: v, name, price, stock, category_id: cat, dietary: 'veg' } })).data.item.id;
  const biryani = await mk(A, 'Chicken Biryani', 150, 30), noodles = await mk(B, 'Hakka Noodles', 90, 30), shake = await mk(C, 'Mango Shake', 60, 8);
  check('owner created 3 numbered stalls with dishes', !!(A && B && C && biryani && noodles && shake));

  // STAFF: one login per stall, real JWT
  const mkStaff = (id, v) => d.exec(`INSERT INTO admin_users (id,email,name,status,created_at,updated_at,permissions) VALUES ('${id}','${id}@x.com','${id}','active',${now},${now},'["food","food.orders","food.inventory","foodvendor:${v}"]')`);
  mkStaff('staffA', A); mkStaff('staffB', B); mkStaff('staffC', C);
  const tA = await jwt('staffA'), tB = await jwt('staffB'), tC = await jwt('staffC');
  let r = await call('GET', '/api/admin/food/orders', { token: tA }); check('stall staff A can log in and open orders', r.status === 200, `status ${r.status}`);
  r = await call('GET', '/api/admin/food/orders'); check('no token is rejected', r.status === 401);
  r = await call('GET', '/api/admin/food/orders', { token: await jwt('staffA', { exp: '-1h' }) }); check('expired staff token is rejected', r.status === 401);
  r = await call('GET', '/api/admin/food/orders', { token: await jwt('ghost') }); check('unknown login is rejected', r.status === 403);
  r = await call('GET', '/api/admin/food/orders', { token: stu(1) }); check('a student token cannot open staff APIs', r.status === 401 || r.status === 403);

  // STUDENTS browse then order
  r = await call('GET', '/api/food/vendors?scope=kreya27'); check('students see 3 stalls with stall numbers', r.data.vendors.length === 3 && r.data.vendors.some((v) => v.stallCode === 'F-01'));
  r = await call('GET', '/api/food/products?scope=kreya27'); check('students see 3 dishes', r.data.products.length === 3);

  // orders: S0 → A, S1 → B, S2 → A+B+C (3 child orders), S3 → A with cash at counter
  const o0 = await pay(stu(0), [{ productId: biryani, quantity: 2 }]); check('student orders from stall A (mock payment)', o0.ok, JSON.stringify(o0.v?.json || o0.r?.json).slice(0, 120));
  const o1 = await pay(stu(1), [{ productId: noodles, quantity: 1 }]); check('student orders from stall B', o1.ok);
  const o2 = await pay(stu(2), [{ productId: biryani, quantity: 1 }, { productId: noodles, quantity: 1 }, { productId: shake, quantity: 2 }]); check('student orders from 3 stalls in ONE cart', o2.ok);
  const o3 = await pay(stu(3), [{ productId: biryani, quantity: 1 }], { cash: true }); check('cash at counter is refused (online payment only)', !o3.ok && o3.r.status === 400);

  // pause switches: KREYA and campus food are separate. Paused = browse works, ordering is refused.
  const setSetting = (k, v) => d.exec(`INSERT OR REPLACE INTO platform_settings (setting_key, setting_value, updated_at) VALUES ('${k}', '${v}', ${now})`);
  setSetting('kreya_orders_enabled', 'false');
  const pz = await pay(stu(5), [{ productId: biryani, quantity: 1 }]);
  check("KREYA paused: fest order is refused with ORDERS_STOPPED", !pz.ok && pz.r.status === 403 && pz.r.json?.error?.code === 'ORDERS_STOPPED', `status ${pz.r?.status}`);
  r = await call('GET', '/api/food/products?scope=kreya27'); check('KREYA paused: students can still browse all dishes', r.status === 200 && r.data.products.length === 3);
  r = await call('GET', '/api/platform/status'); check('public status tells the app KREYA is paused (food still on)', r.data.kreya_orders_enabled === false && r.data.food_orders_enabled === true);
  setSetting('kreya_orders_enabled', 'true'); setSetting('food_orders_enabled', 'false');
  const pf = await pay(stu(5), [{ productId: biryani, quantity: 999 }]); // too many on purpose: fails on stock, which is checked AFTER the pause gate
  check('campus food paused does NOT block KREYA stalls (fails on stock, not ORDERS_STOPPED)', !pf.ok && pf.r.json?.error?.code !== 'ORDERS_STOPPED', JSON.stringify(pf.r?.json?.error || {}).slice(0, 100));
  setSetting('food_orders_enabled', 'true');

  // each stall's staff sees ONLY its own orders
  const list = async (t, q = '') => (await call('GET', `/api/admin/food/orders${q}`, { token: t })).data;
  const la = (await list(tA)).orders, lb = (await list(tB)).orders, lc = (await list(tC)).orders;
  check('stall A sees only A orders (2: S0, S2)', la.length === 2 && la.every((o) => o.vendor_id === A), `got ${la.length}`);
  check('stall B sees only B orders (2)', lb.length === 2 && lb.every((o) => o.vendor_id === B), `got ${lb.length}`);
  check('stall C sees only C orders (1)', lc.length === 1 && lc.every((o) => o.vendor_id === C), `got ${lc.length}`);
  check('every order token starts with its stall number', la.every((o) => o.token_number.startsWith('F-01-')) && lb.every((o) => o.token_number.startsWith('F-02-')) && lc.every((o) => o.token_number.startsWith('F-03-')), `${la[0].token_number} ${lb[0].token_number} ${lc[0].token_number}`);
  check('staff see the 6-digit code in their own list (to match what the student shows)', [...la, ...lb, ...lc].every((o) => /^\d{6}$/.test(o.pickup_otp)));
  const ownerAll = (await list(OWNER)).orders; check('owner sees all 5 orders', ownerAll.length === 5, `got ${ownerAll.length}`);

  // TOKEN CHECKS (several ways)
  const orderA = la.find((o) => o.student_id === stu(0)); const otpA = d.prepare('SELECT pickup_otp FROM food_orders WHERE id=?').get(orderA.id).pickup_otp;
  const step = (id, t, status) => call('PATCH', `/api/admin/food/orders/${id}/status`, { token: t, body: { status, reason: 'flow' } });
  r = await step(orderA.id, tB, 'preparing'); check('stall B staff cannot touch stall A order', r.status === 403 || r.status === 404, `status ${r.status}`);
  r = await step(orderA.id, tA, 'preparing'); check('stall A staff moves its order to preparing', r.status === 200);
  r = await step(orderA.id, tA, 'ready_for_pickup'); check('…then ready for pickup', r.status === 200);
  const verify = (id, t, code) => call('POST', `/api/admin/food/orders/${id}/verify-pickup`, { token: t, body: { code } });
  r = await verify(orderA.id, tA, otpA === '000000' ? '111111' : '000000'); check('wrong pickup code is refused', r.status >= 400, `status ${r.status}`);
  r = await verify(orderA.id, tB, otpA); check('right code but WRONG stall staff is refused', r.status === 403 || r.status === 404, `status ${r.status}`);
  const orderB = lb[0]; const otpB = d.prepare('SELECT pickup_otp FROM food_orders WHERE id=?').get(orderB.id).pickup_otp;
  await step(orderB.id, tB, 'preparing'); await step(orderB.id, tB, 'ready_for_pickup');
  r = await verify(orderA.id, tA, otpB); check("another stall's code does not open this order", r.status >= 400, `status ${r.status}`);
  r = await verify(orderA.id, tA, otpA); check('correct code + right stall staff collects the order', r.status === 200, JSON.stringify(r.json).slice(0, 100));
  r = await verify(orderA.id, tA, otpA); check('the same code cannot be used twice (replay)', r.status >= 400, `status ${r.status}`);
  r = await call('GET', `/api/admin/food/orders?search=${encodeURIComponent(orderB.token_number)}`, { token: tB }); check('staff can find an order by its token number', (r.data.orders || []).some((o) => o.id === orderB.id));
  r = await call('GET', `/api/admin/food/orders?search=${encodeURIComponent(orderB.token_number)}`, { token: tA }); check("another stall's staff cannot find it by token", !(r.data.orders || []).some((o) => o.id === orderB.id));
  // student cannot collect his own order by calling the staff API
  r = await verify(orderB.id, stu(1), otpB); check('a student cannot confirm his own pickup', r.status === 401 || r.status === 403);
  // stock + oversell: shake has 8, S2 took 2 → 6 left; 10 students race for 1 each of 6 left + 4 extra
  const before = d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(shake).stock; check('stock dropped after orders', before === 6, `stock ${before}`);
  const race = await Promise.all(Array.from({ length: 12 }, (_, i) => pay(stu(10 + i), [{ productId: shake, quantity: 1 }])));
  const won = race.filter((x) => x.ok).length;
  const after = d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(shake).stock;
  check('12 students race for the last 6 shakes: exactly 6 win, no overselling', won === 6 && after === 0, `won ${won}, stock ${after}`);

  // coupons: stall coupon only for its stall; fest coupon anywhere
  r = await call('POST', '/api/admin/food/coupons', { token: OWNER, body: { code: 'FEST10', scope: 'kreya27', discountType: 'percent', discountValue: 10, maxDiscount: 20, perStudentLimit: 1 } }); check('owner creates fest coupon', r.status === 201);
  const oc = await pay(stu(30), [{ productId: noodles, quantity: 2 }], { coupon: 'FEST10' }); check('student orders with FEST10', oc.ok);
  const co = d.prepare('SELECT grand_total, discount FROM food_orders WHERE student_id = ?').get(stu(30)); check('coupon applied: 180 − 18 + ₹2 fee = 164', co.grand_total === 164 && co.discount === 18, `${co.grand_total}/${co.discount}`);

  // MONEY adds up: paid = stall earns + BLINTZY keeps, fee ₹2 per stall order
  const m = (await call('GET', '/api/admin/food/money/summary', { token: OWNER })).data;
  const paid = m.totals.onlineCollected + m.totals.cashCollected;
  check('money: students paid = stalls earn + BLINTZY keeps', Math.abs(paid - (m.totals.stallEarns + m.totals.blintzyKeeps)) < 0.01, `${paid} vs ${m.totals.stallEarns}+${m.totals.blintzyKeeps}`);
  const paidOrders = d.prepare("SELECT COUNT(*) c FROM food_orders WHERE payment_status='paid' AND order_status!='cancelled'").get().c;
  check('money: fee is ₹2 per paid stall order', m.totals.platformFees === paidOrders * 2, `${m.totals.platformFees} for ${paidOrders} orders`);
  const ms = (await call('GET', '/api/admin/food/money/summary', { token: tA })).data; check('stall A staff sees only its own money', ms.stalls.length === 1 && ms.stalls[0].vendorId === A);
  const ov = (await call('GET', '/api/admin/kreya27/overview', { token: OWNER })).data; check('owner KREYA overview loads with all stalls', ov.stalls.length === 3 && ov.totals.orders >= 5);
  const lb2 = (await call('GET', '/api/kreya27/leaderboard')).data; check('Top Foodies board ranks students', lb2.top.length > 0);

  // unpaid online order cancelled: stock comes back
  const stockBefore = d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(noodles).stock;
  const un = await call('POST', '/api/food/orders/create', { token: stu(35), body: { items: [{ productId: noodles, quantity: 3 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'unpaid1', pickupSlot: { type: 'quick', minutes: 15 } } });
  check('unpaid online order holds stock', un.status < 300 && d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(noodles).stock === stockBefore - 3);
  d.exec(`UPDATE food_orders SET created_at = ${now - 3 * 3600 * 1000} WHERE student_id = '${stu(35)}'`);
  const { expireStalePendingFoodOrders } = await import('../backend/worker/src/services/foodPaymentService.js');
  await expireStalePendingFoodOrders(env.DB, { limit: 50 });
  check('after the time limit the stock is released automatically', d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(noodles).stock === stockBefore);

  console.log('\n' + rows.join('\n') + `\n\n${rows.length} checks passed`);
});
