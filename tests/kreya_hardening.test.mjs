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

const env = { DB: makeDB(), KREYA_ENFORCE_LOCK: false, ENVIRONMENT: 'development', PAYMENT_MODE: 'mock', SUPABASE_URL: 'https://sb.test' };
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

test('KREYA hardening: lock, combos, last-portion race, double tap, price tampering, paused stall', async () => {
  const d = env.DB.raw; const now = Date.now();
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`ALTER TABLE students ADD COLUMN academic_profile_completed INTEGER DEFAULT 0`); safe(`ALTER TABLE students ADD COLUMN avatar_url TEXT`);
  safe(`ALTER TABLE admin_users ADD COLUMN permissions TEXT`); safe(`ALTER TABLE admin_users ADD COLUMN role TEXT`);
  for (let i = 0; i < N; i++) safe(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id,academic_profile_completed) VALUES ('${stu(i)}','R${i}','Student ${i}','90000${String(i).padStart(5, '0')}','s${i}@x.com','COL-001','b','y','s','A','active',${now},${now},'blk',1)`);

  const mkStall = async (name, code) => (await call('POST', '/api/admin/kreya27/stalls', { token: OWNER, body: { name, stallCode: code, cuisine: 'Food', location: 'Ground' } })).data.stall.id;
  const A = await mkStall('Biryani Hub', 'F-01'), B = await mkStall('Wok Express', 'F-02');
  const mk = async (v, name, price, stock) => (await call('POST', '/api/admin/food/menu-items', { token: OWNER, body: { vendorId: v, name, price, stock, category_id: 'snacks', dietary: 'veg' } })).data.item.id;
  const rice = await mk(A, 'Veg Rice', 100, 20), curry = await mk(A, 'Veg Curry', 80, 20), last = await mk(B, 'Last Cake', 50, 1);

  // ---- LOCK ----
  env.KREYA_ENFORCE_LOCK = true;
  let r = await call('PUT', '/api/admin/kreya27/config', { token: OWNER, body: { config: { access: { mode: 'locked', openAt: Date.now() + 3600000, message: 'Soon' } } } });
  check('owner can lock the fest', r.status === 200 && r.data.config.access.mode === 'locked', `status ${r.status}`);
  r = await call('GET', '/api/kreya27/event'); check('event API tells students it is locked + countdown time', r.data.access.locked === true && r.data.access.openAt > Date.now());
  r = await call('GET', '/api/food/products?scope=kreya27'); check('locked: fest dishes are hidden from students', r.data.products.length === 0);
  r = await call('GET', '/api/food/vendors?scope=kreya27'); check('locked: fest stalls are hidden from students', r.data.vendors.length === 0);
  let o = await pay(stu(0), [{ productId: rice, quantity: 1 }]); check('locked: ordering is refused on the SERVER (not only hidden)', !o.ok && o.r.status === 403 && o.r.json?.error?.code === 'KREYA_LOCKED', JSON.stringify(o.r.json).slice(0, 120));
  await call('PUT', '/api/admin/kreya27/config', { token: OWNER, body: { config: { access: { mode: 'schedule', openAt: Date.now() + 2000 } } } });
  r = await call('GET', '/api/kreya27/event'); check('scheduled in the future: still locked', r.data.access.locked === true);
  await new Promise((res) => setTimeout(res, 2300)); invalidateKreyaCache();
  r = await call('GET', '/api/kreya27/event'); check('scheduled time arrives: opens by itself', r.data.access.locked === false);
  o = await pay(stu(0), [{ productId: rice, quantity: 1 }]); check('after opening, ordering works', o.ok);
  await call('PUT', '/api/admin/kreya27/config', { token: OWNER, body: { config: { access: { mode: 'open', openAt: 0 } } } });
  env.KREYA_ENFORCE_LOCK = false;

  // ---- COMBO ----
  r = await call('POST', '/api/admin/food/menu-items', { token: OWNER, body: { vendorId: A, name: 'Rice Combo', price: 150, stock: 5, category_id: 'meals', comboItems: [{ id: rice, qty: 1 }, { id: curry, qty: 1 }] } });
  check('owner creates a combo (Rice + Curry = ₹180 for ₹150)', r.status === 201, JSON.stringify(r.json).slice(0, 100)); const combo = r.data.item.id;
  r = await call('GET', '/api/food/products?scope=kreya27'); const cp = r.data.products.find((p) => p.id === combo);
  check('students see it as a combo with saving ₹30 and its contents', cp?.isCombo && cp.comboSavings === 30 && cp.comboItems.length === 2);
  r = await call('POST', '/api/admin/food/menu-items', { token: OWNER, body: { vendorId: A, name: 'Bad Combo', price: 10, stock: 5, comboItems: [{ id: rice, qty: 1 }, { id: last, qty: 1 }] } });
  check('a combo mixing two stalls is refused', r.status === 400);
  const orderedCombo = await pay(stu(1), [{ productId: combo, quantity: 2 }]); check('student orders 2 combos', orderedCombo.ok);
  const line = d.prepare('SELECT product_name, quantity, unit_price FROM food_order_items WHERE product_id = ?').get(combo);
  check('order line shows what is inside for the stall staff', /Rice Combo \(Veg Rice \+ Veg Curry\)/.test(line.product_name) && line.unit_price === 150, line.product_name);
  check('combo portions went down 5 → 3', d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(combo).stock === 3);
  d.prepare('UPDATE food_menu_items SET stock = 0, is_available = 0 WHERE id = ?').run(curry);
  r = await call('GET', '/api/food/products?scope=kreya27'); check('a dish inside sells out → combo shows unavailable', r.data.products.find((p) => p.id === combo).isAvailable === false);
  o = await pay(stu(2), [{ productId: combo, quantity: 1 }]); check('…and the combo cannot be ordered', !o.ok && o.r.status === 409, `status ${o.r.status}`);
  r = await call('DELETE', `/api/admin/food/menu-items/${rice}`, { token: OWNER }); check('a dish that is inside a combo cannot be deleted', r.status === 409);
  d.prepare('UPDATE food_menu_items SET stock = 20, is_available = 1 WHERE id = ?').run(curry);

  // ---- LAST PORTION: 10 students at the same moment ----
  const race = await Promise.all(Array.from({ length: 10 }, (_, i) => pay(stu(10 + i), [{ productId: last, quantity: 1 }])));
  const winners = race.filter((x) => x.ok).length; const losers = race.filter((x) => !x.ok);
  const stockLeft = d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(last).stock;
  check('10 students tap the last cake together: exactly 1 gets it, stock never negative', winners === 1 && stockLeft === 0, `winners ${winners}, stock ${stockLeft}`);
  check('the 9 others get a clear "sold out / not enough" message (409), not a crash', losers.length === 9 && losers.every((x) => x.r.status === 409 || x.r.status === 400), losers.map((x) => x.r.status).join(','));
  check('the 9 others were not charged / got no order', d.prepare("SELECT COUNT(*) c FROM food_orders o JOIN food_order_items i ON i.order_id=o.id WHERE i.product_id=? AND o.payment_status='paid'").get(last).c === 1);

  // ---- DOUBLE TAP (same idempotency key) ----
  const key = 'dbl_' + Math.random();
  const body = { items: [{ productId: rice, quantity: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: key, pickupSlot: { type: 'quick', minutes: 15 } };
  const [x1, x2] = await Promise.all([call('POST', '/api/food/orders/create', { token: stu(20), body }), call('POST', '/api/food/orders/create', { token: stu(20), body })]);
  const checkouts = d.prepare('SELECT COUNT(*) c FROM food_checkouts WHERE student_id = ?').get(stu(20)).c;
  check('double tap on Pay creates ONE checkout', checkouts === 1, `checkouts ${checkouts}, statuses ${x1.status}/${x2.status}`);

  // ---- PRICE TAMPERING ----
  r = await call('POST', '/api/food/orders/create', { token: stu(21), body: { items: [{ productId: rice, quantity: 1, price: 1, unitPrice: 1 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'p_' + Math.random(), pickupSlot: { type: 'quick', minutes: 15 }, total: 1 } });
  const tot = d.prepare('SELECT grand_total FROM food_orders WHERE student_id = ?').get(stu(21));
  check('a tampered price from the phone is ignored (server charges ₹100 + ₹2 fee)', r.status < 300 && tot.grand_total === 102, `total ${tot?.grand_total}`);

  // ---- quantity abuse ----
  r = await call('POST', '/api/food/orders/create', { token: stu(22), body: { items: [{ productId: rice, quantity: -3 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'q_' + Math.random(), pickupSlot: { type: 'quick', minutes: 15 } } });
  check('negative quantity is refused', r.status === 400);
  r = await call('POST', '/api/food/orders/create', { token: stu(22), body: { items: [{ productId: rice, quantity: 500 }], paymentMethod: 'ONLINE_UPI', idempotencyKey: 'q2_' + Math.random(), pickupSlot: { type: 'quick', minutes: 15 } } });
  check('absurd quantity (500) is refused', r.status >= 400);

  // ---- STALL PAUSED / CLOSED ----
  await call('PATCH', `/api/admin/kreya27/stalls/${A}`, { token: OWNER, body: { isAccepting: false } });
  o = await pay(stu(23), [{ productId: rice, quantity: 1 }]); check('a paused stall cannot receive new orders', !o.ok, `status ${o.r.status}`);
  await call('PATCH', `/api/admin/kreya27/stalls/${A}`, { token: OWNER, body: { isAccepting: true } });

  // ---- STAFF cannot edit other stall's menu; sees combo order with contents ----
  const now2 = Date.now();
  d.exec(`INSERT INTO admin_users (id,email,name,status,created_at,updated_at,permissions) VALUES ('staffA','a@x.com','A','active',${now2},${now2},'["food","food.orders","food.inventory","foodvendor:${A}"]')`);
  const tA = await jwt('staffA');
  r = await call('POST', '/api/admin/food/menu-items', { token: tA, body: { vendorId: B, name: 'Sneaky', price: 10, stock: 5 } }); check("staff A cannot add a dish to stall B", r.status === 403);
  r = await call('PATCH', `/api/admin/food/menu-items/${last}`, { token: tA, body: { price: 1 } }); check("staff A cannot change stall B's price", r.status === 403 || r.status === 404);
  r = await call('GET', '/api/admin/food/orders', { token: tA }); const mine = r.data.orders;
  check('staff A sees the combo order and only A orders', mine.length >= 1 && mine.every((x) => x.vendor_id === A));
  const m = (await call('GET', '/api/admin/food/money/summary', { token: OWNER })).data; const paid = m.totals.onlineCollected + m.totals.cashCollected;
  check('money still adds up after combos/races (paid = stall + BLINTZY)', Math.abs(paid - (m.totals.stallEarns + m.totals.blintzyKeeps)) < 0.01, `${paid} vs ${m.totals.stallEarns}+${m.totals.blintzyKeeps}`);
  { const codes = d.prepare('SELECT pickup_otp FROM food_orders').all().map((x) => x.pickup_otp);
    check('every pickup code is a simple 6-digit number', codes.length >= 3 && codes.every((c) => /^[1-9]\d{5}$/.test(c)), codes.filter((c) => !/^[1-9]\d{5}$/.test(c)).slice(0, 5).join(',') + ' n=' + codes.length);
    check('no two orders ever share a pickup code', new Set(codes).size === codes.length, `${codes.length} orders`); }
  console.log(rows.join('\n'));
});
