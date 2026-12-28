import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCoinRedemption } from '../backend/worker/src/services/coinService.js';

test('20 coins = ₹1: redemption maths is exact', () => {
  const s = { coins_enabled: true, coin_value_rupees: 0.05, coin_max_percent: 50 };
  assert.deepEqual(computeCoinRedemption(s, 1000, 100), { coins: 1000, discount: 50, maxCoins: 1000 });
  assert.equal(computeCoinRedemption(s, 1000, 100, 20).discount, 1);
  assert.equal(computeCoinRedemption(s, 7, 100).coins, 7);
  assert.equal(computeCoinRedemption(s, 7, 100).discount, 0.35);
  // ₹0.35 cap must allow exactly 7 coins, not 6
  assert.equal(computeCoinRedemption({ ...s, coin_max_percent: 100 }, 500, 1.35).maxCoins, 7);
});
