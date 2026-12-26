/**
 * Unified Notification Service for BLINTZY Campus
 * Manages in-app notifications (notifications + notification_recipients)
 * and dispatches Web Push / FCM notifications with idempotency.
 */

export async function sendUnifiedNotification(env, {
  studentId,
  title,
  body,
  category = 'order_updates', // 'food', 'printing', 'order_updates', 'announcements', 'promotions'
  icon = 'Bell',
  actionLabel = 'View Order',
  actionUrl = '/app',
  dedupeKey = null,
  relatedOrderId = null,
  relatedRefundId = null,
  data = {}
}) {
  if (!studentId || !title || !body) return { success: false, reason: 'MISSING_PARAMS' };

  const now = Date.now();
  const notificationId = `notif_${crypto.randomUUID().replace(/-/g, '')}`;
  const recipientId = `nr_${crypto.randomUUID().replace(/-/g, '')}`;

  // 1. Idempotency / Deduplication check
  if (dedupeKey) {
    try {
      const existing = await env.DB.prepare(`
        SELECT id FROM notifications 
        WHERE dedupe_key = ? AND (student_id = ? OR student_id IS NULL)
      `).bind(dedupeKey, studentId).first();
      if (existing) {
        return { success: true, deduped: true, id: existing.id };
      }
    } catch (e) {
      // Column may not exist or DB warning; continue
    }
  }

  // 2. Insert into notifications table
  try {
    await env.DB.prepare(`
      INSERT INTO notifications (
        id, student_id, type, title, message, category, icon, 
        action_label, action_url, audience_type, created_by, status, 
        sent_at, created_at, updated_at, related_order_id, related_refund_id, dedupe_key, is_read
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, 
        ?, ?, ?, ?, ?, 
        ?, ?, ?, ?, ?, ?, 0
      )
    `).bind(
      notificationId,
      studentId,
      category,
      title,
      body,
      category,
      icon,
      actionLabel,
      actionUrl,
      'individual',
      'system',
      'sent',
      now,
      now,
      now,
      relatedOrderId,
      relatedRefundId,
      dedupeKey
    ).run();
  } catch (err) {
    // Fallback if some schema column differs
    try {
      await env.DB.prepare(`
        INSERT INTO notifications (id, student_id, type, title, message, dedupe_key, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(notificationId, studentId, category, title, body, dedupeKey, now).run();
    } catch (fallbackErr) {
      console.error('[UnifiedNotification] Notification insert error:', fallbackErr.message);
    }
  }

  // 3. Insert into notification_recipients table
  try {
    await env.DB.prepare(`
      INSERT INTO notification_recipients (
        id, notification_id, user_id, delivery_status, delivered_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'delivered', ?, ?, ?)
    `).bind(recipientId, notificationId, studentId, now, now, now).run();
  } catch (err) {
    console.warn('[UnifiedNotification] Recipient insert warning:', err.message);
  }

  // 4. Dispatch Push Notification via FCM
  let pushResult = { sent: 0, failed: 0 };
  try {
    const { sendTransactionalPushToStudent } = await import('../routes/pushNotifications.js');
    pushResult = await sendTransactionalPushToStudent(env, {
      studentId,
      title,
      body,
      actionUrl,
      category,
      data: {
        notificationId,
        actionUrl,
        category,
        relatedOrderId,
        ...data
      }
    });
  } catch (pushErr) {
    console.warn('[UnifiedNotification] Push dispatch warning:', pushErr.message);
  }

  return {
    success: true,
    notificationId,
    pushResult
  };
}

// A notification can have several helper rows for one student (recipient rows, a separate reads row, the
// notification's own read_at). It counts as READ if ANY of them says so. Joining those tables and grouping
// let the list and the unread badge disagree (list showed "read", badge kept counting) - so read-state is
// always computed per notification with sub-queries, in one place, for the list, the filter, the badge and "read all".
function notifScope(studentId) {
  const readExpr = `COALESCE(
      (SELECT MAX(r.read_at) FROM notification_recipients r WHERE r.notification_id = n.id AND r.user_id = ?),
      (SELECT MAX(d.read_at) FROM notification_reads d WHERE d.notification_id = n.id AND d.user_id = ?),
      n.read_at)`;
  const visible = `(n.student_id = ? OR (n.audience_type = 'broadcast' AND n.status = 'sent')
      OR EXISTS (SELECT 1 FROM notification_recipients v WHERE v.notification_id = n.id AND v.user_id = ?))`;
  return { readExpr, visible, readBinds: [studentId, studentId], visBinds: [studentId, studentId] };
}

export async function getUnifiedNotifications(db, { studentId, page = 1, limit = 25, filter = 'all', category = 'all' }) {
  await ensureReadsTable(db);
  const offset = (page - 1) * limit;
  const { readExpr, visible, readBinds, visBinds } = notifScope(studentId);

  let where = `WHERE ${visible}`;
  const whereBinds = [...visBinds];
  if (filter === 'unread') { where += ` AND ${readExpr} IS NULL`; whereBinds.push(...readBinds); }
  if (category !== 'all') { where += ` AND (n.category = ? OR n.type = ?)`; whereBinds.push(category, category); }

  const totalRes = await db.prepare(`SELECT COUNT(*) as total FROM notifications n ${where}`).bind(...whereBinds).first();
  const total = totalRes ? totalRes.total : 0;

  const results = await db.prepare(`
    SELECT n.id, n.title, n.message,
      COALESCE(n.category, n.type, 'general') as category,
      COALESCE(n.icon, 'Bell') as icon,
      n.action_label, n.action_url, n.related_order_id,
      ${readExpr} as read_at,
      COALESCE((SELECT MIN(r.created_at) FROM notification_recipients r WHERE r.notification_id = n.id AND r.user_id = ?), n.created_at) as created_at
    FROM notifications n ${where}
    ORDER BY n.created_at DESC
    LIMIT ? OFFSET ?
  `).bind(...readBinds, studentId, ...whereBinds, limit, offset).all();

  return {
    notifications: results.results || [],
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit)
  };
}

export async function getUnreadNotificationCount(db, studentId) {
  try {
    await ensureReadsTable(db);
    const { readExpr, visible, readBinds, visBinds } = notifScope(studentId);
    const result = await db.prepare(`SELECT COUNT(*) as count FROM notifications n WHERE ${visible} AND ${readExpr} IS NULL`).bind(...visBinds, ...readBinds).first();
    return result ? (result.count || 0) : 0;
  } catch (err) {
    console.error('getUnreadNotificationCount error:', err);
    return 0;
  }
}

// Read-state that does not depend on a students row (notification_recipients has a FK to students,
// so users who have not completed their profile yet could never persist a read).
let readsTableReady = false;
async function ensureReadsTable(db) {
  if (readsTableReady) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS notification_reads (
    notification_id TEXT NOT NULL, user_id TEXT NOT NULL, read_at INTEGER NOT NULL,
    PRIMARY KEY (notification_id, user_id)
  )`).run();
  readsTableReady = true;
}

async function recordRead(db, userId, notificationId, now) {
  await ensureReadsTable(db);
  await db.prepare(`INSERT INTO notification_reads (notification_id, user_id, read_at) VALUES (?, ?, ?)
    ON CONFLICT(notification_id, user_id) DO UPDATE SET read_at = excluded.read_at`)
    .bind(notificationId, userId, now).run();
}

export async function markNotificationRead(db, { studentId, notificationId }) {
  const now = Date.now();
  await recordRead(db, studentId, notificationId, now);
  try {
    await db.prepare(`
      INSERT INTO notification_recipients (
        id, notification_id, user_id, delivery_status, delivered_at, read_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'delivered', ?, ?, ?, ?)
      ON CONFLICT(notification_id, user_id) DO UPDATE SET read_at = excluded.read_at, updated_at = excluded.updated_at
    `).bind(`nr_${crypto.randomUUID().replace(/-/g, '')}`, notificationId, studentId, now, now, now, now).run();
  } catch (nrErr) {
    // If table doesn't support UPSERT, fallback to check-then-update-or-insert
    const existing = await db.prepare(`
      SELECT id FROM notification_recipients WHERE notification_id = ? AND user_id = ? LIMIT 1
    `).bind(notificationId, studentId).first().catch(() => null);
    if (existing?.id) {
      await db.prepare(`
        UPDATE notification_recipients SET read_at = ?, updated_at = ?
        WHERE id = ?
      `).bind(now, now, existing.id).run();
    } else {
      await db.prepare(`
        INSERT INTO notification_recipients (
          id, notification_id, user_id, delivery_status, delivered_at, read_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'delivered', ?, ?, ?, ?)
      `).bind(`nr_${crypto.randomUUID().replace(/-/g, '')}`, notificationId, studentId, now, now, now, now).run().catch(() => {});
    }
  }

  await db.prepare(`
    UPDATE notifications SET read_at = ?, is_read = 1, updated_at = ?
    WHERE id = ? AND student_id = ? AND read_at IS NULL
  `).bind(now, now, notificationId, studentId).run();

  return { success: true };
}

export async function markAllNotificationsRead(db, studentId) {
  const now = Date.now();
  await ensureReadsTable(db);
  // Three statements no matter how many notifications there are. (The old version did several queries PER
  // notification: on a real database that is slow and runs into the per-request query limit, which left
  // part of the inbox unread even though "Mark all read" looked successful.)
  const { readExpr, visible, readBinds, visBinds } = notifScope(studentId);
  await db.prepare(`
    INSERT INTO notification_reads (notification_id, user_id, read_at)
    SELECT n.id, ?, ? FROM notifications n WHERE ${visible} AND ${readExpr} IS NULL
    ON CONFLICT(notification_id, user_id) DO UPDATE SET read_at = excluded.read_at
  `).bind(studentId, now, ...visBinds, ...readBinds).run();
  await db.prepare(`UPDATE notification_recipients SET read_at = ?, updated_at = ? WHERE user_id = ? AND read_at IS NULL`).bind(now, now, studentId).run().catch(() => {});
  await db.prepare(`UPDATE notifications SET read_at = ?, is_read = 1, updated_at = ? WHERE student_id = ? AND read_at IS NULL`).bind(now, now, studentId).run().catch(() => {});
  return { success: true };
}
