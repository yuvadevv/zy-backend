import test from 'node:test';
import assert from 'node:assert/strict';
import { 
  formatPublicDisplayName, 
  getOrCreateReferralCode, 
  attributeReferral, 
  processOrderReferralQualification, 
  revertOrderReferralQualification,
  getReferralLeaderboard,
  getStudentReferralDetails
} from '../backend/worker/src/services/referralService.js';

// In-memory mock database implementing D1's prepare().bind().first() / all() / run()
function createMockDB() {
  const codes = new Map(); // student_id -> code
  const referrals = new Map(); // id -> record
  const students = new Map(); // id -> student
  const balances = new Map(); // student_id -> coins
  const ledger = new Map(); // ref_key -> delta

  return {
    _data: { codes, referrals, students, balances, ledger },
    async batch(stmts) {
      // credit batch: [UPDATE students (guarded by ref_key), INSERT OR IGNORE coin_ledger]
      const [upd] = stmts;
      const [coins, sId, key] = upd._params;
      if (ledger.has(key)) return [{ meta: { changes: 0 } }, { meta: { changes: 0 } }];
      balances.set(sId, (balances.get(sId) || 0) + coins);
      ledger.set(key, coins);
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    },
    prepare(sql) {
      return {
        bind(...params) {
          return {
            _params: params,
            async first() {
              if (sql.includes('FROM student_referral_codes WHERE student_id = ?')) {
                const sId = params[0];
                const code = codes.get(sId);
                return code ? { referral_code: code } : null;
              }
              if (sql.includes('FROM student_referral_codes WHERE UPPER(referral_code) = ?')) {
                const code = params[0];
                for (const [sId, c] of codes.entries()) {
                  if (c.toUpperCase() === code.toUpperCase()) {
                    return { student_id: sId, referral_code: c };
                  }
                }
                return null;
              }
              if (sql.includes('FROM referrals WHERE referred_id = ? AND status = \'pending\'')) {
                const rId = params[0];
                for (const r of referrals.values()) {
                  if (r.referred_id === rId && r.status === 'pending') return r;
                }
                return null;
              }
              if (sql.includes('FROM referrals WHERE referred_id = ?')) {
                const rId = params[0];
                for (const r of referrals.values()) {
                  if (r.referred_id === rId) return r;
                }
                return null;
              }
              if (sql.includes('FROM referrals WHERE qualifying_order_id = ? AND status = \'qualified\'')) {
                const ordId = params[0];
                for (const r of referrals.values()) {
                  if (r.qualifying_order_id === ordId && r.status === 'qualified') return r;
                }
                return null;
              }
              if (sql.includes('COUNT(id) as total_attributed')) {
                const referrerId = params[0];
                let total = 0, pending = 0, qualified = 0;
                for (const r of referrals.values()) {
                  if (r.referrer_id === referrerId && r.status !== 'reversed') {
                    total++;
                    if (r.status === 'pending') pending++;
                    if (r.status === 'qualified') qualified++;
                  }
                }
                return {
                  total_attributed: total,
                  pending_qualification: pending,
                  qualified_referrals: qualified
                };
              }
              if (sql.includes('orders') && sql.includes('grand_total >= 1.0')) {
                return null; // No other order
              }
              return null;
            },
            async all() {
              if (sql.includes("WHERE r.status = 'qualified'")) {
                const map = new Map();
                for (const r of referrals.values()) {
                  if (r.status === 'qualified') {
                    const prev = map.get(r.referrer_id) || { score: 0, first: r.qualified_at };
                    map.set(r.referrer_id, { 
                      score: prev.score + 1, 
                      first: Math.min(prev.first || Infinity, r.qualified_at || Infinity) 
                    });
                  }
                }
                const results = [];
                for (const [sId, entry] of map.entries()) {
                  const s = students.get(sId) || { name: 'Student' };
                  results.push({
                    student_id: sId,
                    student_name: s.name,
                    score: entry.score,
                    first_achievement_at: entry.first
                  });
                }
                results.sort((a, b) => b.score - a.score || a.first_achievement_at - b.first_achievement_at);
                return { results };
              }
              if (sql.includes("WHERE r.status != 'reversed'")) {
                const map = new Map();
                for (const r of referrals.values()) {
                  if (r.status !== 'reversed') {
                    const prev = map.get(r.referrer_id) || { score: 0, first: r.created_at };
                    map.set(r.referrer_id, { 
                      score: prev.score + 1, 
                      first: Math.min(prev.first || Infinity, r.created_at || Infinity) 
                    });
                  }
                }
                const results = [];
                for (const [sId, entry] of map.entries()) {
                  const s = students.get(sId) || { name: 'Student' };
                  results.push({
                    student_id: sId,
                    student_name: s.name,
                    real_count: entry.score,
                    first_at: entry.first,
                    score: entry.score,
                    first_achievement_at: entry.first
                  });
                }
                results.sort((a, b) => b.score - a.score || a.first_achievement_at - b.first_achievement_at);
                return { results };
              }
              return { results: [] };
            },
            async run() {
              if (sql.includes('INSERT OR IGNORE INTO student_referral_codes')) {
                const [sId, code] = params;
                if (!codes.has(sId)) codes.set(sId, code);
                return { success: true };
              }
              if (sql.includes('INSERT INTO referrals')) {
                const [id, referrer_id, referred_id, referral_code, now] = params;
                referrals.set(id, {
                  id,
                  referrer_id,
                  referred_id,
                  referral_code,
                  status: 'pending',
                  created_at: now,
                  updated_at: now
                });
                return { success: true };
              }
              if (sql.includes('UPDATE referrals') && sql.includes("status = 'qualified'")) {
                const [orderId, orderRef, qualAt, upAt, referrerCoins, refereeCoins, refId] = params;
                const r = referrals.get(refId);
                if (r && r.status === 'pending') {
                  r.status = 'qualified';
                  r.qualifying_order_id = orderId;
                  r.qualified_at = qualAt;
                  r.updated_at = upAt;
                  r.referrer_coins = referrerCoins;
                  r.referee_coins = refereeCoins;
                  return { success: true, meta: { changes: 1 } };
                }
                return { success: true, meta: { changes: 0 } };
              }
              if (sql.includes('UPDATE referrals') && sql.includes("status = 'pending'")) {
                const [upAt, refId] = params;
                const r = referrals.get(refId);
                if (r) {
                  r.status = 'pending';
                  r.qualifying_order_id = null;
                  r.qualified_at = null;
                  r.updated_at = upAt;
                }
                return { success: true };
              }
              return { success: true };
            }
          };
        }
      };
    }
  };
}

test('Referral Code - formats public display name safely without PII', () => {
  assert.equal(formatPublicDisplayName('Rahul Sharma'), 'Rahul S.');
  assert.equal(formatPublicDisplayName('Ananya Devi Prasad'), 'Ananya P.');
  assert.equal(formatPublicDisplayName('Kiran'), 'Kiran');
  assert.equal(formatPublicDisplayName(''), 'Student');
});

test('Referral Code - generates unique code starting with BLZ', async () => {
  const db = createMockDB();
  const code = await getOrCreateReferralCode(db, 'student_1');
  assert.match(code, /^BLZ[A-Z0-9]{5}$/);

  // Calling again returns the exact same code
  const code2 = await getOrCreateReferralCode(db, 'student_1');
  assert.equal(code2, code);
});

test('Referral Attribution - successful attribution links referrer and referred', async () => {
  const db = createMockDB();
  const refCode = await getOrCreateReferralCode(db, 'student_referrer');
  
  const result = await attributeReferral(db, 'student_referred', refCode);
  assert.equal(result.referrer_id, 'student_referrer');
  assert.equal(result.referred_id, 'student_referred');
  assert.equal(result.status, 'pending');
});

test('Referral Attribution - rejects self-referral', async () => {
  const db = createMockDB();
  const refCode = await getOrCreateReferralCode(db, 'student_alice');
  
  await assert.rejects(
    async () => attributeReferral(db, 'student_alice', refCode),
    (err) => err.code === 'SELF_REFERRAL'
  );
});

test('Referral Attribution - rejects duplicate attribution for same referred student', async () => {
  const db = createMockDB();
  const codeA = await getOrCreateReferralCode(db, 'referrer_a');
  const codeB = await getOrCreateReferralCode(db, 'referrer_b');
  
  await attributeReferral(db, 'student_bob', codeA);
  
  await assert.rejects(
    async () => attributeReferral(db, 'student_bob', codeB),
    (err) => err.code === 'DUPLICATE_ATTRIBUTION'
  );
});

test('Referral Qualification - order under ₹1 does not qualify', async () => {
  const db = createMockDB();
  const code = await getOrCreateReferralCode(db, 'ref_1');
  await attributeReferral(db, 'stud_1', code);

  const res = await processOrderReferralQualification(db, 'stud_1', 'order_cheap', 0.5);
  assert.equal(res.qualified, false);
  assert.equal(res.reason, 'BELOW_MINIMUM_THRESHOLD');
});

test('Referral Qualification - order >= ₹1 qualifies pending referral exactly once', async () => {
  const db = createMockDB();
  const code = await getOrCreateReferralCode(db, 'ref_1');
  await attributeReferral(db, 'stud_1', code);

  const res = await processOrderReferralQualification(db, 'stud_1', 'order_valid_1', 15.0);
  assert.equal(res.qualified, true);

  // Subsequent orders by the same student do not duplicate qualification
  const res2 = await processOrderReferralQualification(db, 'stud_1', 'order_valid_2', 50.0);
  assert.equal(res2.qualified, false);
  assert.equal(res2.reason, 'NO_PENDING_REFERRAL');
});

test('Referral Reversal - cancelling qualifying order reverts status to pending', async () => {
  const db = createMockDB();
  const code = await getOrCreateReferralCode(db, 'ref_1');
  await attributeReferral(db, 'stud_1', code);
  await processOrderReferralQualification(db, 'stud_1', 'order_cancelled_1', 25.0);

  const rev = await revertOrderReferralQualification(db, 'order_cancelled_1');
  assert.equal(rev.reversed, true);
});

test('Leaderboard - deterministic ranking by scores and tie-breaking', async () => {
  const db = createMockDB();
  db._data.students.set('s1', { name: 'Aarav Patel' });
  db._data.students.set('s2', { name: 'Bhavna Sharma' });

  const c1 = await getOrCreateReferralCode(db, 's1');
  const c2 = await getOrCreateReferralCode(db, 's2');

  await attributeReferral(db, 'user_a', c1);
  await attributeReferral(db, 'user_b', c1);
  await attributeReferral(db, 'user_c', c2);

  const connectors = await getReferralLeaderboard(db, 'connectors');
  assert.equal(connectors.length, 2);
  assert.equal(connectors[0].student_id, 's1');
  assert.equal(connectors[0].count, 2);
  assert.equal(connectors[1].student_id, 's2');
  assert.equal(connectors[1].count, 1);
});

test('Referral Code - repeated calls return identical code (idempotency)', async () => {
  const db = createMockDB();
  const code1 = await getOrCreateReferralCode(db, 'student_repeat');
  const code2 = await getOrCreateReferralCode(db, 'student_repeat');
  const code3 = await getOrCreateReferralCode(db, 'student_repeat');

  assert.equal(code1, code2);
  assert.equal(code2, code3);
  assert.match(code1, /^BLZ[A-Z0-9]{5}$/);
});

test('Referral Attribution - handles case insensitivity and whitespace', async () => {
  const db = createMockDB();
  const code = await getOrCreateReferralCode(db, 'student_alpha');

  const paddedLower = `  ${code.toLowerCase()}  `;
  const res = await attributeReferral(db, 'student_beta', paddedLower);
  assert.equal(res.referrer_id, 'student_alpha');
  assert.equal(res.referred_id, 'student_beta');
});

test('Referral Attribution - rejects non-existent referral code', async () => {
  const db = createMockDB();
  await assert.rejects(
    async () => attributeReferral(db, 'student_orphan', 'BLZNONEXIST'),
    (err) => err.code === 'CODE_NOT_FOUND'
  );
});


test('Coins - qualifying first order pays referrer and friend once (idempotent)', async () => {
  const db = createMockDB();
  const code = await getOrCreateReferralCode(db, 'ref_coins');
  await attributeReferral(db, 'friend_1', code);

  const res = await processOrderReferralQualification(db, 'friend_1', 'chk_1', 120, { kind: 'food' });
  assert.equal(res.qualified, true);
  assert.equal(res.referrer_coins, 10);
  assert.equal(res.referee_coins, 5);
  assert.equal(db._data.balances.get('ref_coins'), 10);
  assert.equal(db._data.balances.get('friend_1'), 5);

  // A second order never pays again
  const again = await processOrderReferralQualification(db, 'friend_1', 'chk_2', 300, { kind: 'food' });
  assert.equal(again.qualified, false);
  assert.equal(db._data.balances.get('ref_coins'), 10);
});

test('Coins - computeCoinRedemption respects balance, percent cap and the Rs 1 minimum', async () => {
  const { computeCoinRedemption } = await import('../backend/worker/src/services/coinService.js');
  const rules = { coins_enabled: true, coin_value_rupees: 1, coin_max_percent: 50 };
  assert.deepEqual(computeCoinRedemption(rules, 100, 80), { coins: 40, discount: 40, maxCoins: 40 });   // capped at 50%
  assert.equal(computeCoinRedemption(rules, 10, 80).coins, 10);                                         // balance is the limit
  assert.equal(computeCoinRedemption(rules, 100, 1).coins, 0);                                          // Rs 1 order: nothing to spend
  assert.equal(computeCoinRedemption({ ...rules, coin_max_percent: 100 }, 500, 20).coins, 19);          // always leaves Rs 1
  assert.equal(computeCoinRedemption({ ...rules, coin_value_rupees: 0.5 }, 100, 80).discount, 40);     // 1 coin = 50 paise, 50% of 80 = Rs 40
  assert.equal(computeCoinRedemption({ ...rules, coins_enabled: false }, 100, 80).coins, 0);
  assert.equal(computeCoinRedemption(rules, 100, 80, 7).coins, 7);                                      // user asked for fewer
});
