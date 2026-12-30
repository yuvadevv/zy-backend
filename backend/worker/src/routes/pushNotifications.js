import { successResponse, errorResponse } from '../utils/response.js';
import { broadcastToSubscriptions, sendFcmNotification } from '../services/fcmService.js';

let pushTablesInitPromise = null;

export async function ensurePushTables(db) {
  if (pushTablesInitPromise) return pushTablesInitPromise;

  pushTablesInitPromise = (async () => {
    try {
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id TEXT PRIMARY KEY,
          student_id TEXT NOT NULL,
          fcm_token TEXT NOT NULL,
          platform TEXT DEFAULT 'web',
          device_info TEXT,
          preferences_json TEXT,
          is_active INTEGER DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_delivered_at INTEGER,
          UNIQUE(student_id, fcm_token)
        )
      `).run();

      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_sub_student ON push_subscriptions(student_id)`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_sub_active ON push_subscriptions(is_active)`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_sub_token ON push_subscriptions(fcm_token)`).run();

      await db.prepare(`
        CREATE TABLE IF NOT EXISTS push_campaigns (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          message TEXT NOT NULL,
          image_url TEXT,
          action_url TEXT,
          action_label TEXT,
          category TEXT DEFAULT 'general',
          audience_filter_json TEXT,
          status TEXT NOT NULL CHECK(status IN ('draft', 'scheduled', 'queued', 'sending', 'completed', 'partially_failed', 'failed', 'cancelled')) DEFAULT 'queued',
          target_count INTEGER DEFAULT 0,
          sent_count INTEGER DEFAULT 0,
          failed_count INTEGER DEFAULT 0,
          retry_count INTEGER DEFAULT 0,
          created_by TEXT,
          scheduled_at INTEGER,
          started_at INTEGER,
          completed_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `).run();

      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_camp_status ON push_campaigns(status)`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_camp_created ON push_campaigns(created_at DESC)`).run();

      await db.prepare(`
        CREATE TABLE IF NOT EXISTS push_delivery_logs (
          id TEXT PRIMARY KEY,
          campaign_id TEXT,
          subscription_id TEXT NOT NULL,
          student_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('sent', 'failed', 'invalid_token')),
          error_code TEXT,
          error_message TEXT,
          delivered_at INTEGER NOT NULL
        )
      `).run();

      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_logs_campaign ON push_delivery_logs(campaign_id)`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS idx_push_logs_student ON push_delivery_logs(student_id)`).run();
    } catch (e) {
      console.error('[Push Tables Init Error]:', e);
      pushTablesInitPromise = null;
    }
  })();

  return pushTablesInitPromise;
}

/**
 * 1. Subscribe Student FCM Token
 * POST /api/notifications/push/subscribe
 */
export async function handlePushSubscribe(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const studentId = context.userId || context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Student authentication required', 401);

    const body = await request.json().catch(() => ({}));
    const { fcmToken, platform = 'web', deviceInfo = '', preferences } = body;

    if (!fcmToken || typeof fcmToken !== 'string' || fcmToken.trim().length < 10) {
      return errorResponse('BAD_REQUEST', 'A valid FCM registration token is required', 400);
    }

    const trimmedToken = fcmToken.trim();
    const now = Date.now();
    const isProd = (env?.ENVIRONMENT === 'production' || 
                   (typeof process !== 'undefined' && (process.env?.NODE_ENV === 'production' || process.env?.VERCEL === '1')));

    if (isProd && (trimmedToken.startsWith('wp_token_') || trimmedToken.startsWith('mock_token_'))) {
      return errorResponse('BAD_REQUEST', 'Invalid push registration token. Real FCM registration token required.', 400);
    }

    const defaultPreferences = JSON.stringify(preferences || {
      order_updates: true,
      food_announcements: true,
      promotions: true,
      campus_announcements: true
    });

    // 1. Shared Device Hygiene: Deactivate any other student's active registration with this same token
    try {
      await env.DB.prepare(`
        UPDATE push_subscriptions 
        SET is_active = 0, updated_at = ? 
        WHERE fcm_token = ? AND student_id != ?
      `).bind(now, trimmedToken, studentId).run();
    } catch (e) {
      // Safe non-blocking warning
      console.warn('[Push Subscribe] Shared device token hygiene notice:', e.message);
    }

    // 2. Check if subscription already exists for this (student_id, fcm_token)
    const existing = await env.DB.prepare(
      `SELECT id, is_active FROM push_subscriptions WHERE student_id = ? AND fcm_token = ?`
    ).bind(studentId, trimmedToken).first();

    let subscriptionId;
    if (existing) {
      subscriptionId = existing.id;
      await env.DB.prepare(`
        UPDATE push_subscriptions 
        SET is_active = 1, platform = ?, device_info = ?, updated_at = ?
        WHERE id = ?
      `).bind(platform, deviceInfo || null, now, subscriptionId).run();
    } else {
      subscriptionId = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      await env.DB.prepare(`
        INSERT INTO push_subscriptions (
          id, student_id, fcm_token, platform, device_info, preferences_json, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).bind(
        subscriptionId,
        studentId,
        trimmedToken,
        platform,
        deviceInfo || null,
        defaultPreferences,
        now,
        now
      ).run();
    }

    return successResponse({
      success: true,
      subscriptionId,
      message: 'Push notification subscription registered successfully'
    });
  } catch (err) {
    console.error('Push Subscribe Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to register push subscription', 500);
  }
}

/**
 * 1b. Is this device's push address still switched on?
 * GET /api/notifications/push/status?token=...
 * The server switches an address off when Google rejects it (the phone cleared its data, reinstalled the app, etc.).
 * The app asks this now and then, and gets a brand new address when the answer is "not active".
 */
export async function handlePushStatus(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const studentId = context.userId || context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Student authentication required', 401);
    const token = (new URL(request.url).searchParams.get('token') || '').trim();
    if (token.length < 10) return errorResponse('BAD_REQUEST', 'token is required', 400);
    const row = await env.DB.prepare('SELECT is_active FROM push_subscriptions WHERE student_id = ? AND fcm_token = ?').bind(studentId, token).first();
    return successResponse({ known: !!row, active: !!row && Number(row.is_active) === 1 });
  } catch (err) {
    console.error('Push Status Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to read push status', 500);
  }
}

/**
 * 2. Unsubscribe Student FCM Token
 * POST /api/notifications/push/unsubscribe
 */
export async function handlePushUnsubscribe(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const studentId = context.userId || context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Student authentication required', 401);

    const body = await request.json().catch(() => ({}));
    const { fcmToken } = body;
    const now = Date.now();

    if (fcmToken) {
      await env.DB.prepare(`
        UPDATE push_subscriptions SET is_active = 0, updated_at = ? 
        WHERE student_id = ? AND fcm_token = ?
      `).bind(now, studentId, fcmToken.trim()).run();
    } else {
      // Unsubscribe all devices for this student
      await env.DB.prepare(`
        UPDATE push_subscriptions SET is_active = 0, updated_at = ? 
        WHERE student_id = ?
      `).bind(now, studentId).run();
    }

    return successResponse({ success: true, message: 'Unsubscribed from push notifications' });
  } catch (err) {
    console.error('Push Unsubscribe Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to unsubscribe', 500);
  }
}

/**
 * 3. Get Student Push Preferences
 * GET /api/notifications/push/preferences
 */
export async function handleGetPushPreferences(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const studentId = context.userId || context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Student authentication required', 401);

    const sub = await env.DB.prepare(
      `SELECT preferences_json, is_active FROM push_subscriptions WHERE student_id = ? AND is_active = 1 LIMIT 1`
    ).bind(studentId).first();

    let preferences = {
      order_updates: true,
      food_announcements: true,
      promotions: true,
      campus_announcements: true
    };

    if (sub && sub.preferences_json) {
      try {
        preferences = { ...preferences, ...JSON.parse(sub.preferences_json) };
      } catch {}
    }

    return successResponse({
      isSubscribed: !!sub,
      preferences
    });
  } catch (err) {
    console.error('Get Push Preferences Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve notification preferences', 500);
  }
}

/**
 * 4. Update Student Push Preferences
 * PUT /api/notifications/push/preferences
 */
export async function handleUpdatePushPreferences(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const studentId = context.userId || context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Student authentication required', 401);

    const body = await request.json().catch(() => ({}));
    const { preferences } = body;
    if (!preferences || typeof preferences !== 'object') {
      return errorResponse('BAD_REQUEST', 'Preferences object required', 400);
    }

    const now = Date.now();
    const prefJson = JSON.stringify(preferences);

    await env.DB.prepare(`
      UPDATE push_subscriptions SET preferences_json = ?, updated_at = ?
      WHERE student_id = ?
    `).bind(prefJson, now, studentId).run();

    return successResponse({ success: true, preferences });
  } catch (err) {
    console.error('Update Push Preferences Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update notification preferences', 500);
  }
}

/**
 * Helper to normalize, deduplicate, and cap studentIds (max 500 unique IDs)
 */
export function normalizeStudentIds(rawIds) {
  if (!Array.isArray(rawIds)) return [];
  const trimmed = rawIds
    .filter((id) => typeof id === 'string')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return [...new Set(trimmed)].slice(0, 500);
}

/** Students who ordered from campus counters / KREYA stalls / specific counters (used by the Food & KREYA staff "Notify" tool). */
export function foodScopeSql(filter = {}, col = 'ps.student_id') {
  const fs = filter.foodScope;
  if (!fs) return null;
  const base = `EXISTS (SELECT 1 FROM food_orders fo JOIN food_vendors fv ON fv.id = fo.vendor_id WHERE fo.student_id = ${col}`;
  if (fs === 'kreya') return { sql: `${base} AND fv.event_scope = 'kreya27')`, params: [] };
  if (fs === 'campus') return { sql: `${base} AND COALESCE(fv.event_scope, '') != 'kreya27')`, params: [] };
  if (fs === 'counter') {
    const ids = (Array.isArray(filter.vendorIds) ? filter.vendorIds : []).filter((x) => typeof x === 'string' && x).slice(0, 50);
    if (!ids.length) return { sql: '1 = 0', params: [] };
    return { sql: `${base} AND fo.vendor_id IN (${ids.map(() => '?').join(',')}))`, params: ids };
  }
  return { sql: '1 = 0', params: [] }; // unknown scope: fail closed
}

/**
 * Helper to build SQL filter for audience
 */
export function buildAudienceQuery(filter = {}) {
  let whereClauses = ['ps.is_active = 1'];
  let params = [];

  const isTargeted =
    filter.mode === 'individual' ||
    filter.mode === 'selected' ||
    filter.studentIds !== undefined;

  if (isTargeted) {
    const cleanIds = normalizeStudentIds(filter.studentIds);
    if (cleanIds.length === 0) {
      // Fail closed: never allow malformed/empty targeted requests to broadcast to all students
      whereClauses.push('1 = 0');
      return { whereClauses, params };
    }
    const placeholders = cleanIds.map(() => '?').join(',');
    whereClauses.push(`ps.student_id IN (${placeholders})`);
    params.push(...cleanIds);
  }

  if (filter.branchId && filter.branchId !== 'all') {
    whereClauses.push('s.branch_id = ?');
    params.push(filter.branchId);
  }

  if (filter.studyYearId && filter.studyYearId !== 'all') {
    whereClauses.push('s.study_year_id = ?');
    params.push(filter.studyYearId);
  }

  if (filter.section && filter.section !== 'all') {
    whereClauses.push('s.section = ?');
    params.push(filter.section);
  }

  const fsc = foodScopeSql(filter, 'ps.student_id');
  if (fsc) { whereClauses.push(fsc.sql); params.push(...fsc.params); }

  if (filter.service === 'food') {
    whereClauses.push(`EXISTS (SELECT 1 FROM food_orders fo WHERE fo.student_id = ps.student_id)`);
  } else if (filter.service === 'printing') {
    whereClauses.push(`EXISTS (SELECT 1 FROM orders o WHERE o.student_id = ps.student_id)`);
  }

  return { whereClauses, params };
}

/**
 * 5. Calculate Real Eligible Active Recipient Count
 * GET /api/notifications/admin/audience-count
 */
export async function handleGetAudienceCount(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const url = new URL(request.url);
    const hasStudentIdsParam = url.searchParams.has('studentIds');
    const rawStudentIds = url.searchParams.get('studentIds') || '';
    const studentIds = rawStudentIds
      ? rawStudentIds.split(',').map((s) => s.trim()).filter(Boolean)
      : [];

    const filter = {
      branchId: url.searchParams.get('branchId') || 'all',
      studyYearId: url.searchParams.get('studyYearId') || 'all',
      section: url.searchParams.get('section') || 'all',
      service: url.searchParams.get('service') || 'all',
      ...(hasStudentIdsParam ? { studentIds } : {})
    };

    const { whereClauses, params } = buildAudienceQuery(filter);

    const countSql = `
      SELECT COUNT(DISTINCT ps.fcm_token) as active_devices,
             COUNT(DISTINCT ps.student_id) as active_students
      FROM push_subscriptions ps
      LEFT JOIN students s ON ps.student_id = s.id
      WHERE ${whereClauses.join(' AND ')}
    `;

    const res = await env.DB.prepare(countSql).bind(...params).first();

    return successResponse({
      eligibleDevices: res?.active_devices || 0,
      eligibleStudents: res?.active_students || 0,
      filter
    });
  } catch (err) {
    console.error('Get Audience Count Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to calculate eligible recipient count', 500);
  }
}

/** 'broadcast' = everyone sees it (also students who join later). Targeted campaigns are only visible to their recipients. */
function audienceTypeForCampaign(f = {}) {
  const targeted = f.mode === 'individual' || f.mode === 'selected' || f.studentIds !== undefined;
  const narrowed = ['branchId', 'studyYearId', 'section'].some((k) => f[k] && f[k] !== 'all') || (f.service && f.service !== 'all') || !!f.foodScope;
  return targeted || narrowed ? 'campaign' : 'broadcast';
}

/** Students who should see this campaign in their in-app notification list (everyone in the audience, with or without push). */
function buildInAppAudience(filter = {}) {
  const where = ["s.account_status = 'active'"];
  const params = [];
  const targeted = filter.mode === 'individual' || filter.mode === 'selected' || filter.studentIds !== undefined;
  if (targeted) {
    const ids = normalizeStudentIds(filter.studentIds);
    if (ids.length === 0) return { where: ['1 = 0'], params: [] };
    where.push(`s.id IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  if (filter.branchId && filter.branchId !== 'all') { where.push('s.branch_id = ?'); params.push(filter.branchId); }
  if (filter.studyYearId && filter.studyYearId !== 'all') { where.push('s.study_year_id = ?'); params.push(filter.studyYearId); }
  if (filter.section && filter.section !== 'all') { where.push('s.section = ?'); params.push(filter.section); }
  const fsc = foodScopeSql(filter, 's.id');
  if (fsc) { where.push(fsc.sql); params.push(...fsc.params); }
  if (filter.service === 'food') where.push('EXISTS (SELECT 1 FROM food_orders fo WHERE fo.student_id = s.id)');
  else if (filter.service === 'printing') where.push('EXISTS (SELECT 1 FROM orders o WHERE o.student_id = s.id)');
  return { where, params };
}

/**
 * Deliver one campaign: in-app notification for the WHOLE audience + push to every active device.
 * Used by the immediate broadcast and by the scheduled-campaign sender.
 */
export async function deliverCampaign(env, { campaignId, subscriptions, title, message, imageUrl, actionUrl, actionLabel, category, audienceFilter, adminId, now = Date.now() }) {
  try {
    const inAppNotifId = `notif_${campaignId}`;
    await env.DB.prepare(`
      INSERT OR IGNORE INTO notifications (
        id, student_id, type, title, message, category, icon, action_label, action_url,
        audience_type, audience_filter_snapshot, created_by, status, sent_at, created_at, updated_at
      ) VALUES (?, 'BROADCAST', 'broadcast', ?, ?, ?, 'Megaphone', ?, ?, ?, ?, ?, 'sent', ?, ?, ?)
    `).bind(inAppNotifId, title, message, category, actionLabel || 'Open', actionUrl, audienceTypeForCampaign(audienceFilter), JSON.stringify(audienceFilter || {}), adminId, now, now, now).run();

    const { where, params } = buildInAppAudience(audienceFilter || {});
    const rows = await env.DB.prepare(`SELECT s.id FROM students s WHERE ${where.join(' AND ')}`).bind(...params).all();
    const studentIds = [...new Set([...(rows.results || []).map((r) => r.id), ...subscriptions.map((x) => x.student_id).filter(Boolean)])];
    const stmts = [];
    for (let i = 0; i < studentIds.length; i += 14) {
      const chunk = studentIds.slice(i, i + 14);
      const q = `INSERT OR IGNORE INTO notification_recipients (id, notification_id, user_id, delivery_status, delivered_at, created_at, updated_at) VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`;
      const bind = [];
      for (const sid of chunk) bind.push(`nr_${crypto.randomUUID().replace(/-/g, '')}`, inAppNotifId, sid, 'delivered', now, now, now);
      stmts.push(env.DB.prepare(q).bind(...bind));
    }
    for (let i = 0; i < stmts.length; i += 20) await env.DB.batch(stmts.slice(i, i + 20));
  } catch (inAppErr) {
    console.warn('[Campaign] In-app notification persistence warning:', inAppErr.message);
  }

  if (!subscriptions || subscriptions.length === 0) {
    // In-app delivery is done; nobody has push enabled. Close the campaign so it never sits in "sending".
    await env.DB.prepare(`UPDATE push_campaigns SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?`).bind(now, now, campaignId).run().catch(() => {});
    return { targetCount: 0, sentCount: 0, failedCount: 0, deactivatedTokens: 0 };
  }
  return broadcastToSubscriptions(env, {
    campaignId, subscriptions, title, message, imageUrl, actionUrl,
    data: { campaignId, category, url: actionUrl }
  });
}

/** Send campaigns whose scheduled time has arrived. Safe to call often: each campaign is claimed atomically. */
export async function dispatchDueCampaigns(env, { limit = 5 } = {}) {
  await ensurePushTables(env.DB);
  const now = Date.now();
  const due = await env.DB.prepare(`SELECT * FROM push_campaigns WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ? ORDER BY scheduled_at ASC LIMIT ?`).bind(now, limit).all();
  let sent = 0;
  for (const c of due.results || []) {
    const claim = await env.DB.prepare(`UPDATE push_campaigns SET status = 'sending', started_at = ?, updated_at = ? WHERE id = ? AND status = 'scheduled'`).bind(now, now, c.id).run();
    if (!claim.meta || claim.meta.changes !== 1) continue; // another worker took it
    try {
      let audienceFilter = {};
      try { audienceFilter = JSON.parse(c.audience_filter_json || '{}'); } catch {}
      const { whereClauses, params } = buildAudienceQuery(audienceFilter);
      if (c.category === 'promotion' || c.category === 'promotions') whereClauses.push(`(ps.preferences_json IS NULL OR ps.preferences_json NOT LIKE '%"promotions":false%')`);
      else if (c.category === 'food') whereClauses.push(`(ps.preferences_json IS NULL OR ps.preferences_json NOT LIKE '%"food_announcements":false%')`);
      const subs = (await env.DB.prepare(`SELECT ps.id, ps.student_id, ps.fcm_token FROM push_subscriptions ps LEFT JOIN students s ON ps.student_id = s.id WHERE ${whereClauses.join(' AND ')}`).bind(...params).all()).results || [];
      await env.DB.prepare(`UPDATE push_campaigns SET target_count = ? WHERE id = ?`).bind(subs.length, c.id).run();
      await deliverCampaign(env, {
        campaignId: c.id, subscriptions: subs, title: c.title, message: c.message, imageUrl: c.image_url,
        actionUrl: c.action_url, actionLabel: c.action_label, category: c.category, audienceFilter, adminId: c.created_by || 'admin', now
      });
      sent++;
    } catch (e) {
      console.error('[Campaign] scheduled dispatch failed:', c.id, e?.message);
      await env.DB.prepare(`UPDATE push_campaigns SET status = 'failed', updated_at = ? WHERE id = ?`).bind(Date.now(), c.id).run().catch(() => {});
    }
  }
  return { due: (due.results || []).length, sent };
}

/**
 * 6. Admin Broadcast Dispatcher
 * POST /api/notifications/admin/broadcast
 */
export async function handleAdminBroadcast(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const {
      title,
      message,
      imageUrl,
      actionUrl = '/app',
      actionLabel,
      category = 'general',
      audienceFilter = {},
      scheduledAt
    } = body;

    if (!title || !title.trim() || !message || !message.trim()) {
      return errorResponse('BAD_REQUEST', 'Notification title and message are required', 400);
    }

    if (title.trim().length > 100) {
      return errorResponse('BAD_REQUEST', 'Title must be 100 characters or fewer', 400);
    }
    if (message.trim().length > 500) {
      return errorResponse('BAD_REQUEST', 'Message must be 500 characters or fewer', 400);
    }

    // URL validation: must be relative internal URL (/app/...) or valid https://
    if (actionUrl && !actionUrl.startsWith('/') && !actionUrl.startsWith('https://')) {
      return errorResponse('BAD_REQUEST', 'Action URL must be a valid internal path or HTTPS URL', 400);
    }

    const isTargetedMode =
      audienceFilter?.mode === 'individual' ||
      audienceFilter?.mode === 'selected' ||
      audienceFilter?.studentIds !== undefined;

    if (isTargetedMode && normalizeStudentIds(audienceFilter?.studentIds).length === 0) {
      return errorResponse('BAD_REQUEST', 'At least one valid student ID must be selected for individual or selected-student delivery', 400);
    }

    const now = Date.now();
    const campaignId = `camp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    // Build recipient list
    const { whereClauses, params } = buildAudienceQuery(audienceFilter);

    // If promotional category, filter out users who opted out of promotions
    if (category === 'promotion' || category === 'promotions') {
      whereClauses.push(`(ps.preferences_json IS NULL OR ps.preferences_json NOT LIKE '%"promotions":false%')`);
    } else if (category === 'food') {
      whereClauses.push(`(ps.preferences_json IS NULL OR ps.preferences_json NOT LIKE '%"food_announcements":false%')`);
    }

    const selectSql = `
      SELECT ps.id, ps.student_id, ps.fcm_token
      FROM push_subscriptions ps
      LEFT JOIN students s ON ps.student_id = s.id
      WHERE ${whereClauses.join(' AND ')}
    `;

    const subRows = await env.DB.prepare(selectSql).bind(...params).all();
    const subscriptions = subRows.results || [];

    // Create campaign record
    const status = scheduledAt && scheduledAt > now ? 'scheduled' : 'sending';
    await env.DB.prepare(`
      INSERT INTO push_campaigns (
        id, title, message, image_url, action_url, action_label, category, audience_filter_json,
        status, target_count, sent_count, failed_count, created_by, scheduled_at, started_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)
    `).bind(
      campaignId,
      title.trim(),
      message.trim(),
      imageUrl || null,
      actionUrl,
      actionLabel || null,
      category,
      JSON.stringify(audienceFilter),
      status,
      subscriptions.length,
      context.admin?.id || 'admin',
      scheduledAt || null,
      status === 'sending' ? now : null,
      now,
      now
    ).run();

    if (status === 'scheduled') {
      return successResponse({
        success: true,
        campaignId,
        status: 'scheduled',
        targetCount: subscriptions.length,
        scheduledAt,
        message: 'Notification campaign scheduled successfully'
      });
    }

    const dispatchResult = await deliverCampaign(env, {
      campaignId, subscriptions, title: title.trim(), message: message.trim(), imageUrl, actionUrl,
      actionLabel, category, audienceFilter, adminId: context.admin?.id || 'admin', now
    });

    return successResponse({
      success: true,
      campaignId,
      status: dispatchResult.failedCount === 0 ? 'completed' : 'partially_failed',
      targetCount: dispatchResult.targetCount,
      sentCount: dispatchResult.sentCount,
      failedCount: dispatchResult.failedCount,
      deactivatedTokens: dispatchResult.deactivatedTokens
    });
  } catch (err) {
    console.error('Admin Broadcast Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to dispatch broadcast campaign', 500);
  }
}

/**
 * 7. List Admin Broadcast Campaigns
 * GET /api/notifications/admin/campaigns
 */
export async function handleAdminGetCampaigns(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    await dispatchDueCampaigns(env).catch((e) => console.warn('Scheduled campaign sweep skipped:', e?.message));
    const url = new URL(request.url);
    const page = parseInt(url.searchParams.get('page')) || 1;
    const limit = parseInt(url.searchParams.get('limit')) || 20;

    const countRes = await env.DB.prepare(`SELECT COUNT(*) as total FROM push_campaigns`).first();
    const total = countRes?.total || 0;

    const results = await env.DB.prepare(`
      SELECT * FROM push_campaigns
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `).bind(limit, (page - 1) * limit).all();

    return successResponse({
      campaigns: results.results || [],
      total,
      page,
      totalPages: Math.ceil(total / limit)
    });
  } catch (err) {
    console.error('Get Campaigns Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve notification campaigns', 500);
  }
}

/**
 * 8. Get Single Campaign Detail with Delivery Breakdown
 * GET /api/notifications/admin/campaigns/:id
 */
export async function handleAdminGetCampaignById(request, env, context, id) {
  try {
    await ensurePushTables(env.DB);
    const campaign = await env.DB.prepare(`SELECT * FROM push_campaigns WHERE id = ?`).bind(id).first();
    if (!campaign) return errorResponse('NOT_FOUND', 'Campaign not found', 404);

    const logs = await env.DB.prepare(`
      SELECT status, COUNT(*) as count 
      FROM push_delivery_logs 
      WHERE campaign_id = ? 
      GROUP BY status
    `).bind(id).all();

    return successResponse({
      campaign,
      breakdown: logs.results || []
    });
  } catch (err) {
    console.error('Get Campaign Detail Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve campaign details', 500);
  }
}

/**
 * 9. Send Transactional Notification to a Specific Student
 * Used internally by Food & Printing order lifecycles
 */
export async function sendTransactionalPushToStudent(env, {
  studentId,
  title,
  body,
  imageUrl,
  actionUrl,
  category = 'order_updates',
  data = {}
}) {
  if (!studentId) return { sent: 0, failed: 0 };
  try {
    await ensurePushTables(env.DB);

    const subRows = await env.DB.prepare(`
      SELECT id, student_id, fcm_token, preferences_json 
      FROM push_subscriptions 
      WHERE student_id = ? AND is_active = 1
    `).bind(studentId).all();

    const activeSubs = (subRows.results || []).filter((sub) => {
      if (!sub.preferences_json) return true;
      try {
        const prefs = JSON.parse(sub.preferences_json);
        if (category === 'order_updates' && prefs.order_updates === false) return false;
        if (category === 'food' && prefs.food_announcements === false) return false;
        if (category === 'promotions' && prefs.promotions === false) return false;
      } catch {}
      return true;
    });

    if (activeSubs.length === 0) return { sent: 0, failed: 0 };

    return await broadcastToSubscriptions(env, {
      campaignId: null,
      subscriptions: activeSubs,
      title,
      message: body,
      imageUrl,
      actionUrl,
      data: {
        category,
        studentId,
        ...data
      }
    });
  } catch (err) {
    console.error('[Transactional Push Error]:', err);
    return { sent: 0, failed: 0 };
  }
}
