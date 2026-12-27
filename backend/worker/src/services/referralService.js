// backend/worker/src/services/referralService.js
import { creditCoins, debitCoins, getCoinSettings, getCoinBalance, ensureCoinSchema } from './coinService.js';

/**
 * Format a student's full name safely for public leaderboards
 * e.g. "Rahul Sharma" -> "Rahul S." (preserves privacy, no roll numbers or phones)
 */
export function formatPublicDisplayName(fullName) {
  if (!fullName) return 'Student';
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  const firstName = parts[0];
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return `${firstName} ${lastInitial}.`;
}

/**
 * Generates or retrieves an existing unique referral code for a student.
 * Format: BLZ + 5 clean alphanumeric characters (e.g. BLZ8X4P2)
 */
export async function getOrCreateReferralCode(db, studentId) {
  // 1. Check existing
  const existing = await db.prepare(
    'SELECT referral_code FROM student_referral_codes WHERE student_id = ?'
  ).bind(studentId).first();

  if (existing?.referral_code) {
    return existing.referral_code;
  }

  // 2. Generate unique code
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let attempts = 0;
  let code = '';

  while (attempts < 10) {
    attempts++;
    let randomPart = '';
    for (let i = 0; i < 5; i++) {
      randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    code = `BLZ${randomPart}`;

    // Verify uniqueness
    const clash = await db.prepare(
      'SELECT referral_code FROM student_referral_codes WHERE referral_code = ?'
    ).bind(code).first();

    if (!clash) break;
  }

  const now = Date.now();
  await db.prepare(
    'INSERT OR IGNORE INTO student_referral_codes (student_id, referral_code, created_at) VALUES (?, ?, ?)'
  ).bind(studentId, code, now).run();

  // Re-query to guarantee returning the authoritative database code in case of concurrent insert
  const persisted = await db.prepare(
    'SELECT referral_code FROM student_referral_codes WHERE student_id = ?'
  ).bind(studentId).first();

  return persisted?.referral_code || code;
}

/**
 * Retrieves the authenticated student's referral statistics and code.
 */
export async function getStudentReferralDetails(db, studentId, baseUrl = 'https://blintzy.com') {
  await ensureCoinSchema(db);
  const code = await getOrCreateReferralCode(db, studentId);
  const settings = await getCoinSettings(db);
  const coinBalance = await getCoinBalance(db, studentId);
  const earned = await db.prepare(`SELECT COALESCE(SUM(delta), 0) AS n FROM coin_ledger WHERE student_id = ? AND reason = 'referral_reward' AND delta > 0`).bind(studentId).first().catch(() => null);

  // Statistics
  const counts = await db.prepare(`
    SELECT 
      COUNT(id) as total_attributed,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_qualification,
      SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END) as qualified_referrals
    FROM referrals 
    WHERE referrer_id = ? AND status != 'reversed'
  `).bind(studentId).first();

  const totalAttributed = counts?.total_attributed || 0;
  const pendingQualification = counts?.pending_qualification || 0;
  const qualifiedCount = counts?.qualified_referrals || 0;

  // Calculate current rankings
  let connectorRank = null;
  if (totalAttributed > 0) {
    const higherConnectors = await db.prepare(`
      SELECT COUNT(*) as rank_above FROM (
        SELECT referrer_id, COUNT(id) as cnt 
        FROM referrals 
        WHERE status != 'reversed' 
        GROUP BY referrer_id 
        HAVING cnt > ?
      )
    `).bind(totalAttributed).first();
    connectorRank = (higherConnectors?.rank_above || 0) + 1;
  }

  let qualifiedRank = null;
  if (qualifiedCount > 0) {
    const higherQualified = await db.prepare(`
      SELECT COUNT(*) as rank_above FROM (
        SELECT referrer_id, COUNT(id) as cnt 
        FROM referrals 
        WHERE status = 'qualified' 
        GROUP BY referrer_id 
        HAVING cnt > ?
      )
    `).bind(qualifiedCount).first();
    qualifiedRank = (higherQualified?.rank_above || 0) + 1;
  }

  // Canonical shareable link
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const referralLink = `${cleanBase}/signup?ref=${code}`;

  return {
    referral_code: code,
    referral_link: referralLink,
    stats: {
      total_attributed: totalAttributed,
      pending_qualification: pendingQualification,
      qualified_referrals: qualifiedCount,
      connector_rank: connectorRank,
      qualified_rank: qualifiedRank,
      coins_earned_from_referrals: Number(earned?.n) || 0
    },
    coins: {
      balance: coinBalance,
      enabled: settings.coins_enabled,
      coin_value_rupees: settings.coin_value_rupees,
      reward_per_referral: settings.referral_reward_coins,
      pay_on: settings.referral_pay_on,
      bonus_for_friend: settings.referral_bonus_coins,
      max_percent_per_order: settings.coin_max_percent,
      min_order_amount: settings.referral_min_order_amount
    }
  };
}

/**
 * Attributes a referred student to a referrer via referral code.
 * Enforces:
 * - Valid referral code
 * - No self-referral
 * - No duplicate attribution (1 student can only be referred once)
 */
export async function attributeReferral(db, referredStudentId, rawCode) {
  if (!rawCode || typeof rawCode !== 'string') {
    throw { status: 400, code: 'INVALID_CODE', message: 'A valid referral code is required.' };
  }

  const cleanCode = rawCode.trim().toUpperCase();

  // Find referrer
  const refRecord = await db.prepare(
    'SELECT student_id, referral_code FROM student_referral_codes WHERE UPPER(referral_code) = ?'
  ).bind(cleanCode).first();

  if (!refRecord) {
    throw { status: 404, code: 'CODE_NOT_FOUND', message: 'Invalid referral code.' };
  }

  const referrerId = refRecord.student_id;

  // Prevent self-referral
  if (referrerId === referredStudentId) {
    throw { status: 400, code: 'SELF_REFERRAL', message: 'You cannot use your own referral code.' };
  }

  // Check if referred student is already attributed
  const existing = await db.prepare(
    'SELECT id, referrer_id FROM referrals WHERE referred_id = ?'
  ).bind(referredStudentId).first();

  if (existing) {
    throw { status: 409, code: 'DUPLICATE_ATTRIBUTION', message: 'Student is already attributed to a referral.' };
  }

  // A referral is only for brand-new users: anyone who already paid for an order cannot be "referred" afterwards.
  const alreadyOrdered = await db.prepare(`
    SELECT (SELECT COUNT(*) FROM food_orders WHERE student_id = ?1 AND payment_status = 'paid')
         + (SELECT COUNT(*) FROM orders WHERE student_id = ?1 AND payment_status = 'paid') AS n
  `).bind(referredStudentId).first().catch(() => null);
  if (alreadyOrdered && Number(alreadyOrdered.n) > 0) {
    throw { status: 409, code: 'ALREADY_ORDERED', message: 'Referral codes can only be used before your first order.' };
  }

  const referralId = crypto.randomUUID();
  const now = Date.now();

  await db.prepare(`
    INSERT INTO referrals (id, referrer_id, referred_id, referral_code, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'pending', ?, ?)
  `).bind(referralId, referrerId, referredStudentId, refRecord.referral_code, now, now).run();

  // Admin setting: pay as soon as the friend joins with the code (no order needed)
  let rewards = {};
  let status = 'pending';
  try {
    await ensureCoinSchema(db);
    const settings = await getCoinSettings(db);
    if (settings.referral_pay_on === 'signup') {
      const referrerCoins = settings.coins_enabled ? settings.referral_reward_coins : 0;
      const refereeCoins = settings.coins_enabled ? settings.referral_bonus_coins : 0;
      const upd = await db.prepare(`
        UPDATE referrals SET status = 'qualified', qualifying_ref = 'signup', qualified_at = ?, updated_at = ?, referrer_coins = ?, referee_coins = ?
        WHERE id = ? AND status = 'pending'
      `).bind(now, now, referrerCoins, refereeCoins, referralId).run();
      if (upd.meta && upd.meta.changes === 1) {
        status = 'qualified';
        const a = await creditCoins(db, referrerId, referrerCoins, 'referral_reward', `referral_reward:${referralId}`, 'A friend joined with your referral code');
        const b = await creditCoins(db, referredStudentId, refereeCoins, 'referral_bonus', `referral_bonus:${referralId}`, 'Welcome bonus for joining with a referral');
        rewards = { referrer_coins: a.credited ? referrerCoins : 0, referee_coins: b.credited ? refereeCoins : 0 };
      }
    }
  } catch (e) {
    console.error('Referral signup payout failed (referral stays recorded, fix via admin adjust):', e);
  }

  return {
    id: referralId,
    referrer_id: referrerId,
    referred_id: referredStudentId,
    status,
    created_at: now,
    ...rewards
  };
}

/**
 * Idempotently qualifies a referral when the referred student completes their first eligible PAID order
 * (print or food) and pays out BLINTZY Coins to both people.
 *  kind 'print' -> orderRef is orders.internal_id ; kind 'food' -> orderRef is a food checkout / order id
 * Requirement: paid order value >= referral_min_order_amount (admin setting, default Rs 1).
 */
export async function processOrderReferralQualification(db, studentId, orderRef, finalOrderAmount, { kind = 'print' } = {}) {
  if (!studentId || !orderRef) return { qualified: false, reason: 'MISSING_PARAMS' };
  await ensureCoinSchema(db);
  const settings = await getCoinSettings(db);

  const amount = Number(finalOrderAmount) || 0;
  if (amount < Math.max(settings.referral_min_order_amount, 0.01)) {
    return { qualified: false, reason: 'BELOW_MINIMUM_THRESHOLD' };
  }

  const pendingRef = await db.prepare(
    "SELECT id, referrer_id FROM referrals WHERE referred_id = ? AND status = 'pending'"
  ).bind(studentId).first();

  if (!pendingRef) {
    return { qualified: false, reason: 'NO_PENDING_REFERRAL' };
  }

  const now = Date.now();
  const rewardOn = settings.coins_enabled;
  const referrerCoins = rewardOn ? settings.referral_reward_coins : 0;
  const refereeCoins = rewardOn ? settings.referral_bonus_coins : 0;

  // Claim the qualification exactly once (print orders keep their FK column, food orders use qualifying_ref)
  const upd = await db.prepare(`
    UPDATE referrals
    SET status = 'qualified', qualifying_order_id = ?, qualifying_ref = ?, qualified_at = ?, updated_at = ?,
        referrer_coins = ?, referee_coins = ?
    WHERE id = ? AND status = 'pending'
  `).bind(kind === 'print' ? orderRef : null, orderRef, now, now, referrerCoins, refereeCoins, pendingRef.id).run();
  if (!upd.meta || upd.meta.changes !== 1) return { qualified: false, reason: 'ALREADY_QUALIFIED' };

  const rewards = {};
  try {
    const a = await creditCoins(db, pendingRef.referrer_id, referrerCoins, 'referral_reward', `referral_reward:${pendingRef.id}`, 'A friend you referred placed their first order');
    const b = await creditCoins(db, studentId, refereeCoins, 'referral_bonus', `referral_bonus:${pendingRef.id}`, 'Welcome bonus for joining with a referral');
    rewards.referrer_coins = a.credited ? referrerCoins : 0;
    rewards.referee_coins = b.credited ? refereeCoins : 0;
  } catch (e) {
    console.error('Referral coin payout failed (referral stays qualified, retry via admin adjust):', e);
  }

  return {
    qualified: true,
    referral_id: pendingRef.id,
    referrer_id: pendingRef.referrer_id,
    ...rewards
  };
}

/**
 * Handles reversals if an order is cancelled or refunded.
 */
export async function revertOrderReferralQualification(db, internalOrderId) {
  if (!internalOrderId) return { reversed: false };

  const qualifiedRef = await db.prepare(
    "SELECT id, referred_id FROM referrals WHERE qualifying_order_id = ? AND status = 'qualified'"
  ).bind(internalOrderId).first();

  if (!qualifiedRef) {
    return { reversed: false, reason: 'NOT_A_QUALIFYING_ORDER' };
  }

  // Check if referred student has any other paid, non-cancelled order >= ₹1
  const otherOrder = await db.prepare(`
    SELECT internal_id, created_at 
    FROM orders 
    WHERE student_id = ? 
      AND internal_id != ? 
      AND status NOT IN ('cancelled', 'refunded', 'failed') 
      AND payment_status = 'paid' 
      AND grand_total >= 1.0
    ORDER BY created_at ASC 
    LIMIT 1
  `).bind(qualifiedRef.referred_id, internalOrderId).first();

  const now = Date.now();

  if (otherOrder) {
    // Re-attribute to the other qualifying order
    await db.prepare(`
      UPDATE referrals 
      SET qualifying_order_id = ?, updated_at = ? 
      WHERE id = ?
    `).bind(otherOrder.internal_id, now, qualifiedRef.id).run();

    return { reversed: false, reattributed_to: otherOrder.internal_id };
  } else {
    // Revert status to pending so qualified count updates accurately
    await db.prepare(`
      UPDATE referrals 
      SET status = 'pending', qualifying_order_id = NULL, qualifying_ref = NULL, qualified_at = NULL, updated_at = ?,
          referrer_coins = 0, referee_coins = 0
      WHERE id = ?
    `).bind(now, qualifiedRef.id).run();

    // Take back the coins that were paid out for this (now cancelled) order
    try {
      const full = await db.prepare('SELECT referrer_id, referred_id FROM referrals WHERE id = ?').bind(qualifiedRef.id).first();
      const rr = await db.prepare("SELECT delta FROM coin_ledger WHERE ref_key = ?").bind(`referral_reward:${qualifiedRef.id}`).first();
      const rb = await db.prepare("SELECT delta FROM coin_ledger WHERE ref_key = ?").bind(`referral_bonus:${qualifiedRef.id}`).first();
      const stamp = Date.now();
      if (full && rr?.delta > 0) await debitCoins(db, full.referrer_id, rr.delta, 'referral_reversal', `referral_reversal_r:${qualifiedRef.id}:${stamp}`, { allowPartial: true, note: 'Referral order was cancelled' });
      if (full && rb?.delta > 0) await debitCoins(db, full.referred_id, rb.delta, 'referral_reversal', `referral_reversal_b:${qualifiedRef.id}:${stamp}`, { allowPartial: true, note: 'Referral order was cancelled' });
      // allow the same referral to pay out again if the friend later orders
      await db.prepare("UPDATE coin_ledger SET ref_key = ref_key || ':void' WHERE ref_key IN (?, ?)").bind(`referral_reward:${qualifiedRef.id}`, `referral_bonus:${qualifiedRef.id}`).run();
    } catch (e) { console.warn('Referral coin clawback failed (non-fatal):', e?.message); }

    return { reversed: true, referral_id: qualifiedRef.id };
  }
}


// ---------------------------------------------------------------------------
// Leaderboard ("connectors") with admin adjustments.
// An admin can edit a person's shown count or position. The edit is stored as an offset (delta) on top of the real
// referral count, so real data is never touched and the board re-ranks by itself. A person with an adjustment wins ties.
// ---------------------------------------------------------------------------
let boardTableReady = false;
export async function ensureBoardTable(db) {
  if (boardTableReady) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS referral_board_adjustments (
    student_id TEXT PRIMARY KEY, delta INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, updated_by TEXT, pin_at REAL
  )`).bind().run();
  // older copies of the table were made without pin_at
  try { await db.prepare('ALTER TABLE referral_board_adjustments ADD COLUMN pin_at REAL').bind().run(); } catch { /* already there */ }
  boardTableReady = true;
}

/** Every person on the connectors board, ranked. Each row: real, delta, score, rank. */
export async function loadConnectorsBoard(db) {
  await ensureBoardTable(db);
  const real = await db.prepare(`
    SELECT s.id AS student_id, s.name AS student_name, s.roll_number, s.user_type, c.name AS college_name, b.name AS branch_name,
           COUNT(r.id) AS real_count, MIN(r.created_at) AS first_at
    FROM referrals r
    JOIN students s ON r.referrer_id = s.id
    LEFT JOIN colleges c ON s.college_id = c.id
    LEFT JOIN branches b ON s.branch_id = b.id
    WHERE r.status != 'reversed'
    GROUP BY s.id, s.name, s.roll_number, s.user_type, c.name, b.name
  `).bind().all();
  const adj = await db.prepare('SELECT student_id, delta, pin_at FROM referral_board_adjustments WHERE delta != 0').bind().all();
  const delta = new Map((adj.results || []).map((a) => [a.student_id, Number(a.delta) || 0]));
  const pins = new Map((adj.results || []).map((a) => [a.student_id, a.pin_at === null || a.pin_at === undefined ? null : Number(a.pin_at)]));
  const byId = new Map();
  for (const r of real.results || []) byId.set(r.student_id, { ...r, real_count: Number(r.real_count) || 0 });
  // people with an adjustment but no referrals yet still appear
  const missing = [...delta.keys()].filter((id) => !byId.has(id));
  if (missing.length) {
    const ph = missing.map(() => '?').join(',');
    const extra = await db.prepare(`
      SELECT s.id AS student_id, s.name AS student_name, s.roll_number, s.user_type, c.name AS college_name, b.name AS branch_name
      FROM students s LEFT JOIN colleges c ON s.college_id = c.id LEFT JOIN branches b ON s.branch_id = b.id WHERE s.id IN (${ph})
    `).bind(...missing).all();
    for (const r of extra.results || []) byId.set(r.student_id, { ...r, real_count: 0, first_at: null });
  }
  const rows = [...byId.values()].map((r) => {
    const d = delta.get(r.student_id) || 0;
    return { ...r, delta: d, score: Math.max(0, r.real_count + d), adjusted: d !== 0, pin: pins.get(r.student_id) ?? null };
  }).filter((r) => r.score > 0 || r.adjusted);
  // Among people with the same count: earliest first. An admin-set person uses the spot the admin picked (pin),
  // or wins the tie if no spot was picked.
  const key = (r) => (r.adjusted ? (r.pin ?? -1) : (r.first_at ?? 0));
  rows.sort((a, b) =>
    b.score - a.score ||
    key(a) - key(b) ||
    String(a.student_name || '').localeCompare(String(b.student_name || '')));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

/**
 * Retrieves deterministic Leaderboard data:
 * - 'connectors': ranked by attributed registrations (status != 'reversed')
 * - 'qualified': ranked by qualifying orders (status = 'qualified')
 */
export async function getReferralLeaderboard(db, type = 'connectors', limit = 50) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  await ensureCoinSchema(db);

  if (type === 'qualified') {
    const rows = await db.prepare(`
      SELECT 
        s.id as student_id,
        s.name as student_name,
        c.name as college_name,
        b.name as branch_name,
        s.user_type as user_type,
        COUNT(r.id) as score,
        MIN(r.qualified_at) as first_achievement_at
      FROM referrals r
      JOIN students s ON r.referrer_id = s.id
      LEFT JOIN colleges c ON s.college_id = c.id
      LEFT JOIN branches b ON s.branch_id = b.id
      WHERE r.status = 'qualified'
      GROUP BY s.id, s.name, c.name, b.name, s.user_type
      ORDER BY score DESC, first_achievement_at ASC, s.name ASC
      LIMIT ?
    `).bind(safeLimit).all();

    const results = (rows.results || []).map((row, index) => ({
      rank: index + 1,
      student_id: row.student_id,
      display_name: formatPublicDisplayName(row.student_name),
      college: row.college_name || 'Campus',
      branch: row.user_type === 'faculty' ? `Faculty${row.branch_name ? ' · ' + row.branch_name : ''}` : (row.branch_name || 'Student'),
      is_faculty: row.user_type === 'faculty',
      count: Number(row.score) || 0,
      achieved_at: row.first_achievement_at
    }));

    return results;
  }

  // Default: 'connectors' (attributed registrations, with admin adjustments)
  const board = await loadConnectorsBoard(db);
  return board.slice(0, safeLimit).map((row) => ({
    rank: row.rank,
    student_id: row.student_id,
    display_name: formatPublicDisplayName(row.student_name),
    college: row.college_name || 'Campus',
    branch: row.user_type === 'faculty' ? `Faculty${row.branch_name ? ' · ' + row.branch_name : ''}` : (row.branch_name || 'Student'),
    is_faculty: row.user_type === 'faculty',
    count: row.score,
    achieved_at: row.first_at
  }));
}
