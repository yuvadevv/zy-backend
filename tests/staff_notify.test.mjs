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



import { handleStaffNotifyAudience, handleStaffNotifySend, handleStaffNotifyOptions } from '../backend/worker/src/routes/admin/staffNotify.js';
import { ensurePushTables } from '../backend/worker/src/routes/pushNotifications.js';

const env = { DB: makeDB(), ENVIRONMENT: 'development' };
await ensurePushTables(env.DB);
import { ensureFoodTables } from '../backend/worker/src/routes/food.js';
await ensureFoodTables(env.DB);
const raw = env.DB.raw;
raw.exec('PRAGMA foreign_keys = OFF'); // the dumped test schema still points one FK at a renamed table
const now = Date.now();
const ex = (q, ...p) => raw.prepare(q).run(...p);
const cols = (t) => raw.prepare(`PRAGMA table_info(${t})`).all();
const ins = (t, o) => { const cs = cols(t); const full = { ...o }; for (const c of cs) if (c.notnull && c.dflt_value == null && !c.pk && full[c.name] === undefined) full[c.name] = /(_at|amount|total|price|count)$/.test(c.name) ? now : 'x_' + c.name + '_' + (o.id || ''); const ks = Object.keys(full).filter((k) => cs.some((c) => c.name === k)); ex(`INSERT OR REPLACE INTO ${t} (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map((k) => full[k])); };

ins('food_vendors', { id: 'v_campus', name: 'Chopsticks', status: 'active', counter_location: 'Block A', created_at: now, updated_at: now });
ins('food_vendors', { id: 'v_other', name: 'PizzaHub', status: 'active', counter_location: 'Block A', created_at: now, updated_at: now });
ins('food_vendors', { id: 'v_fest', name: 'Fest Stall', status: 'active', counter_location: 'Block A', event_scope: 'kreya27', created_at: now, updated_at: now });
for (const s of ['s1', 's2', 's3', 's4']) ins('students', { id: s, email: s + '@x.com', name: s, account_status: 'active', roll_number: 'R' + s, phone: '9' + s, created_at: now });
const order = (id, st, v) => ins('food_orders', { id, student_id: st, vendor_id: v, status: 'completed', payment_status: 'paid', total_amount: 100, subtotal: 100, created_at: now, updated_at: now });
order('o1', 's1', 'v_campus'); order('o2', 's2', 'v_fest'); order('o3', 's3', 'v_other');
for (const s of ['s1', 's2', 's4']) ins('push_subscriptions', { id: 'p_' + s, student_id: s, fcm_token: 'tok_' + s, is_active: 1, created_at: now, updated_at: now });

for (const a of ['owner', 'staff1', 'staff-ok', 'k1', 'spam']) { try { ins('admin_users', { id: a, email: a + '@x.com', status: 'active', created_at: now, updated_at: now }); } catch (e) { console.log('admin_users', e.message); } }
const owner = { role: 'super_admin', permissions: ['*'], id: 'owner' };
const counterStaff = { role: 'sub_admin', permissions: ['food', 'foodvendor:v_campus'], id: 'staff1' };
const kreyaStaff = { role: 'sub_admin', permissions: ['kreya'], id: 'k1' };
const get = async (h, admin, qs) => (await h(new Request('http://t/x?' + qs), env, { admin })).json();

test('owner sees real counts per audience', async () => {
  const all = (await get(handleStaffNotifyAudience, owner, 'scope=all')).data;
  assert.equal(all.enabledStudents, 3); assert.equal(all.audienceSize, 4); assert.equal(all.notEnabled, 1);
  const kreya = (await get(handleStaffNotifyAudience, owner, 'scope=kreya')).data;
  assert.equal(kreya.audienceSize, 1); assert.equal(kreya.enabledStudents, 1);
  const campus = (await get(handleStaffNotifyAudience, owner, 'scope=campus')).data;
  assert.equal(campus.audienceSize, 2); assert.equal(campus.enabledStudents, 1);
  const pizza = (await get(handleStaffNotifyAudience, owner, 'scope=counter&vendorId=v_other')).data;
  assert.equal(pizza.audienceSize, 1); assert.equal(pizza.enabledStudents, 0);
});

test('counter staff can only reach their own counter', async () => {
  assert.equal((await get(handleStaffNotifyAudience, counterStaff, 'scope=all')).error?.code, 'FORBIDDEN');
  assert.equal((await get(handleStaffNotifyAudience, counterStaff, 'scope=counter&vendorId=v_other')).error?.code, 'FORBIDDEN');
  const mine = (await get(handleStaffNotifyAudience, counterStaff, 'scope=counter')).data;
  assert.equal(mine.audienceSize, 1); assert.equal(mine.enabledStudents, 1);
  const opts = (await get(handleStaffNotifyOptions, counterStaff, '')).data;
  assert.deepEqual(opts.vendors.map((v) => v.id), ['v_campus']); assert.equal(opts.scopes.all, false);
});

test('KREYA staff are limited to fest stalls', async () => {
  assert.equal((await get(handleStaffNotifyAudience, kreyaStaff, 'scope=all')).error?.code, 'FORBIDDEN');
  assert.equal((await get(handleStaffNotifyAudience, kreyaStaff, 'scope=campus')).error?.code, 'FORBIDDEN');
  assert.equal((await get(handleStaffNotifyAudience, kreyaStaff, 'scope=counter&vendorId=v_campus')).error?.code, 'FORBIDDEN');
  assert.equal((await get(handleStaffNotifyAudience, kreyaStaff, 'scope=kreya')).data.audienceSize, 1);
});

test('sending validates input, saves in-app message only for the audience, and is limited', async () => {
  const send = async (admin, body) => (await handleStaffNotifySend(new Request('http://t/x', { method: 'POST', body: JSON.stringify(body) }), env, { admin })).json();
  assert.equal((await send(owner, { scope: 'all', title: '', message: 'x' })).error?.code, 'BAD_REQUEST');
  assert.equal((await send(owner, { scope: 'all', title: 'a', message: 'b', actionUrl: '//evil.com' })).error?.code, 'BAD_REQUEST');
  assert.equal((await send(counterStaff, { scope: 'all', title: 'a', message: 'b' })).error?.code, 'FORBIDDEN');
  const ok = await send({ ...counterStaff, id: 'staff-ok' }, { scope: 'counter', title: 'Hot samosas', message: 'Fresh batch ready at Chopsticks' });
  assert.equal(ok.success, true, JSON.stringify(ok));
  assert.equal(ok.data.targetCount, 1);
  const recips = raw.prepare("SELECT user_id FROM notification_recipients WHERE notification_id = ?").all('notif_' + ok.data.campaignId).map((r) => r.user_id);
  assert.deepEqual(recips, ['s1'], 'only the counter customer gets the in-app copy');
  let last; for (let i = 0; i < 7; i++) last = await send({ ...owner, id: 'spam' }, { scope: 'kreya', title: 't', message: 'm' });
  assert.equal(last.error?.code, 'RATE_LIMITED');
});
