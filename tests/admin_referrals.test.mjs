// Admin can add / edit / delete referrals, and coins follow. Throwaway in-memory DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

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




import { handleAdminGetReferrals, handleAdminUpdateReferral, handleAdminDeleteReferral, handleAdminCreateReferral } from '../backend/worker/src/routes/admin/referrals.js';
import { ensureCoinSchema } from '../backend/worker/src/services/coinService.js';

const env = { DB: makeDB(), ENVIRONMENT: 'development' };
const raw = env.DB.raw;
raw.exec(`CREATE TABLE IF NOT EXISTS student_referral_codes (student_id TEXT PRIMARY KEY, referral_code TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS referrals (id TEXT PRIMARY KEY, referrer_id TEXT NOT NULL, referred_id TEXT UNIQUE NOT NULL, referral_code TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','qualified','reversed')) DEFAULT 'pending', qualifying_order_id TEXT, qualified_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);
await ensureCoinSchema(env.DB);
raw.exec('PRAGMA foreign_keys = OFF');
const now = Date.now();
const ex = (q, ...p) => raw.prepare(q).run(...p);
const cols = (t) => raw.prepare(`PRAGMA table_info(${t})`).all();
const ins = (t, o) => { const cs = cols(t); const full = { ...o }; for (const c of cs) if (c.notnull && c.dflt_value == null && !c.pk && full[c.name] === undefined) full[c.name] = /(_at|amount|total|price|count)$/.test(c.name) ? now : 'x_' + c.name + '_' + (o.id || ''); const ks = Object.keys(full).filter((k) => cs.some((c) => c.name === k)); ex(`INSERT OR REPLACE INTO ${t} (${ks.join(',')}) VALUES (${ks.map(() => '?').join(',')})`, ...ks.map((k) => full[k])); };
for (const s of ['a', 'b', 'c']) ins('students', { id: 's_' + s, email: s + '@x.com', name: 'Stu ' + s, roll_number: 'R' + s.toUpperCase(), phone: '9' + s, account_status: 'active', created_at: now });
const admin = { id: 'owner', role: 'super_admin', permissions: ['*'] };
const ctx = { admin };
const req = (b) => new Request('http://t/x', { method: 'POST', body: JSON.stringify(b) });
const bal = (id) => raw.prepare('SELECT coin_balance AS b FROM students WHERE id=?').get(id).b || 0;
let rid;

test('admin adds a qualified referral and both people get coins', async () => {
  const res = await (await handleAdminCreateReferral(req({ referrer: 'RA', referred: 'b@x.com', status: 'qualified' }), env, ctx)).json();
  assert.equal(res.data.status, 'qualified'); rid = res.data.id;
  assert.ok(bal('s_a') > 0 && bal('s_b') >= 0);
  const dup = await (await handleAdminCreateReferral(req({ referrer: 'RC', referred: 'RB' }), env, ctx)).json();
  assert.equal(dup.error.code, 'CONFLICT');
  const self = await (await handleAdminCreateReferral(req({ referrer: 'RA', referred: 'RA' }), env, ctx)).json();
  assert.equal(self.error.code, 'BAD_REQUEST');
});

test('list shows who is who and searches', async () => {
  const r = await (await handleAdminGetReferrals(new Request('http://t/x?q=stu%20a'), env)).json();
  assert.equal(r.data.referrals.length, 1);
  assert.equal(r.data.referrals[0].referrer_roll, 'RA'); assert.equal(r.data.referrals[0].referred_email, 'b@x.com');
});

test('moving the referrer moves the reward', async () => {
  const before = bal('s_a');
  assert.ok(before > 0);
  const res = await (await handleAdminUpdateReferral(req({ referrer: 'RC' }), env, ctx, rid)).json();
  assert.ok(res.data.changes.referrer);
  assert.equal(bal('s_a'), 0); assert.equal(bal('s_c'), before);
});

test('setting it to reversed takes the coins back, qualified pays again', async () => {
  const c = bal('s_c');
  await handleAdminUpdateReferral(req({ status: 'reversed' }), env, ctx, rid);
  assert.equal(bal('s_c'), 0);
  const bad = await (await handleAdminUpdateReferral(req({ status: 'nope' }), env, ctx, rid)).json();
  assert.equal(bad.error.code, 'BAD_REQUEST');
  await handleAdminUpdateReferral(req({ status: 'qualified' }), env, ctx, rid);
  assert.equal(bal('s_c'), c);
});

test('delete removes it and takes coins back', async () => {
  const res = await (await handleAdminDeleteReferral(req({}), env, ctx, rid)).json();
  assert.equal(res.data.deleted, true); assert.equal(bal('s_c'), 0);
  assert.equal(raw.prepare('SELECT COUNT(*) n FROM referrals').get().n, 0);
});

// ---- leaderboard editing ----
import { handleAdminGetBoard, handleAdminSetBoardEntry, placeAtPosition } from '../backend/worker/src/routes/admin/referrals.js';
import { getReferralLeaderboard } from '../backend/worker/src/services/referralService.js';
const put = async (sid, b) => (await handleAdminSetBoardEntry(new Request('http://t/x', { method: 'PUT', body: JSON.stringify(b) }), env, ctx, sid)).json();
const boardNow = async () => (await (await handleAdminGetBoard(new Request('http://t/x'), env)).json()).data.board;

test('board: edit count re-ranks automatically, reset restores', async () => {
  for (const s of ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9']) ins('students', { id: 's_' + s, email: s + '@x.com', name: 'P ' + s, roll_number: 'R' + s.toUpperCase(), phone: '8' + s, account_status: 'active', created_at: now });
  // x1 has 3 referrals, x2 has 2, x3 has 1 (referred by the students x4..x9)
  const link = (ref, who) => ex("INSERT INTO referrals (id, referrer_id, referred_id, referral_code, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", 'r_' + who, 's_' + ref, 's_' + who, 'C' + ref, 'pending', now + Number(who.slice(1)), now);
  link('x1', 'x4'); link('x1', 'x5'); link('x1', 'x6'); link('x2', 'x7'); link('x2', 'x8'); link('x3', 'x9');
  let b = await boardNow();
  assert.deepEqual(b.map((r) => [r.roll_number, r.shown_count]), [['RX1', 3], ['RX2', 2], ['RX3', 1]]);
  const r = await put('s_x3', { count: 10 });
  assert.equal(r.data.entry.rank, 1); assert.equal(r.data.entry.shown_count, 10); assert.equal(r.data.entry.real_count, 1);
  const pub = await getReferralLeaderboard(env.DB, 'connectors', 5);
  assert.equal(pub[0].student_id, 's_x3'); assert.equal(pub[0].count, 10); // students see the new position
  const reset = await put('s_x3', { reset: true });
  assert.equal(reset.data.entry.rank, 3); assert.equal(reset.data.entry.adjusted, false);
});

test('board: set a position and the count follows', async () => {
  const r = await put('s_x3', { position: 2 });
  assert.equal(r.data.entry.rank, 2); assert.equal(r.data.entry.shown_count, 2); // ties with the person pushed down, but wins the tie
  const top = await put('s_x3', { position: 1 });
  assert.equal(top.data.entry.rank, 1); assert.equal(top.data.entry.shown_count, 4);
  assert.equal((await put('s_x3', { position: 0 })).error.code, 'BAD_REQUEST');
  assert.equal((await put('s_x3', { count: -2 })).error.code, 'BAD_REQUEST');
  assert.equal((await put('nobody', { count: 3 })).error.code, 'NOT_FOUND');
  await put('s_x3', { reset: true });
});

test('board: any position works, even between two people with the same count', async () => {
  // x4 refers x1: x3 and x4 are now tied on 1 referral
  ex("INSERT INTO referrals (id, referrer_id, referred_id, referral_code, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)", 'r_x1', 's_x4', 's_x1', 'Cx4', 'pending', now + 50, now);
  const base = (await boardNow()).map((r) => r.roll_number + ':' + r.shown_count);
  assert.deepEqual(base, ['RX1:3', 'RX2:2', 'RX3:1', 'RX4:1']);
  // put x2 at position 3: right between the tied x3 and x4 (the case that used to be refused)
  const r = await put('s_x2', { position: 3 });
  assert.equal(r.error, undefined); assert.equal(r.data.entry.rank, 3);
  assert.deepEqual((await boardNow()).map((r) => r.roll_number), ['RX1', 'RX3', 'RX2', 'RX4']);
  // and the other places
  assert.equal((await put('s_x2', { position: 4 })).data.entry.rank, 4);
  assert.equal((await put('s_x2', { position: 2 })).data.entry.rank, 2);
  assert.equal((await put('s_x2', { position: 1 })).data.entry.rank, 1);
  assert.equal((await put('s_x4', { position: 9 })).data.entry.rank, 4); // beyond the end = last
  for (const id of ['s_x2', 's_x4']) await put(id, { reset: true });
  assert.deepEqual((await boardNow()).map((r) => r.roll_number), ['RX1', 'RX2', 'RX3', 'RX4']);
});

test('placeAtPosition picks a count and a spot', () => {
  assert.equal(placeAtPosition([{ score: 5 }], 1).score, 6);
  const mid = placeAtPosition([{ score: 5, first_at: 10 }, { score: 5, first_at: 20 }], 2);
  assert.equal(mid.score, 5); assert.equal(mid.pin, 15);
  assert.equal(placeAtPosition([{ score: 5, first_at: 10 }, { score: 3, first_at: 20 }], 2).score, 3);
});
