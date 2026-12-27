import { successResponse, errorResponse } from '../../utils/response.js';
import { getOrCreateReferralCode, loadConnectorsBoard, ensureBoardTable } from '../../services/referralService.js';

export async function handleAdminGetReferrals(request, env) {
  try {
    const url = new URL(request.url);
    const status = url.searchParams.get('status');
    const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 100);
    const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);

    let query = `
      SELECT 
        r.id,
        r.referral_code,
        r.status,
        r.qualifying_order_id,
        r.qualified_at,
        r.created_at,
        r.updated_at,
        r.referrer_id, r.referred_id, r.referrer_coins, r.referee_coins, r.qualifying_ref,
        s_referrer.name as referrer_name,
        s_referrer.roll_number as referrer_roll,
        s_referrer.email as referrer_email,
        s_referrer.phone as referrer_phone,
        s_referred.name as referred_name,
        s_referred.roll_number as referred_roll,
        s_referred.email as referred_email,
        s_referred.phone as referred_phone
      FROM referrals r
      LEFT JOIN students s_referrer ON r.referrer_id = s_referrer.id
      LEFT JOIN students s_referred ON r.referred_id = s_referred.id
    `;
    const params = [];

    const where = [];
    const fparams = [];
    if (status) { where.push('r.status = ?'); fparams.push(status); }
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 60);
    if (q) {
      const like = `%${q}%`;
      where.push(`(LOWER(r.referral_code) LIKE ? OR LOWER(s_referrer.name) LIKE ? OR LOWER(s_referrer.roll_number) LIKE ? OR LOWER(s_referrer.email) LIKE ?
        OR LOWER(s_referred.name) LIKE ? OR LOWER(s_referred.roll_number) LIKE ? OR LOWER(s_referred.email) LIKE ?)`);
      fparams.push(like, like, like, like, like, like, like);
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    query += whereSql;
    params.push(...fparams);

    query += ` ORDER BY r.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const rows = await env.DB.prepare(query).bind(...params).all();

    const countRes = await env.DB.prepare(`SELECT COUNT(*) as total FROM referrals r
      LEFT JOIN students s_referrer ON r.referrer_id = s_referrer.id
      LEFT JOIN students s_referred ON r.referred_id = s_referred.id${whereSql}`).bind(...fparams).first();

    return successResponse({
      referrals: rows.results || [],
      total: countRes?.total || 0,
      limit,
      offset
    }, 200);
  } catch (err) {
    console.error('Failed to get admin referrals:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve referral records', 500);
  }
}

export async function handleAdminGetReferralStats(request, env) {
  try {
    const stats = await env.DB.prepare(`
      SELECT 
        COUNT(id) as total_referrals,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_count,
        SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END) as qualified_count,
        SUM(CASE WHEN status = 'reversed' THEN 1 ELSE 0 END) as reversed_count,
        COUNT(DISTINCT referrer_id) as active_referrers_count
      FROM referrals
    `).first();

    return successResponse({
      stats: {
        total_referrals: stats?.total_referrals || 0,
        pending_count: stats?.pending_count || 0,
        qualified_count: stats?.qualified_count || 0,
        reversed_count: stats?.reversed_count || 0,
        active_referrers_count: stats?.active_referrers_count || 0
      }
    }, 200);
  } catch (err) {
    console.error('Failed to get admin referral stats:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve referral statistics', 500);
  }
}

// ---------------------------------------------------------------------------
// BLINTZY Coins: rules, totals, top referrers and manual adjustments
// ---------------------------------------------------------------------------
import { ensureCoinSchema, getCoinSettings, invalidateCoinSettings, creditCoins, debitCoins, COIN_DEFAULTS } from '../../services/coinService.js';

/** GET /api/admin/referrals/coins */
export async function handleAdminGetCoins(request, env) {
  try {
    await ensureCoinSchema(env.DB);
    const settings = await getCoinSettings(env.DB);
    const [totals, top, recent, refTop] = await Promise.all([
      env.DB.prepare(`
        SELECT COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END), 0) AS issued,
               COALESCE(SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END), 0) AS spent,
               (SELECT COALESCE(SUM(coin_balance), 0) FROM students) AS outstanding,
               (SELECT COUNT(*) FROM students WHERE coin_balance > 0) AS holders
        FROM coin_ledger
      `).first(),
      env.DB.prepare(`SELECT id, name, roll_number, user_type, coin_balance FROM students WHERE coin_balance > 0 ORDER BY coin_balance DESC LIMIT 10`).all(),
      env.DB.prepare(`
        SELECT l.id, l.delta, l.reason, l.note, l.created_at, s.name, s.roll_number
        FROM coin_ledger l LEFT JOIN students s ON s.id = l.student_id
        ORDER BY l.created_at DESC LIMIT 25
      `).all(),
      env.DB.prepare(`
        SELECT s.id, s.name, s.roll_number, s.user_type,
               COUNT(r.id) AS signups,
               SUM(CASE WHEN r.status = 'qualified' THEN 1 ELSE 0 END) AS qualified
        FROM referrals r JOIN students s ON s.id = r.referrer_id
        WHERE r.status != 'reversed'
        GROUP BY s.id ORDER BY qualified DESC, signups DESC LIMIT 10
      `).all()
    ]);
    return successResponse({
      settings,
      defaults: COIN_DEFAULTS,
      totals: {
        issued: Number(totals?.issued) || 0,
        spent: Number(totals?.spent) || 0,
        outstanding: Number(totals?.outstanding) || 0,
        holders: Number(totals?.holders) || 0
      },
      top_balances: top.results || [],
      top_referrers: refTop.results || [],
      recent: recent.results || []
    }, 200);
  } catch (err) {
    console.error('Admin coins overview failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load coin overview', 500);
  }
}

/** PUT /api/admin/referrals/coins/settings  { coins_enabled, coin_value_rupees, coin_max_percent, referral_reward_coins, referral_bonus_coins, referral_min_order_amount } */
export async function handleAdminUpdateCoinSettings(request, env, context) {
  try {
    const body = await request.json().catch(() => ({}));
    const rules = {
      coins_enabled: (v) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : null),
      coin_value_rupees: (v) => (Number(v) >= 0.01 && Number(v) <= 1000 ? Number(v) : null),
      coin_max_percent: (v) => (Number(v) >= 0 && Number(v) <= 100 ? Math.round(Number(v)) : null),
      referral_reward_coins: (v) => (Number(v) >= 0 && Number(v) <= 100000 ? Math.round(Number(v)) : null),
      referral_bonus_coins: (v) => (Number(v) >= 0 && Number(v) <= 100000 ? Math.round(Number(v)) : null),
      referral_min_order_amount: (v) => (Number(v) >= 0 && Number(v) <= 100000 ? Number(v) : null),
      referral_pay_on: (v) => (v === 'signup' || v === 'order' ? v : null)
    };
    const now = Date.now();
    const stmts = [];
    const saved = {};
    for (const [key, check] of Object.entries(rules)) {
      if (body[key] === undefined) continue;
      const v = check(body[key]);
      if (v === null) return errorResponse('BAD_REQUEST', `Invalid value for ${key}`, 400);
      saved[key] = v;
      stmts.push(env.DB.prepare(`
        INSERT INTO platform_settings (setting_key, setting_value, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).bind(key, JSON.stringify(v), now, context.admin.id));
      stmts.push(env.DB.prepare(`
        INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, after_value, created_at)
        VALUES (lower(hex(randomblob(16))), ?, ?, 'UPDATE', 'platform_setting', ?, ?, ?)
      `).bind(context.admin.id, context.admin.role, key, JSON.stringify(v), now));
    }
    if (!stmts.length) return errorResponse('BAD_REQUEST', 'Nothing to update', 400);
    await env.DB.batch(stmts);
    invalidateCoinSettings();
    return successResponse({ saved, settings: await getCoinSettings(env.DB) }, 200);
  } catch (err) {
    console.error('Admin coin settings update failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to save coin settings', 500);
  }
}

/** POST /api/admin/referrals/coins/adjust  { roll_number | student_id, amount (+/-), note } */
export async function handleAdminAdjustCoins(request, env, context) {
  try {
    await ensureCoinSchema(env.DB);
    const body = await request.json().catch(() => ({}));
    const amount = Math.trunc(Number(body.amount));
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100000) {
      return errorResponse('BAD_REQUEST', 'Enter a coin amount (use a minus sign to remove coins)', 400);
    }
    const ident = String(body.roll_number || body.student_id || '').trim();
    if (!ident) return errorResponse('BAD_REQUEST', 'Roll number or student id is required', 400);
    const student = await env.DB.prepare('SELECT id, name, roll_number, coin_balance FROM students WHERE id = ? OR UPPER(roll_number) = ?')
      .bind(ident, ident.toUpperCase()).first();
    if (!student) return errorResponse('NOT_FOUND', 'No student or faculty found with that roll number', 404);

    const note = String(body.note || '').slice(0, 140) || 'Admin adjustment';
    const key = `admin_adjust:${crypto.randomUUID()}`;
    if (amount > 0) {
      await creditCoins(env.DB, student.id, amount, 'admin_adjust', key, note);
    } else {
      const r = await debitCoins(env.DB, student.id, -amount, 'admin_adjust', key, { note, allowPartial: true });
      if (!r.ok) return errorResponse('CONFLICT', 'Could not remove coins', 409);
    }
    await env.DB.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, after_value, created_at)
      VALUES (lower(hex(randomblob(16))), ?, ?, 'COIN_ADJUST', 'student', ?, ?, ?)
    `).bind(context.admin.id, context.admin.role, student.id, JSON.stringify({ amount, note }), Date.now()).run().catch(() => {});
    const fresh = await env.DB.prepare('SELECT coin_balance FROM students WHERE id = ?').bind(student.id).first();
    return successResponse({ student: { id: student.id, name: student.name, roll_number: student.roll_number }, balance: fresh?.coin_balance ?? 0 }, 200);
  } catch (err) {
    console.error('Admin coin adjust failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to adjust coins', 500);
  }
}


// ---------------------------------------------------------------------------
// Editing referrals (admin): add, change status / referrer, delete. Coins follow the change.
// ---------------------------------------------------------------------------
const STATUSES = ['pending', 'qualified', 'reversed'];

async function findStudent(db, ident) {
  const v = String(ident || '').trim();
  if (!v) return null;
  return db.prepare('SELECT id, name, roll_number FROM students WHERE id = ? OR UPPER(roll_number) = ? OR LOWER(email) = ?')
    .bind(v, v.toUpperCase(), v.toLowerCase()).first();
}

async function audit(env, context, action, entityId, after) {
  await env.DB.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, after_value, created_at)
    VALUES (lower(hex(randomblob(16))), ?, ?, ?, 'referral', ?, ?, ?)
  `).bind(context.admin.id, context.admin.role, action, entityId, JSON.stringify(after), Date.now()).run().catch(() => {});
}

/** Take back what this referral paid out (both people) and free the ledger keys so it can pay again later. */
async function clawBack(db, ref, note) {
  const stamp = Date.now();
  const rr = await db.prepare('SELECT delta FROM coin_ledger WHERE ref_key = ?').bind(`referral_reward:${ref.id}`).first();
  const rb = await db.prepare('SELECT delta FROM coin_ledger WHERE ref_key = ?').bind(`referral_bonus:${ref.id}`).first();
  if (rr?.delta > 0) await debitCoins(db, ref.referrer_id, rr.delta, 'referral_reversal', `referral_reversal_r:${ref.id}:${stamp}`, { allowPartial: true, note });
  if (rb?.delta > 0) await debitCoins(db, ref.referred_id, rb.delta, 'referral_reversal', `referral_reversal_b:${ref.id}:${stamp}`, { allowPartial: true, note });
  await db.prepare(`UPDATE coin_ledger SET ref_key = ref_key || ':void${stamp}' WHERE ref_key IN (?, ?)`).bind(`referral_reward:${ref.id}`, `referral_bonus:${ref.id}`).run();
  return { referrer: rr?.delta > 0 ? rr.delta : 0, referee: rb?.delta > 0 ? rb.delta : 0 };
}

async function payOut(db, ref, referrerCoins, refereeCoins) {
  await creditCoins(db, ref.referrer_id, referrerCoins, 'referral_reward', `referral_reward:${ref.id}`, 'Referral reward (admin)');
  await creditCoins(db, ref.referred_id, refereeCoins, 'referral_bonus', `referral_bonus:${ref.id}`, 'Welcome bonus for joining with a referral (admin)');
}

/** PATCH /api/admin/referrals/:id  { status?, referrer?: roll number | email | student id, pay_coins?: boolean } */
export async function handleAdminUpdateReferral(request, env, context, id) {
  try {
    await ensureCoinSchema(env.DB);
    const body = await request.json().catch(() => ({}));
    const ref = await env.DB.prepare('SELECT * FROM referrals WHERE id = ?').bind(id).first();
    if (!ref) return errorResponse('NOT_FOUND', 'Referral not found', 404);
    const now = Date.now();
    const changes = {};

    // 1. Change who referred
    if (body.referrer !== undefined && String(body.referrer).trim() !== '') {
      const next = await findStudent(env.DB, body.referrer);
      if (!next) return errorResponse('NOT_FOUND', 'No student found for the new referrer', 404);
      if (next.id === ref.referred_id) return errorResponse('BAD_REQUEST', 'A student cannot refer themselves', 400);
      if (next.id !== ref.referrer_id) {
        const code = await getOrCreateReferralCode(env.DB, next.id);
        let paid = null;
        if (ref.status === 'qualified') {
          // the old referrer loses the reward, the new one gets it
          paid = await clawBack(env.DB, ref, 'Referral moved to another referrer');
        }
        await env.DB.prepare('UPDATE referrals SET referrer_id = ?, referral_code = ?, updated_at = ? WHERE id = ?').bind(next.id, code, now, id).run();
        ref.referrer_id = next.id;
        if (paid) {
          const settings = await getCoinSettings(env.DB);
          const rc = settings.coins_enabled ? (paid.referrer || settings.referral_reward_coins) : 0;
          const ec = settings.coins_enabled ? (paid.referee || settings.referral_bonus_coins) : 0;
          await payOut(env.DB, ref, rc, ec);
        }
        changes.referrer = next.roll_number || next.id;
      }
    }

    // 2. Change status
    if (body.status !== undefined && body.status !== ref.status) {
      if (!STATUSES.includes(body.status)) return errorResponse('BAD_REQUEST', 'status must be pending, qualified or reversed', 400);
      const payCoins = body.pay_coins !== false;
      if (body.status === 'qualified') {
        const settings = await getCoinSettings(env.DB);
        const rc = payCoins && settings.coins_enabled ? settings.referral_reward_coins : 0;
        const ec = payCoins && settings.coins_enabled ? settings.referral_bonus_coins : 0;
        await env.DB.prepare(`UPDATE referrals SET status = 'qualified', qualifying_ref = COALESCE(qualifying_ref, 'admin'), qualified_at = ?, updated_at = ?,
          referrer_coins = ?, referee_coins = ? WHERE id = ?`).bind(now, now, rc, ec, id).run();
        await payOut(env.DB, ref, rc, ec);
        changes.coins = { referrer: rc, referee: ec };
      } else {
        if (ref.status === 'qualified') changes.clawed_back = await clawBack(env.DB, ref, `Referral set to ${body.status} by admin`);
        await env.DB.prepare(`UPDATE referrals SET status = ?, qualifying_order_id = NULL, qualifying_ref = NULL, qualified_at = NULL,
          referrer_coins = 0, referee_coins = 0, updated_at = ? WHERE id = ?`).bind(body.status, now, id).run();
      }
      changes.status = body.status;
    }

    if (!Object.keys(changes).length) return errorResponse('BAD_REQUEST', 'Nothing to change', 400);
    await audit(env, context, 'REFERRAL_EDIT', id, changes);
    const fresh = await env.DB.prepare('SELECT id, status, referrer_id, referred_id, referral_code FROM referrals WHERE id = ?').bind(id).first();
    return successResponse({ referral: fresh, changes }, 200);
  } catch (err) {
    console.error('Admin referral update failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update referral', 500);
  }
}

/** DELETE /api/admin/referrals/:id : removes the record and takes back any coins it paid. */
export async function handleAdminDeleteReferral(request, env, context, id) {
  try {
    await ensureCoinSchema(env.DB);
    const ref = await env.DB.prepare('SELECT * FROM referrals WHERE id = ?').bind(id).first();
    if (!ref) return errorResponse('NOT_FOUND', 'Referral not found', 404);
    let clawed = null;
    if (ref.status === 'qualified') clawed = await clawBack(env.DB, ref, 'Referral removed by admin');
    await env.DB.prepare('DELETE FROM referrals WHERE id = ?').bind(id).run();
    await audit(env, context, 'REFERRAL_DELETE', id, { referrer_id: ref.referrer_id, referred_id: ref.referred_id, status: ref.status, clawed_back: clawed });
    return successResponse({ deleted: true, clawed_back: clawed }, 200);
  } catch (err) {
    console.error('Admin referral delete failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to delete referral', 500);
  }
}

/** POST /api/admin/referrals  { referrer, referred, status? ('pending' default | 'qualified'), pay_coins? } */
export async function handleAdminCreateReferral(request, env, context) {
  try {
    await ensureCoinSchema(env.DB);
    const body = await request.json().catch(() => ({}));
    const referrer = await findStudent(env.DB, body.referrer);
    const referred = await findStudent(env.DB, body.referred);
    if (!referrer) return errorResponse('NOT_FOUND', 'Referrer not found (use roll number, e-mail or id)', 404);
    if (!referred) return errorResponse('NOT_FOUND', 'Referred student not found (use roll number, e-mail or id)', 404);
    if (referrer.id === referred.id) return errorResponse('BAD_REQUEST', 'A student cannot refer themselves', 400);
    const dup = await env.DB.prepare('SELECT id FROM referrals WHERE referred_id = ?').bind(referred.id).first();
    if (dup) return errorResponse('CONFLICT', 'That student is already attributed to a referrer. Edit that record instead.', 409);

    const id = crypto.randomUUID();
    const now = Date.now();
    const code = await getOrCreateReferralCode(env.DB, referrer.id);
    await env.DB.prepare(`INSERT INTO referrals (id, referrer_id, referred_id, referral_code, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)`)
      .bind(id, referrer.id, referred.id, code, now, now).run();
    let status = 'pending';
    if (body.status === 'qualified') {
      const settings = await getCoinSettings(env.DB);
      const payCoins = body.pay_coins !== false;
      const rc = payCoins && settings.coins_enabled ? settings.referral_reward_coins : 0;
      const ec = payCoins && settings.coins_enabled ? settings.referral_bonus_coins : 0;
      await env.DB.prepare(`UPDATE referrals SET status = 'qualified', qualifying_ref = 'admin', qualified_at = ?, updated_at = ?, referrer_coins = ?, referee_coins = ? WHERE id = ?`)
        .bind(now, now, rc, ec, id).run();
      await payOut(env.DB, { id, referrer_id: referrer.id, referred_id: referred.id }, rc, ec);
      status = 'qualified';
    }
    await audit(env, context, 'REFERRAL_CREATE', id, { referrer: referrer.roll_number || referrer.id, referred: referred.roll_number || referred.id, status });
    return successResponse({ id, status }, 201);
  } catch (err) {
    console.error('Admin referral create failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to add referral', 500);
  }
}


// ---------------------------------------------------------------------------
// Leaderboard editing: change a person's shown count or position, the board re-ranks by itself.
// ---------------------------------------------------------------------------
const boardRow = (r) => ({
  student_id: r.student_id, name: r.student_name, roll_number: r.roll_number, rank: r.rank,
  real_count: r.real_count, shown_count: r.score, adjusted: r.adjusted
});

/** GET /api/admin/referrals/board */
export async function handleAdminGetBoard(request, env) {
  try {
    const board = await loadConnectorsBoard(env.DB);
    return successResponse({ board: board.slice(0, 200).map(boardRow), total: board.length }, 200);
  } catch (err) {
    console.error('Admin board failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load the leaderboard', 500);
  }
}

const sortKey = (r) => (r.adjusted ? (r.pin ?? -1) : (r.first_at ?? 0));

/**
 * How to put a person at 1-based `position`, given everyone else (already ranked): { score, pin }.
 * `pin` is the spot inside a group with the same count, so any position works, even between two tied people.
 */
export function placeAtPosition(others, position) {
  const p = Math.max(1, Math.floor(position));
  if (!others.length) return { score: 1, pin: null };
  if (p === 1) return { score: others[0].score + 1, pin: null };
  const above = others[Math.min(p, others.length + 1) - 2];
  const below = others[p - 1]; // undefined when going last
  if (!below) return { score: above.score, pin: sortKey(above) + 1 };
  if (above.score > below.score) return { score: below.score, pin: sortKey(below) - 1 };
  return { score: above.score, pin: (sortKey(above) + sortKey(below)) / 2 }; // tied neighbours: slot in between
}

/** PUT /api/admin/referrals/board/:studentId  { count?: number } or { position?: number } or { reset: true } */
export async function handleAdminSetBoardEntry(request, env, context, studentId) {
  try {
    await ensureBoardTable(env.DB);
    const body = await request.json().catch(() => ({}));
    const board = await loadConnectorsBoard(env.DB);
    const me = board.find((r) => r.student_id === studentId);
    let realCount = me ? me.real_count : 0;
    if (!me) {
      const st = await env.DB.prepare('SELECT id FROM students WHERE id = ?').bind(studentId).first();
      if (!st) return errorResponse('NOT_FOUND', 'Student not found', 404);
    }

    let target;
    let pin = null;
    if (body.reset === true) target = realCount;
    else if (body.count !== undefined && body.count !== '') {
      target = Number(body.count);
      if (!Number.isInteger(target) || target < 0 || target > 100000) return errorResponse('BAD_REQUEST', 'Count must be a whole number from 0 to 100000', 400);
    } else if (body.position !== undefined && body.position !== '') {
      const pos = Number(body.position);
      if (!Number.isInteger(pos) || pos < 1 || pos > 1000) return errorResponse('BAD_REQUEST', 'Position must be a whole number from 1', 400);
      const others = board.filter((r) => r.student_id !== studentId);
      const placed = placeAtPosition(others, pos);
      target = placed.score; pin = placed.pin;
    } else return errorResponse('BAD_REQUEST', 'Send a count, a position or reset', 400);

    const delta = target - realCount;
    const now = Date.now();
    if (delta === 0) await env.DB.prepare('DELETE FROM referral_board_adjustments WHERE student_id = ?').bind(studentId).run();
    else await env.DB.prepare(`INSERT INTO referral_board_adjustments (student_id, delta, updated_at, updated_by, pin_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(student_id) DO UPDATE SET delta = excluded.delta, updated_at = excluded.updated_at, updated_by = excluded.updated_by, pin_at = excluded.pin_at`)
      .bind(studentId, delta, now, context.admin.id, pin).run();
    await audit(env, context, 'BOARD_EDIT', studentId, { real_count: realCount, shown_count: target, delta });

    const after = (await loadConnectorsBoard(env.DB)).find((r) => r.student_id === studentId);
    return successResponse({ entry: after ? boardRow(after) : { student_id: studentId, rank: null, real_count: realCount, shown_count: target, adjusted: delta !== 0 } }, 200);
  } catch (err) {
    console.error('Admin board edit failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to edit the leaderboard', 500);
  }
}
