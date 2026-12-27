// Security guard rails: developer shortcuts must be dead in production, floods are stopped, docs are hidden, CORS is strict.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/worker/src/index.js';
import { resolveAllowedOrigin } from '../backend/worker/src/config/cors.js';
import { hit } from '../backend/worker/src/utils/rateLimit.js';

const prod = { ENVIRONMENT: 'production', SUPABASE_URL: 'https://sb.invalid', DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }), first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }), batch: async () => [] } };
const call = (path, { env = prod, headers = {}, method = 'GET' } = {}) => worker.fetch(new Request('http://api.test' + path, { method, headers }), env, { waitUntil() {} });

test('production ignores every developer token', async () => {
  for (const [path, token] of [['/api/admin/me', 'dev_admin'], ['/api/students/me', 'dev_test'], ['/api/food/orders', 'test_student_1'], ['/api/admin/food/orders', 'dev_admin'], ['/api/food/vendor/me', 'dev_vendor_stall']]) {
    const r = await call(path, { headers: { Authorization: `Bearer ${token}` } });
    assert.ok([401, 403, 500].includes(r.status) && r.status !== 200, `${path} with ${token} gave ${r.status}`);
  }
});

test('admin and vendor routes refuse anonymous callers', async () => {
  for (const p of ['/api/admin/me', '/api/admin/food/orders', '/api/admin/kreya27/overview', '/api/admin/settings', '/api/food/vendor/orders', '/api/students/me', '/api/orders']) {
    const r = await call(p);
    assert.ok(r.status === 401 || r.status === 403, `${p} -> ${r.status}`);
  }
});

test('API docs are hidden outside development', async () => {
  assert.equal((await call('/docs')).status, 404);
  assert.equal((await call('/api/docs/openapi.json')).status, 404);
  assert.notEqual((await call('/docs', { env: { ...prod, ENVIRONMENT: 'development' } })).status, 404);
});

test('security headers are on every response', async () => {
  const r = await call('/api/platform/status');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.ok(r.headers.get('strict-transport-security'));
});

test('CORS: only blintzy.com in production, localhost only in development', () => {
  const p = { VERCEL: '1' };
  assert.equal(resolveAllowedOrigin('https://www.blintzy.com', p), 'https://www.blintzy.com');
  assert.equal(resolveAllowedOrigin('https://evil.com', p), null);
  assert.equal(resolveAllowedOrigin('https://blintzy.com.evil.com', p), null);
  assert.equal(resolveAllowedOrigin('http://localhost:3000', p), null);
  assert.equal(resolveAllowedOrigin('http://localhost:3000', {}), 'http://localhost:3000');
});

test('flood guard answers 429 with Retry-After, per key', async () => {
  const ip = { 'x-forwarded-for': '203.0.113.77' };
  let last;
  for (let i = 0; i < 70; i++) last = await call('/api/auth/login', { headers: ip });
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) >= 1);
  const other = await call('/api/auth/login', { headers: { 'x-forwarded-for': '203.0.113.78' } });
  assert.notEqual(other.status, 429, 'another visitor is not blocked');
  assert.equal(hit('t', 2, 1000, 1).ok && hit('t', 2, 1000, 1).ok && hit('t', 2, 1000, 1).ok, false);
});
