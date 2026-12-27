// Stops one phone from creating account after account (fake e-mails, random roll numbers).
//
// The student app sends a random, long-lived X-Device-Id with every request. For each signed-in
// student we remember which device(s) they use. An account counts as "created on this device"
// when it was brand new (made in the last 30 minutes) the first time we saw it there. When a
// device reaches DEVICE_ACCOUNT_LIMIT (default 5) newly created accounts, every one of those
// accounts is blocked. An admin who sets an account back to Active clears it for good.
//
// Limits: a person who clears browser data / uses another phone gets a new device id. This slows
// abuse down, it does not make it impossible.

const LIMIT_DEFAULT = 5;
const FRESH_MS = 30 * 60 * 1000;
const CACHE_MS = 20 * 1000;

const LIMIT_KEY = 'device_account_limit';
let limitCache = { t: 0, v: null };
let ready = false;
const statusCache = new Map(); // userId -> { t, blocked }
const seen = new Set(); // "userId|deviceId" already recorded by this instance

export function cleanDeviceId(raw) {
  const v = String(raw || '').trim();
  return /^[A-Za-z0-9_-]{16,80}$/.test(v) ? v : null;
}

async function ensureTables(db) {
  if (ready) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS device_accounts (
    device_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    is_new INTEGER NOT NULL DEFAULT 0,
    cleared INTEGER NOT NULL DEFAULT 0,
    flagged INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER NOT NULL,
    PRIMARY KEY (device_id, student_id)
  )`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_device_accounts_student ON device_accounts(student_id)').run();
  ready = true;
}

/** The limit the admin set in the panel (platform_settings), else DEVICE_ACCOUNT_LIMIT, else 5. Always 2..50. */
export async function getDeviceLimit(env) {
  if (limitCache.v !== null && Date.now() - limitCache.t < 30000) return limitCache.v;
  let v = parseInt(env.DEVICE_ACCOUNT_LIMIT, 10) || LIMIT_DEFAULT;
  try {
    const row = await env.DB.prepare('SELECT setting_value FROM platform_settings WHERE setting_key = ?').bind(LIMIT_KEY).first();
    if (row) { const n = parseInt(JSON.parse(row.setting_value), 10); if (Number.isFinite(n)) v = n; }
  } catch { /* no table / bad value: keep the default */ }
  v = Math.min(50, Math.max(2, v));
  limitCache = { t: Date.now(), v };
  return v;
}
export function invalidateDeviceLimit() { limitCache = { t: 0, v: null }; }

/** Returns { blocked: boolean }. Never throws: a guard failure must not lock real students out. */
export async function checkStudentAccess(env, userId, deviceRaw) {
  const db = env.DB;
  if (!db) return { blocked: false };
  try {
    const cached = statusCache.get(userId);
    const deviceId = cleanDeviceId(deviceRaw);
    const key = deviceId ? `${userId}|${deviceId}` : null;
    if (cached && Date.now() - cached.t < CACHE_MS && (!key || seen.has(key))) {
      return { blocked: cached.blocked };
    }

    await ensureTables(db);
    const row = await db.prepare('SELECT account_status, created_at FROM students WHERE id = ?').bind(userId).first();
    if (!row) return { blocked: false };
    if (row.account_status === 'blocked') {
      statusCache.set(userId, { t: Date.now(), blocked: true });
      return { blocked: true };
    }

    let blocked = false;
    if (deviceId) {
      const now = Date.now();
      const known = await db.prepare('SELECT 1 AS x FROM device_accounts WHERE device_id = ? AND student_id = ?').bind(deviceId, userId).first();
      if (!known) {
        const created = Number(row.created_at) || 0;
        const isNew = created && now - created < FRESH_MS ? 1 : 0;
        await db.prepare('INSERT OR IGNORE INTO device_accounts (device_id, student_id, is_new, first_seen) VALUES (?, ?, ?, ?)')
          .bind(deviceId, userId, isNew, now).run();
      }
      const limit = await getDeviceLimit(env);
      const cnt = await db.prepare('SELECT COUNT(*) AS n FROM device_accounts WHERE device_id = ? AND is_new = 1 AND cleared = 0').bind(deviceId).first();
      if ((cnt?.n || 0) >= limit) {
        const bad = await db.prepare('SELECT student_id FROM device_accounts WHERE device_id = ? AND is_new = 1 AND cleared = 0').bind(deviceId).all();
        const ids = (bad.results || []).map((r) => r.student_id);
        for (const id of ids) {
          await db.prepare("UPDATE students SET account_status = 'blocked', updated_at = ? WHERE id = ?").bind(now, id).run();
          statusCache.set(id, { t: now, blocked: true });
        }
        await db.prepare('UPDATE device_accounts SET flagged = 1 WHERE device_id = ?').bind(deviceId).run();
        console.warn(`[device-guard] device ${deviceId.slice(0, 8)}… reached ${ids.length} new accounts, blocked them`);
        blocked = ids.includes(userId);
      }
      seen.add(key);
    }
    statusCache.set(userId, { t: Date.now(), blocked });
    return { blocked };
  } catch (err) {
    console.error('device guard error:', err.message);
    return { blocked: false };
  }
}

/** Call when an admin sets a student back to Active: the device rule must not re-block them. */
export async function clearDeviceFlags(env, userId) {
  statusCache.delete(userId);
  try {
    await ensureTables(env.DB);
    await env.DB.prepare('UPDATE device_accounts SET cleared = 1 WHERE student_id = ?').bind(userId).run();
  } catch (err) {
    console.error('clearDeviceFlags error:', err.message);
  }
}

export function forgetStudentStatus(userId) { statusCache.delete(userId); }

/** Devices with several accounts, for the admin list. */
export async function listSuspiciousDevices(env, minAccounts = 2) {
  await ensureTables(env.DB);
  const { results } = await env.DB.prepare(`
    SELECT d.device_id, COUNT(*) AS accounts, SUM(d.is_new) AS new_accounts, MAX(d.flagged) AS flagged,
           GROUP_CONCAT(s.email || ' [' || s.account_status || ']', ' | ') AS students
    FROM device_accounts d LEFT JOIN students s ON s.id = d.student_id
    GROUP BY d.device_id HAVING COUNT(*) >= ?
    ORDER BY flagged DESC, accounts DESC LIMIT 100
  `).bind(minAccounts).all();
  return (results || []).map((r) => ({ ...r, device_id: r.device_id.slice(0, 8) + '…' }));
}
