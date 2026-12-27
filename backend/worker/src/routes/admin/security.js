import { successResponse, errorResponse } from '../../utils/response.js';
import { getDeviceLimit, invalidateDeviceLimit, listSuspiciousDevices } from '../../middleware/deviceGuard.js';

/** GET /api/admin/security/device-limit : the limit plus phones that already have several accounts */
export async function handleGetDeviceLimit(request, env) {
  try {
    return successResponse({ limit: await getDeviceLimit(env), min: 2, max: 50, devices: await listSuspiciousDevices(env, 2) }, 200);
  } catch (err) {
    console.error('Get device limit failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load security settings', 500);
  }
}

/** PUT /api/admin/security/device-limit  { limit } */
export async function handleSetDeviceLimit(request, env, context) {
  try {
    const body = await request.json().catch(() => ({}));
    const n = Number(body.limit);
    if (!Number.isInteger(n) || n < 2 || n > 50) return errorResponse('BAD_REQUEST', 'Limit must be a whole number from 2 to 50', 400);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO platform_settings (setting_key, setting_value, updated_at, updated_by) VALUES ('device_account_limit', ?, ?, ?)
        ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).bind(JSON.stringify(n), now, context.admin.id),
      env.DB.prepare(`
        INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, after_value, created_at)
        VALUES (lower(hex(randomblob(16))), ?, ?, 'UPDATE', 'platform_setting', 'device_account_limit', ?, ?)
      `).bind(context.admin.id, context.admin.role, JSON.stringify(n), now),
    ]);
    invalidateDeviceLimit();
    return successResponse({ limit: n }, 200);
  } catch (err) {
    console.error('Set device limit failed:', err);
    return errorResponse('SERVER_ERROR', 'Failed to save the limit', 500);
  }
}
