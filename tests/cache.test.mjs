import test from 'node:test';
import assert from 'node:assert/strict';
import { getOrSetCache, invalidateCachePrefix, clearAllCache } from '../backend/worker/src/utils/cache.js';

test('cache: miss then hit, then expiry', async () => {
  clearAllCache();
  let calls = 0;
  const r1 = await getOrSetCache('test:k1', 40, async () => ({ n: ++calls }));
  assert.equal(r1.cacheStatus, 'MISS');
  assert.equal(r1.value.n, 1);

  const r2 = await getOrSetCache('test:k1', 40, async () => ({ n: ++calls }));
  assert.equal(r2.cacheStatus, 'HIT');
  assert.equal(r2.value.n, 1);
  assert.equal(calls, 1);

  await new Promise((r) => setTimeout(r, 55));
  const r3 = await getOrSetCache('test:k1', 40, async () => ({ n: ++calls }));
  assert.equal(r3.cacheStatus, 'MISS');
  assert.equal(r3.value.n, 2);
});

test('cache: prefix invalidation clears matching keys only', async () => {
  clearAllCache();
  await getOrSetCache('manuals:cse:y1', 5000, async () => 'a');
  await getOrSetCache('food:v1:menu', 5000, async () => 'b');

  invalidateCachePrefix('manuals:');
  let manualCalls = 0;
  const m = await getOrSetCache('manuals:cse:y1', 5000, async () => { manualCalls++; return 'a2'; });
  assert.equal(m.cacheStatus, 'MISS');
  assert.equal(manualCalls, 1);

  let foodCalls = 0;
  const f = await getOrSetCache('food:v1:menu', 5000, async () => { foodCalls++; return 'b2'; });
  assert.equal(f.cacheStatus, 'HIT');
  assert.equal(foodCalls, 0);
});

test('cache: concurrent requests coalesce into 1 DB fetch', async () => {
  clearAllCache();
  let calls = 0;
  const results = await Promise.all(
    Array.from({ length: 100 }, () =>
      getOrSetCache('platform:status', 5000, async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 10));
        return { healthy: true };
      })
    )
  );
  assert.equal(calls, 1);
  assert.equal(results.length, 100);
  assert.ok(results.every((r) => r.value.healthy === true));
});

test('cache: stale-data invalidation on food menu update', async () => {
  clearAllCache();
  let price = 40;
  const r1 = await getOrSetCache('food:products:?vendorId=v1', 15000, async () => ({ price }));
  assert.equal(r1.value.price, 40);

  price = 55; // simulated vendor price update
  invalidateCachePrefix('food:products:');
  const r2 = await getOrSetCache('food:products:?vendorId=v1', 15000, async () => ({ price }));
  assert.equal(r2.cacheStatus, 'MISS');
  assert.equal(r2.value.price, 55);
});
