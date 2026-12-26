// Full HTTP-level end-to-end run of KREYA'27 through the real worker (routes, auth, payment, pickup) on a throwaway SQLite DB.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { invalidateKreyaCache } from '../backend/worker/src/services/kreya27Service.js';
import worker from '../backend/worker/src/index.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const raw = fs.readFileSync(new URL('../schema_utf8.sql', import.meta.url), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).join('\n');
  for (const stmt of raw.split(/\n(?=CREATE (?:TABLE|INDEX|UNIQUE INDEX|VIEW|TRIGGER) )/)) { try { sql.exec(stmt.trim()); } catch { /* stale dump bits */ } }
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


const USERS = Number(process.env.USERS || 5000);
const BATCH = Number(process.env.BATCH || 250);
const d = env.DB.raw; const now = Date.now();
d.exec('PRAGMA foreign_keys = OFF');
const safe = (q) => { try { d.exec(q); } catch {} };
safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
safe(`ALTER TABLE students ADD COLUMN academic_profile_completed INTEGER DEFAULT 0`); safe(`ALTER TABLE students ADD COLUMN avatar_url TEXT`);
d.exec('BEGIN');
const ins = d.prepare(`INSERT INTO students (id,roll_number,name,phone,email,college_id,branch_id,study_year_id,semester_id,section,account_status,created_at,updated_at,block_id,academic_profile_completed) VALUES (?,?,?,?,?, 'COL-001','b','y','s','A','active',?,?,'blk',1)`);
for (let i = 0; i < USERS; i++) ins.run(`test_student_L${i}`, `R${i}`, `Student ${i}`, `9${String(i).padStart(9, '0')}`, `l${i}@x.com`, now, now);
d.exec('COMMIT');

const stalls = [];
for (let i = 1; i <= 12; i++) stalls.push((await call('POST', '/api/admin/kreya27/stalls', { token: OWNER, body: { name: `Stall ${i}`, stallCode: `F-${String(i).padStart(2, '0')}`, cuisine: 'Food' } })).data.stall.id);
const dishes = [];
for (const v of stalls) for (let k = 0; k < 6; k++) { const x = await call('POST', '/api/admin/food/menu-items', { token: OWNER, body: { vendorId: v, name: `Dish ${k}`, price: 80 + k * 10, stock: 999, category_id: 'snacks', dietary: 'veg' } }); if (!x.data) { console.log(x.status, JSON.stringify(x.json)); process.exit(1); } dishes.push(x.data.item.id); }
const limited = (await call('POST', '/api/admin/food/menu-items', { token: OWNER, body: { vendorId: stalls[0], name: 'Limited Special', price: 50, stock: 100, category_id: 'snacks', dietary: 'veg' } })).data.item.id;

const lat = { read: [], order: [], verify: [] }; const errs = {};
const timed = async (k, fn) => { const t = performance.now(); const r = await fn(); lat[k].push(performance.now() - t); return r; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0; };
const bad = (k) => { errs[k] = (errs[k] || 0) + 1; };

async function student(i) {
  const tok = `test_student_L${i}`;
  // browse: event, stalls, dishes, board (what the fest page loads)
  for (const p of ['/api/kreya27/event', '/api/food/vendors?scope=kreya27', '/api/food/products?scope=kreya27', '/api/kreya27/leaderboard']) {
    const r = await timed('read', () => call('GET', p, { token: tok })); if (r.status !== 200) bad('read ' + r.status);
  }
  if (i % 5 === 4) return; // 20% only browse
  const pick = i % 17 === 0 ? [{ productId: limited, quantity: 1 }] : [{ productId: dishes[i % dishes.length], quantity: 1 + (i % 2) }, ...(i % 4 === 0 ? [{ productId: dishes[(i * 7) % dishes.length], quantity: 1 }] : [])];
  const r = await timed('order', () => call('POST', '/api/food/orders/create', { token: tok, body: { items: pick, paymentMethod: 'ONLINE_UPI', idempotencyKey: `L${i}`, pickupSlot: { type: 'quick', minutes: 15 } } }));
  if (r.status >= 300) { bad('order ' + r.status + ' ' + (r.json?.error?.code || '') + ' ' + String(r.json?.error?.message || '').slice(0, 70)); return; }
  const c = r.data;
  const v = await timed('verify', () => call('POST', '/api/food/orders/verify-payment', { token: tok, body: { checkoutId: c.checkoutId || c.checkout?.id || c.id, providerOrderId: c.razorpayOrderId || c.razorpay_order_id || c.razorpay?.orderId || c.payment?.providerOrderId || c.paymentData?.providerOrderId, providerPaymentId: `pay_${i}`, providerSignature: 'mock' } }));
  if (v.status !== 200) bad('verify ' + v.status);
}

const t0 = performance.now();
for (let s = 0; s < USERS; s += BATCH) await Promise.all(Array.from({ length: Math.min(BATCH, USERS - s) }, (_, k) => student(s + k)));
const secs = (performance.now() - t0) / 1000;
const orders = d.prepare("SELECT COUNT(*) c FROM food_orders WHERE payment_status='paid'").get().c;
const lim = d.prepare('SELECT stock FROM food_menu_items WHERE id=?').get(limited).stock;
const sold = d.prepare("SELECT COALESCE(SUM(i.quantity),0) q FROM food_order_items i JOIN food_orders o ON o.id=i.order_id WHERE i.product_id=? AND o.payment_status='paid'").get(limited).q;
const dupTok = d.prepare("SELECT COUNT(*) c FROM (SELECT token_number, vendor_id, date(created_at/1000,'unixepoch') dd, COUNT(*) n FROM food_orders GROUP BY token_number, vendor_id, dd HAVING n > 1)").get().c;
const ms = (await call('GET', '/api/admin/food/money/summary', { token: OWNER })).data;
const paid = ms.totals.onlineCollected + ms.totals.cashCollected;
console.log(JSON.stringify({
  users: USERS, seconds: Math.round(secs * 10) / 10, requests: lat.read.length + lat.order.length + lat.verify.length, requestsPerSecond: Math.round((lat.read.length + lat.order.length + lat.verify.length) / secs),
  paidOrders: orders, ordersPerSecond: Math.round(orders / secs),
  latencyMs: { readP50: Math.round(pct(lat.read, .5)), readP95: Math.round(pct(lat.read, .95)), orderP50: Math.round(pct(lat.order, .5)), orderP95: Math.round(pct(lat.order, .95)), verifyP95: Math.round(pct(lat.verify, .95)) },
  errors: errs, limitedStockLeft: lim, limitedSold: sold, oversold: sold > 100, duplicateTokens: dupTok,
  moneyAddsUp: Math.abs(paid - (ms.totals.stallEarns + ms.totals.blintzyKeeps)) < 0.01, moneyOrders: ms.totals.orders,
}, null, 1));
