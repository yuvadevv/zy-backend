// Runs the real service code against a throwaway in-memory SQLite database (nothing touches the live D1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { upsertStudent, relinkStudentByEmail, getStudentByUserId, verifyStudentAcademicProfile } from '../backend/worker/src/services/studentService.js';
import { creditCoins, debitCoins, getCoinBalance, refundCoinsForOrder } from '../backend/worker/src/services/coinService.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys = ON');
  sql.exec(`
    CREATE TABLE students (id TEXT PRIMARY KEY, roll_number TEXT UNIQUE NOT NULL, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL, email TEXT UNIQUE,
      college_id TEXT NOT NULL, branch_id TEXT NOT NULL, study_year_id TEXT NOT NULL, semester_id TEXT NOT NULL, section TEXT, account_status TEXT NOT NULL,
      password_hash TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, block_id TEXT, classroom_id TEXT, last_login_at INTEGER, last_active_at INTEGER,
      academic_profile_completed INTEGER DEFAULT 0, avatar_url TEXT);
    CREATE TABLE colleges (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE branches (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE academic_years (id TEXT PRIMARY KEY, label TEXT); CREATE TABLE semesters (id TEXT PRIMARY KEY, label TEXT);
    CREATE TABLE sections (id TEXT PRIMARY KEY, name TEXT); CREATE TABLE blocks (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE orders (internal_id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES students(id), payment_status TEXT);
    CREATE TABLE food_orders (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, payment_status TEXT, coins_used INTEGER NOT NULL DEFAULT 0, coin_discount REAL NOT NULL DEFAULT 0);
    CREATE TABLE food_checkouts (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, coins_used INTEGER NOT NULL DEFAULT 0, coin_discount REAL NOT NULL DEFAULT 0);
    CREATE TABLE referrals (id TEXT PRIMARY KEY, referrer_id TEXT NOT NULL REFERENCES students(id), referred_id TEXT UNIQUE NOT NULL REFERENCES students(id),
      referral_code TEXT, status TEXT, qualifying_order_id TEXT, qualified_at INTEGER, created_at INTEGER, updated_at INTEGER, qualifying_ref TEXT, referrer_coins INTEGER DEFAULT 0, referee_coins INTEGER DEFAULT 0);
    CREATE TABLE student_referral_codes (student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE, referral_code TEXT UNIQUE, created_at INTEGER);
    CREATE TABLE notifications (id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES students(id));
  `);
  const wrap = (stmt, params = []) => ({
    bind: (...p) => wrap(stmt, p),
    async first() { return stmt.get(...params) ?? null; },
    async all() { return { results: stmt.all(...params) }; },
    async run() { const r = stmt.run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
    _stmt: stmt, _params: params,
  });
  const db = {
    prepare: (q) => wrap(sql.prepare(q)),
    async batch(list) {
      const out = [];
      sql.exec('BEGIN');
      try { for (const s of list) { const r = s._stmt.run(...s._params); out.push({ meta: { changes: Number(r.changes) } }); } sql.exec('COMMIT'); }
      catch (e) { sql.exec('ROLLBACK'); throw e; }
      return out;
    },
    raw: sql,
  };
  return db;
}
const base = { college_id: 'COL-001', branch_id: 'b_cse', block_id: 'blk1', semester_id: 's_1' };
const stu = (id, extra = {}) => ({ id, name: 'Test ' + id, phone: '9' + String(Math.abs([...id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7))).padStart(9, '1').slice(0, 9), email: `${id}@mail.com`, roll_number: 'R' + id.toUpperCase() + '001', study_year_id: 'y_2', section: 'A', ...base, ...extra });

test('student and faculty profiles both complete; faculty needs no year / section', async () => {
  const db = makeDB();
  const s = await upsertStudent(db, stu('alice'));
  assert.equal(s.academic_profile_completed, true);
  const f = await upsertStudent(db, { ...stu('prof'), user_type: 'faculty', study_year_id: 'faculty', semester_id: 'faculty', section: null });
  assert.equal(f.user_type, 'faculty');
  assert.equal(f.academic_profile_completed, true);
  assert.equal((await verifyStudentAcademicProfile(db, 'prof')).valid, true);
  const incomplete = await upsertStudent(db, { ...stu('bob'), branch_id: '' });
  assert.equal(incomplete.academic_profile_completed, false);
});

test('roll number held by a real account names that account instead of a vague error', async () => {
  const db = makeDB();
  await upsertStudent(db, stu('alice'));
  await assert.rejects(
    () => upsertStudent(db, { ...stu('mallory'), roll_number: 'RALICE001' }),
    (e) => e.code === 'ROLL_NUMBER_DUPLICATE' && /al\*+@mail\.com/.test(e.message)
  );
  // the same account saving again is never a duplicate
  await upsertStudent(db, { ...stu('alice'), name: 'Alice Renamed' });
});

test('a half-finished leftover row (no profile, no orders) does not block the real owner', async () => {
  const db = makeDB();
  await upsertStudent(db, { ...stu('ghost'), branch_id: '', roll_number: 'RTAKEN001' });          // never completed
  const real = await upsertStudent(db, { ...stu('real'), roll_number: 'RTAKEN001' });
  assert.equal(real.roll_number, 'RTAKEN001');
  const ghost = db.raw.prepare("SELECT roll_number FROM students WHERE id = 'ghost'").get();
  assert.match(ghost.roll_number, /^RELEASED-/);
});

test('same verified email on a NEW login id keeps the profile, orders, coins and referrals (no roll number re-ask)', async () => {
  const db = makeDB();
  await upsertStudent(db, stu('old1'));
  await upsertStudent(db, stu('friend'));
  db.raw.exec("INSERT INTO orders VALUES ('o1','old1','paid'); INSERT INTO food_orders (id, student_id, payment_status) VALUES ('f1','old1','paid');");
  db.raw.exec("INSERT INTO referrals (id, referrer_id, referred_id, status) VALUES ('r1','old1','friend','pending'); INSERT INTO notifications VALUES ('n1','old1');");
  await creditCoins(db, 'old1', 25, 'referral_reward', 'k1');

  const moved = await relinkStudentByEmail(db, 'new-google-id', 'OLD1@mail.com');
  assert.deepEqual(moved, { from: 'old1', to: 'new-google-id' });
  const me = await getStudentByUserId(db, 'new-google-id');
  assert.equal(me.roll_number, 'ROLD1001');
  assert.equal(me.academic_profile_completed, true);
  assert.equal(await getCoinBalance(db, 'new-google-id'), 25);
  assert.equal(db.raw.prepare("SELECT student_id FROM food_orders WHERE id='f1'").get().student_id, 'new-google-id');
  assert.equal(db.raw.prepare("SELECT referrer_id FROM referrals WHERE id='r1'").get().referrer_id, 'new-google-id');
  assert.equal(db.raw.prepare("SELECT student_id FROM notifications WHERE id='n1'").get().student_id, 'new-google-id');
  assert.equal(await relinkStudentByEmail(db, 'nobody', 'unknown@mail.com'), null);
});

test('coins: credit and debit are idempotent, never go negative, and refunds come back once', async () => {
  const db = makeDB();
  await upsertStudent(db, stu('carol'));
  assert.equal((await creditCoins(db, 'carol', 30, 'referral_reward', 'ref1')).credited, true);
  assert.equal((await creditCoins(db, 'carol', 30, 'referral_reward', 'ref1')).credited, false);   // same key: no double pay
  assert.equal(await getCoinBalance(db, 'carol'), 30);

  assert.equal((await debitCoins(db, 'carol', 100, 'order_redeem', 'redeem:x')).ok, false);          // not enough
  assert.equal(await getCoinBalance(db, 'carol'), 30);
  assert.equal((await debitCoins(db, 'carol', 12, 'order_redeem', 'redeem:c1')).ok, true);
  assert.equal((await debitCoins(db, 'carol', 12, 'order_redeem', 'redeem:c1')).duplicate, true);    // retry is a no-op
  assert.equal(await getCoinBalance(db, 'carol'), 18);

  db.raw.exec("INSERT INTO food_orders (id, student_id, payment_status, coins_used) VALUES ('fo1','carol','failed',12)");
  assert.equal((await refundCoinsForOrder(db, 'fo1')).refunded, 12);
  assert.equal((await refundCoinsForOrder(db, 'fo1')).refunded, 0);                                   // only once
  assert.equal(await getCoinBalance(db, 'carol'), 30);

  db.raw.exec("INSERT INTO food_orders (id, student_id, payment_status, coins_used) VALUES ('fo2','carol','paid',5)");
  assert.equal((await refundCoinsForOrder(db, 'fo2')).refunded, 0);                                   // paid orders keep their coins spent
});

test('referral pays coins as soon as the friend joins with the code (no order needed), exactly once', async () => {
  const { attributeReferral, getOrCreateReferralCode } = await import('../backend/worker/src/services/referralService.js');
  const db = makeDB();
  await upsertStudent(db, stu('boss'));
  for (const f of ['f1', 'f2']) await upsertStudent(db, stu(f));
  const code = await getOrCreateReferralCode(db, 'boss');
  const r1 = await attributeReferral(db, 'f1', code);
  assert.equal(r1.status, 'qualified');
  assert.equal(await getCoinBalance(db, 'boss'), 10);          // default reward, nothing ordered
  assert.equal(await getCoinBalance(db, 'f1'), 5);             // friend welcome bonus
  await assert.rejects(attributeReferral(db, 'f1', code), { code: 'DUPLICATE_ATTRIBUTION' });   // same friend again: no second payout
  await assert.rejects(attributeReferral(db, 'boss', code), { code: 'SELF_REFERRAL' });       // self-referral blocked
  assert.equal(await getCoinBalance(db, 'boss'), 10);
  await attributeReferral(db, 'f2', code);
  assert.equal(await getCoinBalance(db, 'boss'), 20);          // 2 friends = 2 rewards
});
