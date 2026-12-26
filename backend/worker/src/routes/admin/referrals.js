import { successResponse, errorResponse } from '../../utils/response.js';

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
        s_referrer.name as referrer_name,
        s_referrer.roll_number as referrer_roll,
        s_referred.name as referred_name,
        s_referred.roll_number as referred_roll
      FROM referrals r
      LEFT JOIN students s_referrer ON r.referrer_id = s_referrer.id
      LEFT JOIN students s_referred ON r.referred_id = s_referred.id
    `;
    const params = [];

    if (status) {
      query += ` WHERE r.status = ?`;
      params.push(status);
    }

    query += ` ORDER BY r.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const rows = await env.DB.prepare(query).bind(...params).all();

    const countQuery = status 
      ? `SELECT COUNT(*) as total FROM referrals WHERE status = ?`
      : `SELECT COUNT(*) as total FROM referrals`;
    const countRes = await env.DB.prepare(countQuery).bind(...(status ? [status] : [])).first();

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
