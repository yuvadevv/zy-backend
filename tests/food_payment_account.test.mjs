import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, foodPaymentEnv, ensurePaymentAccountsTable } from '../backend/worker/src/services/paymentProvider.js';
import { handlePutFoodPaymentAccount, handleGetFoodPaymentAccount } from '../backend/worker/src/routes/admin/foodPaymentAccount.js';
import { DatabaseSync } from 'node:sqlite';

const raw = new DatabaseSync(':memory:');
const wrap = (sql) => { const mk = (b) => ({ first: async () => raw.prepare(sql).get(...b) ?? null, all: async () => ({ results: raw.prepare(sql).all(...b) }), run: async () => { raw.prepare(sql).run(...b); return {}; }, bind: (...x) => mk(x) }); return mk([]); };
const DB = { prepare: wrap };
const env = { DB, SUPABASE_SERVICE_ROLE_KEY: 'x'.repeat(40), RAZORPAY_KEY_ID: 'rzp_test_MAINMAINMAIN', RAZORPAY_KEY_SECRET: 'mainsecretmainsecret' };
const req = (b) => new Request('http://t/x', { method: 'PUT', body: JSON.stringify(b) });

test('food keys are encrypted, masked, used for food only, and removable', async () => {
  assert.equal(await decryptSecret(env, await encryptSecret(env, 'hello')), 'hello');
  await ensurePaymentAccountsTable(DB);
  assert.equal(await foodPaymentEnv(env), env, 'falls back to main keys when none saved');
  let r = await handlePutFoodPaymentAccount(req({ keyId: 'bad' }), env, {}); assert.equal(r.status, 400);
  r = await handlePutFoodPaymentAccount(req({ keyId: 'rzp_live_FOODFOODFOOD', keySecret: 'foodsecretfoodsecret', webhookSecret: 'whsec_food_123456' }), env, { admin: { id: 'a' } });
  assert.equal(r.status, 200); const v = (await r.json()).data;
  assert.equal(v.usingSeparateAccount, true); assert.equal(v.mode, 'live'); assert.ok(!JSON.stringify(v).includes('foodsecret'));
  const stored = raw.prepare("SELECT * FROM payment_accounts WHERE account='food'").get();
  assert.ok(!stored.key_secret_enc.includes('foodsecret'), 'secret not stored in plain text');
  const fe = await foodPaymentEnv(env);
  assert.equal(fe.RAZORPAY_KEY_ID, 'rzp_live_FOODFOODFOOD'); assert.equal(fe.RAZORPAY_KEY_SECRET, 'foodsecretfoodsecret'); assert.equal(fe.RAZORPAY_WEBHOOK_SECRET, 'whsec_food_123456');
  assert.equal(env.RAZORPAY_KEY_ID, 'rzp_test_MAINMAINMAIN', 'main keys untouched');
  // update key id only keeps the secret
  r = await handlePutFoodPaymentAccount(req({ keyId: 'rzp_live_NEWNEWNEWNEW' }), env, {}); assert.equal(r.status, 200);
  assert.equal((await foodPaymentEnv(env)).RAZORPAY_KEY_SECRET, 'foodsecretfoodsecret');
  // paused → main
  await handlePutFoodPaymentAccount(req({ enabled: false }), env, {});
  assert.equal(await foodPaymentEnv(env), env);
});

import { sanitizeKreyaConfig } from '../backend/worker/src/services/kreya27Service.js';
test('KREYA home layout: unknown sections dropped, missing ones appended, limits enforced', () => {
  const c = sanitizeKreyaConfig({ home: { sections: [{ id: 'veg', enabled: false, title: 'Green' }, { id: 'hack' }, { id: 'veg' }], underPrice: 5, featuredIds: ['a', 'a', 'b'], perSection: 5 } });
  assert.equal(c.home.sections[0].id, 'veg'); assert.equal(c.home.sections[0].enabled, false); assert.equal(c.home.sections[0].title, 'Green');
  assert.ok(!c.home.sections.some((s) => s.id === 'hack')); assert.equal(c.home.sections.filter((s) => s.id === 'veg').length, 1);
  assert.ok(c.home.sections.some((s) => s.id === 'stalls' && s.enabled));
  assert.equal(c.home.underPrice, 20); assert.deepEqual(c.home.featuredIds, ['a', 'b']); assert.equal(c.home.perSection, 4);
  assert.equal(sanitizeKreyaConfig({}).home.underPrice, 99);
});
