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

export async function getUnifiedNotifications(db, { studentId, page = 1, limit = 25, filter = 'all', category = 'all' }) {
  await ensureReadsTable(db);
  const offset = (page - 1) * limit;

  let baseQuery = `
    FROM notifications n
    LEFT JOIN notification_recipients nr ON nr.notification_id = n.id AND nr.user_id = ?
    LEFT JOIN notification_reads nrd ON nrd.notification_id = n.id AND nrd.user_id = ?
    WHERE (nr.user_id = ? OR n.student_id = ? OR (n.audience_type = 'broadcast' AND n.status = 'sent'))
  `;
  const countParams = [studentId, studentId, studentId, studentId];
  const queryParams = [studentId, studentId, studentId, studentId];

  if (filter === 'unread') {
    baseQuery += ` AND (COALESCE(nr.read_at, nrd.read_at, n.read_at) IS NULL)`;
  }
  if (category !== 'all') {
    baseQuery += ` AND (n.category = ? OR n.type = ?)`;
    countParams.push(category, category);
    queryParams.push(category, category);
  }

  const countQuery = `SELECT COUNT(DISTINCT n.id) as total ${baseQuery}`;
  const totalRes = await db.prepare(countQuery).bind(...countParams).first();
  const total = totalRes ? totalRes.total : 0;

  const dataQuery = `
    SELECT 
      n.id,
      n.title,
      n.message,
      COALESCE(n.category, n.type, 'general') as category,
      COALESCE(n.icon, 'Bell') as icon,
      n.action_label,
      n.action_url,
      n.related_order_id,
      COALESCE(nr.read_at, nrd.read_at, n.read_at) as read_at,
      COALESCE(nr.created_at, n.created_at) as created_at
    ${baseQuery}
    GROUP BY n.id
    ORDER BY n.created_at DESC
    LIMIT ? OFFSET ?
  `;
  queryParams.push(limit, offset);

  const results = await db.prepare(dataQuery).bind(...queryParams).all();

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
    const result = await db.prepare(`
      SELECT COUNT(DISTINCT n.id) as count
      FROM notifications n
      LEFT JOIN notification_recipients nr ON nr.notification_id = n.id AND nr.user_id = ?
    LEFT JOIN notification_reads nrd ON nrd.notification_id = n.id AND nrd.user_id = ?
      WHERE (nr.user_id = ? OR n.student_id = ? OR (n.audience_type = 'broadcast' AND n.status = 'sent'))
        AND (COALESCE(nr.read_at, nrd.read_at, n.read_at) IS NULL)
    `).bind(studentId, studentId, studentId, studentId).first();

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
  try {
    const unreadNotifs = await db.prepare(`
      SELECT n.id 
      FROM notifications n
      LEFT JOIN notification_recipients nr ON nr.notification_id = n.id AND nr.user_id = ?
    LEFT JOIN notification_reads nrd ON nrd.notification_id = n.id AND nrd.user_id = ?
      WHERE (nr.user_id = ? OR n.student_id = ? OR (n.audience_type = 'broadcast' AND n.status = 'sent'))
        AND (COALESCE(nr.read_at, nrd.read_at, n.read_at) IS NULL)
    `).bind(studentId, studentId, studentId, studentId).all();

    for (const notif of (unreadNotifs.results || [])) {
      await recordRead(db, studentId, notif.id, now);
      try {
        await db.prepare(`
          INSERT INTO notification_recipients (
            id, notification_id, user_id, delivery_status, delivered_at, read_at, created_at, updated_at
          ) VALUES (?, ?, ?, 'delivered', ?, ?, ?, ?)
          ON CONFLICT(notification_id, user_id) DO UPDATE SET read_at = excluded.read_at, updated_at = excluded.updated_at
        `).bind(`nr_${crypto.randomUUID().replace(/-/g, '')}`, notif.id, studentId, now, now, now, now).run();
      } catch (nrSingleErr) {
        const existing = await db.prepare(`
          SELECT id FROM notification_recipients WHERE notification_id = ? AND user_id = ? LIMIT 1
        `).bind(notif.id, studentId).first().catch(() => null);
        if (existing?.id) {
          await db.prepare(`
            UPDATE notification_recipients SET read_at = ?, updated_at = ?
            WHERE id = ?
          `).bind(now, now, existing.id).run().catch(() => {});
        } else {
          await db.prepare(`
            INSERT INTO notification_recipients (
              id, notification_id, user_id, delivery_status, delivered_at, read_at, created_at, updated_at
            ) VALUES (?, ?, ?, 'delivered', ?, ?, ?, ?)
          `).bind(`nr_${crypto.randomUUID().replace(/-/g, '')}`, notif.id, studentId, now, now, now, now).run().catch(() => {});
        }
      }
    }
  } catch (bulkErr) {
    await db.prepare(`
      UPDATE notification_recipients SET read_at = ?, updated_at = ?
      WHERE user_id = ? AND read_at IS NULL
    `).bind(now, now, studentId).run();
  }

  await db.prepare(`
    UPDATE notifications SET read_at = ?, is_read = 1, updated_at = ?
    WHERE student_id = ? AND read_at IS NULL
  `).bind(now, now, studentId).run();

  return { success: true };
}
