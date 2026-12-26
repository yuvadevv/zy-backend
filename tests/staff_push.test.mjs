import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { registerStaffToken, notifyVendorStaff } from '../backend/worker/src/services/staffPushService.js';

const sql = new DatabaseSync(':memory:');
sql.exec("CREATE TABLE admin_users (id TEXT PRIMARY KEY, status TEXT, permissions TEXT)");
sql.exec(`INSERT INTO admin_users VALUES ('a1','active','["food","foodvendor:fv_1"]'),('a2','active','["food","foodvendor:fv_2"]'),('a3','suspended','["food","foodvendor:fv_1"]')`);
const wrap = (st, p = []) => ({ bind: (...x) => wrap(st, x), async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { st.run(...p); return { success: true }; } });
const env = { DB: { prepare: (q) => wrap(sql.prepare(q)) }, ENVIRONMENT: 'development' };

test('only active staff of that stall are pushed', async () => {
  for (const [a, t] of [['a1', 'mock_token_aaaaaaaaaaaaaaaaaaaa'], ['a2', 'mock_token_bbbbbbbbbbbbbbbbbbbb'], ['a3', 'mock_token_cccccccccccccccccccc']]) await registerStaffToken(env, a, t, 'test');
  assert.equal((await notifyVendorStaff(env, 'fv_1', { title: 't', body: 'b' })).sent, 1);
  assert.equal((await notifyVendorStaff(env, 'fv_2', { title: 't', body: 'b' })).sent, 1);
  assert.equal((await notifyVendorStaff(env, 'fv_9', { title: 't', body: 'b' })).sent, 0);
  await registerStaffToken(env, 'a2', 'mock_token_aaaaaaaaaaaaaaaaaaaa', 'shared phone'); // shared phone moves to a2
  assert.equal((await notifyVendorStaff(env, 'fv_1', { title: 't', body: 'b' })).sent, 0);
  await assert.rejects(registerStaffToken(env, 'a1', 'short'));
});
