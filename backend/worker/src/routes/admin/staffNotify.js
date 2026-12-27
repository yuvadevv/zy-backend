// "Notify students" tool for Food owners, counter staff and KREYA organisers.
//  - Food owner / super admin : everyone, campus-food customers, KREYA customers, or one counter's customers
//  - Counter staff (foodvendor:<id>) : only customers of THEIR counter(s)
//  - KREYA staff ('kreya' permission) : only KREYA'27 customers
import { successResponse, errorResponse } from '../../utils/response.js';
import { getFoodVendorScope } from '../../middleware/adminAuth.js';
import { ensurePushTables, buildAudienceQuery, deliverCampaign } from '../pushNotifications.js';
import { hit } from '../../utils/rateLimit.js';

function capabilities(admin) {
  const perms = admin.permissions || [];
  const isSuper = admin.role === 'super_admin';
  const vendorScope = getFoodVendorScope(admin); // null = not counter-limited
  const hasFood = isSuper || perms.includes('food') || perms.some((p) => String(p).startsWith('food.'));
  const hasKreya = isSuper || perms.includes('kreya');
  return {
    all: isSuper || (hasFood && !vendorScope),
    campus: isSuper || (hasFood && !vendorScope),
    kreya: hasKreya || (isSuper),
    counter: hasFood || hasKreya,
    vendorScope,
    isSuper,
    hasFood,
    hasKreya,
  };
}

/** Turns the request into a safe audience filter, or an error string. */
async function resolveFilter(env, admin, scope, vendorId) {
  const caps = capabilities(admin);
  if (!caps.hasFood && !caps.hasKreya) return { error: 'You do not have access to notifications', status: 403 };
  if (scope === 'all') return caps.all ? { filter: {} } : { error: 'Only the food owner can notify everyone', status: 403 };
  if (scope === 'campus') return caps.campus ? { filter: { foodScope: 'campus' } } : { error: 'Not allowed for your account', status: 403 };
  if (scope === 'kreya') return caps.kreya ? { filter: { foodScope: 'kreya' } } : { error: 'Not allowed for your account', status: 403 };
  if (scope === 'counter') {
    let ids = vendorId ? [String(vendorId)] : [];
    if (caps.vendorScope) {
      if (!ids.length) ids = caps.vendorScope;
      if (!ids.every((id) => caps.vendorScope.includes(id))) return { error: 'That counter is not yours', status: 403 };
    }
    if (!ids.length) return { error: 'Choose a counter', status: 400 };
    // A KREYA-only organiser may only reach KREYA stalls
    if (!caps.hasFood || (!caps.isSuper && caps.hasKreya && !caps.hasFood)) {
      const ph = ids.map(() => '?').join(',');
      const rows = (await env.DB.prepare(`SELECT id FROM food_vendors WHERE id IN (${ph}) AND event_scope = 'kreya27'`).bind(...ids).all()).results || [];
      if (rows.length !== ids.length) return { error: 'That counter is not a fest stall', status: 403 };
    }
    const found = (await env.DB.prepare(`SELECT id FROM food_vendors WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || [];
    if (found.length !== ids.length) return { error: 'Counter not found', status: 404 };
    return { filter: { foodScope: 'counter', vendorIds: ids } };
  }
  return { error: 'Unknown audience', status: 400 };
}

async function countAudience(env, filter) {
  const { whereClauses, params } = buildAudienceQuery(filter);
  const push = await env.DB.prepare(`
    SELECT COUNT(DISTINCT ps.student_id) AS students, COUNT(DISTINCT ps.fcm_token) AS devices
    FROM push_subscriptions ps LEFT JOIN students s ON ps.student_id = s.id
    WHERE ${whereClauses.join(' AND ')}`).bind(...params).first();
  // everyone who belongs to this audience (with or without phone alerts), so staff can see how many they are NOT reaching
  const fakePs = buildAudienceQuery({ ...filter });
  const where = fakePs.whereClauses.filter((w) => w !== 'ps.is_active = 1').map((w) => w.replace(/ps\.student_id/g, 's.id'));
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM students s WHERE s.account_status = 'active'${where.length ? ' AND ' + where.join(' AND ') : ''}`).bind(...fakePs.params).first();
  return { enabledStudents: push?.students || 0, enabledDevices: push?.devices || 0, audienceSize: total?.n || 0 };
}

/** GET /api/admin/staff-notify/audience?scope=all|campus|kreya|counter&vendorId= */
export async function handleStaffNotifyAudience(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const url = new URL(request.url);
    const r = await resolveFilter(env, context.admin, url.searchParams.get('scope') || 'all', url.searchParams.get('vendorId'));
    if (r.error) return errorResponse(r.status === 403 ? 'FORBIDDEN' : 'BAD_REQUEST', r.error, r.status);
    const counts = await countAudience(env, r.filter);
    return successResponse({ ...counts, notEnabled: Math.max(0, counts.audienceSize - counts.enabledStudents) });
  } catch (e) {
    console.error('staff-notify audience:', e?.message);
    return errorResponse('SERVER_ERROR', 'Could not count the audience', 500);
  }
}

/** GET /api/admin/staff-notify/options : which audiences this account may use + counters to pick */
export async function handleStaffNotifyOptions(request, env, context) {
  try {
    const caps = capabilities(context.admin);
    if (!caps.hasFood && !caps.hasKreya) return errorResponse('FORBIDDEN', 'You do not have access to notifications', 403);
    let vendors = (await env.DB.prepare(`SELECT id, name, event_scope FROM food_vendors WHERE COALESCE(status,'active') != 'archived' ORDER BY name ASC`).all()).results || [];
    if (caps.vendorScope) vendors = vendors.filter((v) => caps.vendorScope.includes(v.id));
    else if (!caps.hasFood) vendors = vendors.filter((v) => v.event_scope === 'kreya27');
    return successResponse({
      scopes: { all: caps.all, campus: caps.campus, kreya: caps.kreya, counter: caps.counter },
      vendors: vendors.map((v) => ({ id: v.id, name: v.name, isFest: v.event_scope === 'kreya27' })),
    });
  } catch (e) {
    return errorResponse('SERVER_ERROR', 'Could not load options', 500);
  }
}

/** POST /api/admin/staff-notify/send { scope, vendorId?, title, message, actionUrl? } */
export async function handleStaffNotifySend(request, env, context) {
  try {
    await ensurePushTables(env.DB);
    const adminId = context.admin?.id || 'admin';
    const rl = hit(`staffnotify:${adminId}`, 6, 60 * 60 * 1000);
    if (!rl.ok) return errorResponse('RATE_LIMITED', 'You have sent a lot of notifications. Please wait a while before sending more.', 429);

    const body = await request.json().catch(() => ({}));
    const title = String(body.title || '').trim();
    const message = String(body.message || '').trim();
    if (!title || !message) return errorResponse('BAD_REQUEST', 'Write a title and a message', 400);
    if (title.length > 80) return errorResponse('BAD_REQUEST', 'Title must be 80 characters or fewer', 400);
    if (message.length > 300) return errorResponse('BAD_REQUEST', 'Message must be 300 characters or fewer', 400);
    let actionUrl = String(body.actionUrl || '/app/campus-food');
    if (!actionUrl.startsWith('/') || actionUrl.startsWith('//')) return errorResponse('BAD_REQUEST', 'Link must be a page inside the app', 400);

    const r = await resolveFilter(env, context.admin, body.scope || 'all', body.vendorId);
    if (r.error) return errorResponse(r.status === 403 ? 'FORBIDDEN' : 'BAD_REQUEST', r.error, r.status);
    const filter = r.filter;

    const { whereClauses, params } = buildAudienceQuery(filter);
    whereClauses.push(`(ps.preferences_json IS NULL OR ps.preferences_json NOT LIKE '%"food_announcements":false%')`);
    const subs = (await env.DB.prepare(`SELECT ps.id, ps.student_id, ps.fcm_token FROM push_subscriptions ps LEFT JOIN students s ON ps.student_id = s.id WHERE ${whereClauses.join(' AND ')}`).bind(...params).all()).results || [];

    const now = Date.now();
    const campaignId = `camp_${now}_${Math.random().toString(36).substring(2, 9)}`;
    await env.DB.prepare(`
      INSERT INTO push_campaigns (id, title, message, action_url, action_label, category, audience_filter_json, status, target_count, sent_count, failed_count, created_by, started_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'Open', 'food', ?, 'sending', ?, 0, 0, ?, ?, ?, ?)
    `).bind(campaignId, title, message, actionUrl, JSON.stringify(filter), subs.length, adminId, now, now, now).run();

    const out = await deliverCampaign(env, {
      campaignId, subscriptions: subs, title, message, imageUrl: null, actionUrl, actionLabel: 'Open',
      category: 'food', audienceFilter: filter, adminId, now,
    });
    return successResponse({ campaignId, targetCount: out.targetCount, sentCount: out.sentCount, failedCount: out.failedCount });
  } catch (e) {
    console.error('staff-notify send:', e?.message);
    return errorResponse('SERVER_ERROR', 'Could not send the notification', 500);
  }
}
