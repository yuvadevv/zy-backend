// One phone making many new accounts gets them blocked. Throwaway in-memory DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { checkStudentAccess, clearDeviceFlags, cleanDeviceId } from '../backend/worker/src/middleware/deviceGuard.js';

const sql = new DatabaseSync(':memory:');
sql.exec("CREATE TABLE students (id TEXT PRIMARY KEY, email TEXT, account_status TEXT DEFAULT 'active', created_at INTEGER, updated_at INTEGER)");
const wrap = (stmt, params = []) => ({
  bind: (...p) => wrap(stmt, p),
  async first() { return stmt.get(...params) ?? null; },
  async all() { return { results: stmt.all(...params) }; },
  async run() { const r = stmt.run(...params); return { meta: { changes: Number(r.changes) } }; },
});
const env = { DB: { prepare: (q) => wrap(sql.prepare(q)) } };
const mk = (id, ageMs = 1000) => sql.prepare('INSERT INTO students (id,email,created_at) VALUES (?,?,?)').run(id, id + '@x.com', Date.now() - ageMs);
const status = (id) => sql.prepare('SELECT account_status s FROM students WHERE id=?').get(id).s;
const DEV = 'device-aaaaaaaaaaaaaaaa';

test('device id must look sane', () => {
  assert.equal(cleanDeviceId('x'), null);
  assert.equal(cleanDeviceId('<script>alert(1)</script>'), null);
  assert.equal(cleanDeviceId(DEV), DEV);
});

test('4 new accounts are fine, the 5th blocks all 5 new accounts', async () => {
  for (let i = 1; i <= 4; i++) { mk('a' + i); assert.equal((await checkStudentAccess(env, 'a' + i, DEV)).blocked, false); }
  mk('a5');
  assert.equal((await checkStudentAccess(env, 'a5', DEV)).blocked, true);
  for (let i = 1; i <= 5; i++) assert.equal(status('a' + i), 'blocked');
});

test('a blocked account is refused even without a device id', async () => {
  assert.equal((await checkStudentAccess(env, 'a1', null)).blocked, true);
});

test('admin unblock clears the device rule for that student', async () => {
  sql.prepare("UPDATE students SET account_status='active' WHERE id='a1'").run();
  await clearDeviceFlags(env, 'a1');
  assert.equal((await checkStudentAccess(env, 'a1', DEV)).blocked, false);
});

test('old accounts logging in on a shared phone are not counted', async () => {
  const D2 = 'device-bbbbbbbbbbbbbbbb';
  for (let i = 1; i <= 8; i++) { mk('old' + i, 40 * 24 * 3600 * 1000); assert.equal((await checkStudentAccess(env, 'old' + i, D2)).blocked, false); }
});

test('different phones do not add up', async () => {
  for (let i = 1; i <= 6; i++) { mk('p' + i); assert.equal((await checkStudentAccess(env, 'p' + i, 'device-phone-' + String(i).padStart(10, '0'))).blocked, false); }
});

// ---- the admin "Block" button path: PATCH /users/:id/status then the student API ----
import { handlePatchUserStatus } from '../backend/worker/src/routes/admin/users.js';
sql.exec('CREATE TABLE IF NOT EXISTS audit_logs (id TEXT, actor_id TEXT, actor_role TEXT, action TEXT, entity_type TEXT, entity_id TEXT, after_value TEXT, created_at INTEGER)');
const adminCtx = { admin: { id: 'admin_dev', role: 'super_admin' } };
const press = async (id, status) => (await handlePatchUserStatus(new Request('http://t/x', { method: 'PATCH', body: JSON.stringify({ status }) }), env, adminCtx, id)).json();

test('admin Block button: student is refused at once, Unblock lets them back in', async () => {
  mk('victim');
  assert.equal((await checkStudentAccess(env, 'victim', 'device-victim-0000000000')).blocked, false);
  assert.equal((await press('victim', 'blocked')).data.status, 'blocked');
  assert.equal(status('victim'), 'blocked');
  assert.equal((await checkStudentAccess(env, 'victim', 'device-victim-0000000000')).blocked, true);
  assert.equal((await press('victim', 'active')).data.status, 'active');
  assert.equal((await checkStudentAccess(env, 'victim', 'device-victim-0000000000')).blocked, false);
  assert.equal((await press('victim', 'banana')).error.code, 'BAD_REQUEST');
  assert.equal((await press('nobody', 'blocked')).error.code, 'NOT_FOUND');
});

// ---- the limit comes from the admin panel setting ----
import { handleSetDeviceLimit, handleGetDeviceLimit } from '../backend/worker/src/routes/admin/security.js';
import { invalidateDeviceLimit, getDeviceLimit } from '../backend/worker/src/middleware/deviceGuard.js';
sql.exec('CREATE TABLE IF NOT EXISTS platform_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_at INTEGER, updated_by TEXT)');
env.DB.batch = async (list) => { for (const q of list) await q.run(); return []; };
const setLimit = async (limit) => (await handleSetDeviceLimit(new Request('http://t/x', { method: 'PUT', body: JSON.stringify({ limit }) }), env, adminCtx)).json();

test('admin changes the limit: bad values refused, new limit used straight away', async () => {
  assert.equal((await setLimit(1)).error.code, 'BAD_REQUEST');
  assert.equal((await setLimit(99)).error.code, 'BAD_REQUEST');
  assert.equal((await setLimit('abc')).error.code, 'BAD_REQUEST');
  assert.equal((await setLimit(3)).data.limit, 3);
  assert.equal(await getDeviceLimit(env), 3);
  const D3 = 'device-limit3-0000000000';
  for (let i = 1; i <= 2; i++) { mk('l' + i); assert.equal((await checkStudentAccess(env, 'l' + i, D3)).blocked, false); }
  mk('l3');
  assert.equal((await checkStudentAccess(env, 'l3', D3)).blocked, true); // 3rd new account trips a limit of 3
  const g = (await (await handleGetDeviceLimit(new Request('http://t/x'), env)).json()).data;
  assert.equal(g.limit, 3); assert.ok(g.devices.length >= 1);
  await setLimit(5); assert.equal(await getDeviceLimit(env), 5);
});
