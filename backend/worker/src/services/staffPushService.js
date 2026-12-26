// Phone/browser push for stall & counter staff (admin accounts), so a new order buzzes their phone.
import { sendFcmNotification } from './fcmService.js';

let ready = null;
export function ensureStaffPushTable(db) {
  if (!ready) {
    ready = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS staff_push_tokens (
        id TEXT PRIMARY KEY, admin_id TEXT NOT NULL, fcm_token TEXT NOT NULL, device_info TEXT,
        is_active INTEGER DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(admin_id, fcm_token))`).run();
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_staff_push_admin ON staff_push_tokens(admin_id)').run();
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

export async function registerStaffToken(env, adminId, token, deviceInfo) {
  const t = String(token || '').trim();
  if (!adminId || t.length < 20) throw new Error('Invalid push token');
  await ensureStaffPushTable(env.DB);
  const now = Date.now();
  // A shared phone belongs to whoever signed in last
  await env.DB.prepare('UPDATE staff_push_tokens SET is_active = 0, updated_at = ? WHERE fcm_token = ? AND admin_id != ?').bind(now, t, adminId).run();
  await env.DB.prepare(`INSERT INTO staff_push_tokens (id, admin_id, fcm_token, device_info, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?) ON CONFLICT(admin_id, fcm_token) DO UPDATE SET is_active = 1, updated_at = excluded.updated_at, device_info = excluded.device_info`)
    .bind(`sp_${now}_${Math.random().toString(36).slice(2, 8)}`, adminId, t, deviceInfo ? String(deviceInfo).slice(0, 200) : null, now, now).run();
}

export async function unregisterStaffToken(env, adminId, token) {
  await ensureStaffPushTable(env.DB);
  await env.DB.prepare('UPDATE staff_push_tokens SET is_active = 0, updated_at = ? WHERE admin_id = ? AND fcm_token = ?').bind(Date.now(), adminId, String(token || '')).run();
}

/** Push to every active staff account scoped to this vendor (permission `foodvendor:<id>`). Never throws. */
export async function notifyVendorStaff(env, vendorId, { title, body, url = '/admin/counter', tag }) {
  if (!vendorId) return { sent: 0 };
  try {
    await ensureStaffPushTable(env.DB);
    const rows = await env.DB.prepare(`
      SELECT t.id, t.fcm_token FROM staff_push_tokens t
      JOIN admin_users a ON a.id = t.admin_id
      WHERE t.is_active = 1 AND a.status = 'active' AND a.permissions LIKE ?`).bind(`%"foodvendor:${String(vendorId).replace(/[%"\\]/g, '')}"%`).all();
    let sent = 0;
    for (const r of rows.results || []) {
      const res = await sendFcmNotification(env, { token: r.fcm_token, title, body, actionUrl: url, tag, data: { url, type: 'staff_order', vendorId } });
      if (res?.success) sent++;
      else if (res?.shouldDeactivate) await env.DB.prepare('UPDATE staff_push_tokens SET is_active = 0 WHERE id = ?').bind(r.id).run();
    }
    return { sent };
  } catch (e) {
    console.warn('[Staff Push] failed:', e?.message);
    return { sent: 0 };
  }
}

/** One push per vendor for a set of newly-paid / newly-placed orders. */
export function notifyStaffOfNewOrders(env, orders) {
  const byVendor = new Map();
  for (const o of orders || []) {
    const v = o.vendorId || o.vendor_id; if (!v) continue;
    byVendor.set(v, [...(byVendor.get(v) || []), o]);
  }
  for (const [vendorId, list] of byVendor) {
    const toks = list.map((o) => o.tokenNumber || o.token_number).filter(Boolean).join(', ');
    notifyVendorStaff(env, vendorId, {
      title: 'New order 🛎️', body: toks ? `Token ${toks} · ${list.length} new ${list.length > 1 ? 'orders' : 'order'}` : `${list.length} new order`,
      tag: `neworder_${vendorId}`,
    }).catch(() => {});
  }
}
