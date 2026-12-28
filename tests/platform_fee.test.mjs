import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getPlatformFee, setPlatformFee, DEFAULT_PLATFORM_FEE } from '../backend/worker/src/services/foodMoneyService.js';

function db() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE platform_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT, updated_by TEXT, updated_at INTEGER)');
  const wrap = (stmt, p = []) => ({ bind: (...x) => wrap(stmt, x), async first() { return stmt.get(...p) ?? null; }, async run() { stmt.run(...p); return { success: true }; } });
  return { prepare: (q) => wrap(sql.prepare(q)) };
}

test('platform fee defaults to ₹4.9 and the admin can change it', async () => {
  const d = db();
  assert.equal(DEFAULT_PLATFORM_FEE, 4.9);
  assert.equal(await getPlatformFee(d), 4.9);
  await setPlatformFee(d, 6, 'owner');
  assert.equal(await getPlatformFee(d), 6);
  await setPlatformFee(d, 0, 'owner');
  assert.equal(await getPlatformFee(d), 0);
});
