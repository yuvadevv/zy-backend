import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sendFcmNotification } from '../backend/worker/src/services/fcmService.js';
import { handlePushStatus } from '../backend/worker/src/routes/pushNotifications.js';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const env = { ENVIRONMENT: 'development', FIREBASE_CLIENT_EMAIL: 'svc@test.iam', FIREBASE_PRIVATE_KEY: privateKey, FIREBASE_PROJECT_ID: 'proj' };
const realFetch = globalThis.fetch;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function mockFcm(replies) {
  const calls = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('oauth2.googleapis.com')) return json(200, { access_token: 'tok', expires_in: 3600 });
    calls.push(1);
    return replies[Math.min(calls.length - 1, replies.length - 1)]();
  };
  return calls;
}

test('a busy answer from Google is retried and then delivered', async () => {
  const calls = mockFcm([() => json(503, { error: { status: 'UNAVAILABLE', message: 'busy' } }), () => json(200, { name: 'projects/proj/messages/1' })]);
  const r = await sendFcmNotification(env, { token: 'real_token_' + 'x'.repeat(30), title: 't', body: 'b' });
  globalThis.fetch = realFetch;
  assert.equal(r.success, true);
  assert.equal(calls.length, 2);
});

test('a dead address is not retried and is marked to be switched off', async () => {
  const calls = mockFcm([() => json(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }], message: 'gone' } })]);
  const r = await sendFcmNotification(env, { token: 'real_token_' + 'y'.repeat(30), title: 't', body: 'b' });
  globalThis.fetch = realFetch;
  assert.equal(r.success, false);
  assert.equal(r.error, 'UNREGISTERED');
  assert.equal(r.shouldDeactivate, true);
  assert.equal(calls.length, 1);
});

test('it gives up after 3 tries when Google stays busy', async () => {
  const calls = mockFcm([() => json(503, { error: { status: 'UNAVAILABLE', message: 'busy' } })]);
  const r = await sendFcmNotification(env, { token: 'real_token_' + 'z'.repeat(30), title: 't', body: 'b' });
  globalThis.fetch = realFetch;
  assert.equal(r.success, false);
  assert.equal(calls.length, 3);
});

test('push status tells the app whether this device is still switched on', async () => {
  const sql = new DatabaseSync(':memory:');
  const wrap = (st, p = []) => ({ bind: (...x) => wrap(st, x), async first() { return st.get(...p) ?? null; }, async all() { return { results: st.all(...p) }; }, async run() { st.run(...p); return { meta: {} }; } });
  const db = { prepare: (q) => wrap(sql.prepare(q)) };
  const e = { DB: db };
  const ask = (token, uid = 'stu1') => handlePushStatus(new Request('http://x/api/notifications/push/status?token=' + encodeURIComponent(token)), e, { userId: uid }).then((r) => r.json());
  await ask('warmup_token_123456'); // creates the tables
  const T = 'device_token_abcdefghij';
  sql.prepare("INSERT INTO push_subscriptions (id, student_id, fcm_token, is_active, created_at, updated_at) VALUES ('s1','stu1',?,1,1,1)").run(T);
  assert.equal((await ask(T)).data.active, true);
  sql.prepare("UPDATE push_subscriptions SET is_active = 0 WHERE id = 's1'").run();
  const off = await ask(T);
  assert.equal(off.data.active, false);
  assert.equal(off.data.known, true);
  assert.equal((await ask('never_seen_token_12345')).data.known, false);
  assert.equal((await ask(T, 'someone_else')).data.known, false); // another student's address is not visible
});
