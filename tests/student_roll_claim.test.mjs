import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { upsertStudent, isCollegeEmailOf } from '../backend/worker/src/services/studentService.js';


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


test('college email claims its roll number from an older personal-email login', async () => {
  const db = makeDB(); const d = db.raw; d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  safe(`ALTER TABLE students ADD COLUMN academic_profile_completed INTEGER DEFAULT 0`); safe(`ALTER TABLE students ADD COLUMN avatar_url TEXT`);
  const base = { college_id: 'COL-001', branch_id: 'b', study_year_id: 'y', semester_id: 's_1', section: 'B', block_id: 'blk', user_type: 'student', avatar_url: null };
  assert.ok(isCollegeEmailOf('25me1a05b8@rcee.ac.in', '25ME1A05B8'));
  assert.ok(!isCollegeEmailOf('25me1a05b8@gmail.com', '25ME1A05B8'));
  assert.ok(!isCollegeEmailOf('other@rcee.ac.in', '25ME1A05B8'));

  // old login: personal gmail, completed profile
  await upsertStudent(db, { ...base, id: 'old-user', name: 'Ravi', roll_number: '25ME1A05B8', phone: '9876543210', email: 'ravi@gmail.com' }, { authEmail: 'ravi@gmail.com' });
  // an unrelated student cannot steal it with a different email, nor with a gmail copy of the roll number
  await assert.rejects(upsertStudent(db, { ...base, id: 'thief', name: 'X', roll_number: '25ME1A05B8', phone: '9111111111', email: 'x@gmail.com' }, { authEmail: 'x@gmail.com' }), /roll number/i);
  await assert.rejects(upsertStudent(db, { ...base, id: 'thief2', name: 'X', roll_number: '25ME1A05B8', phone: '9111111112', email: '25me1a05b8@gmail.com' }, { authEmail: '25me1a05b8@gmail.com' }), /roll number/i);
  await assert.rejects(upsertStudent(db, { ...base, id: 'thief3', name: 'X', roll_number: '25ME1A05B8', phone: '9111111113', email: 'z@rcee.ac.in' }, { authEmail: 'z@rcee.ac.in' }), /roll number/i);
  // the real owner signs in with the college email and keeps the same mobile number
  const s = await upsertStudent(db, { ...base, id: 'new-user', name: 'Ravi', roll_number: '25ME1A05B8', phone: '9876543210', email: '25me1a05b8@rcee.ac.in' }, { authEmail: '25me1a05b8@rcee.ac.in' });
  assert.equal(s.roll_number, '25ME1A05B8');
  const old = d.prepare("SELECT roll_number, phone FROM students WHERE id = 'old-user'").get();
  assert.match(old.roll_number, /^MOVED-/); assert.notEqual(old.phone, '9876543210');
  assert.equal(d.prepare("SELECT COUNT(*) c FROM students WHERE UPPER(roll_number)='25ME1A05B8'").get().c, 1);
});
