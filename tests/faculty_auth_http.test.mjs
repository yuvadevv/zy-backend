import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../backend/worker/src/index.js';

function makeDB() {
  const sql = new DatabaseSync(':memory:');
  const raw = fs.readFileSync(new URL('./fixtures/schema_live.sql', import.meta.url), 'utf8');  // real table shapes dumped (schema only) from the live D1
  for (const stmt of raw.split(/;\n(?=CREATE )/)) { try { sql.exec(stmt.trim().replace(/;$/, '')); } catch (e) { console.log('schema skip:', e.message.slice(0, 80)); } }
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
  return { status: res.status, json, data: json?.data ?? json };
};


test('faculty registration and sign-in over HTTP', async () => {
  const d = env.DB.raw; const now = Date.now();
  d.exec('PRAGMA foreign_keys = OFF');
  const safe = (q) => { try { d.exec(q); } catch { /* ignore */ } };
  safe(`INSERT INTO colleges (id,name,code) VALUES ('COL-001','RCE','RCE')`);
  const F = 'test_student_fac1', F2 = 'test_student_fac2';
  const faculty = { user_type: 'faculty', name: 'Dr Ravi Kumar', phone: '9876543210', roll_number: 'EMP12345', college_id: 'COL-001', branch_id: 'b_cse', block_id: 'blk1' };

  // 1. brand-new faculty person signs in: profile not complete yet, so the app shows the registration form
  let r = await call('GET', '/api/students/me', { token: F });
  assert.equal(r.status, 200); assert.equal(r.data.student.academic_profile_completed, false);

  // 2. bad inputs are refused with a clear message
  r = await call('PUT', '/api/students/me', { token: F, body: { ...faculty, phone: '12345' } }); assert.equal(r.status, 400, 'bad phone accepted');
  r = await call('PUT', '/api/students/me', { token: F, body: { ...faculty, name: 'A' } }); assert.equal(r.status, 400, 'short name accepted');
  r = await call('PUT', '/api/students/me', { token: F, body: { ...faculty, roll_number: 'ab' } }); assert.equal(r.status, 400, 'short id accepted');
  r = await call('PUT', '/api/students/me', { token: F, body: { ...faculty, branch_id: '' } }); assert.equal(r.status, 400, 'missing branch accepted');

  // 3. valid faculty registration: NO year / section needed
  r = await call('PUT', '/api/students/me', { token: F, body: faculty });
  assert.equal(r.status, 200, 'faculty registration failed: ' + JSON.stringify(r.json));
  assert.equal(r.data.student.user_type, 'faculty'); assert.equal(r.data.student.academic_profile_completed, true);

  // 4. sign in again later: still faculty and complete
  r = await call('GET', '/api/students/me', { token: F });
  assert.equal(r.status, 200); assert.equal(r.data.student.user_type, 'faculty'); assert.equal(r.data.student.academic_profile_completed, true);
  assert.equal(r.data.student.name, 'Dr Ravi Kumar');

  // 5. a partial update (change phone only) keeps them faculty
  r = await call('PUT', '/api/students/me', { token: F, body: { phone: '9876543211' } });
  assert.equal(r.status, 200); assert.equal(r.data.student.user_type, 'faculty'); assert.equal(r.data.student.academic_profile_completed, true);

  // 6. someone else cannot reuse the same employee ID or phone
  r = await call('PUT', '/api/students/me', { token: F2, body: { ...faculty, phone: '9123456780' } }); assert.equal(r.status, 409, 'duplicate employee ID accepted: ' + JSON.stringify(r.json));
  r = await call('PUT', '/api/students/me', { token: F2, body: { ...faculty, roll_number: 'EMP99999', phone: '9876543211' } }); assert.equal(r.status, 409, 'duplicate phone accepted');

  // 7. a second faculty member with their own details registers fine
  r = await call('PUT', '/api/students/me', { token: F2, body: { ...faculty, roll_number: 'EMP99999', phone: '9123456780', name: 'Prof Latha' } });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.data.student.user_type, 'faculty');

  // 8. no login = no access
  r = await call('GET', '/api/students/me'); assert.equal(r.status, 401);
});
