import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getUnifiedNotifications, getUnreadNotificationCount, markNotificationRead, markAllNotificationsRead } from '../backend/worker/src/services/notificationService.js';

const sql = new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE notifications (id TEXT PRIMARY KEY, student_id TEXT, type TEXT, category TEXT, title TEXT, message TEXT, icon TEXT, action_label TEXT, action_url TEXT, related_order_id TEXT, audience_type TEXT, status TEXT, read_at INTEGER, is_read INTEGER DEFAULT 0, created_at INTEGER, updated_at INTEGER);
CREATE TABLE notification_recipients (id TEXT PRIMARY KEY, notification_id TEXT, user_id TEXT, delivery_status TEXT, delivered_at INTEGER, read_at INTEGER, created_at INTEGER, updated_at INTEGER);`);
let queries = 0;
const wrap = (st, p = []) => ({ bind: (...x) => wrap(st, x), async first() { queries++; return st.get(...p) ?? null; }, async all() { queries++; return { results: st.all(...p) }; }, async run() { queries++; st.run(...p); return { success: true }; } });
const db = { prepare: (q) => wrap(sql.prepare(q)) };
const U = 'stu1';

test('list, badge and read-all always agree (even with duplicate helper rows) and read-all is bounded', async () => {
  const now = Date.now();
  for (let i = 0; i < 120; i++) {
    const broadcast = i % 3 === 0;
    sql.prepare(`INSERT INTO notifications (id,student_id,category,title,message,audience_type,status,created_at) VALUES (?,?,?,?,?,?,?,?)`).run(`n${i}`, broadcast ? null : U, 'order', `T${i}`, 'm', broadcast ? 'broadcast' : 'individual', 'sent', now - i * 1000);
    if (!broadcast) {
      // two recipient rows for the same notification: one unread, one read (this is what made list and badge disagree)
      sql.prepare(`INSERT INTO notification_recipients (id,notification_id,user_id,read_at,created_at) VALUES (?,?,?,?,?)`).run(`a${i}`, `n${i}`, U, null, now);
      if (i % 4 === 1) sql.prepare(`INSERT INTO notification_recipients (id,notification_id,user_id,read_at,created_at) VALUES (?,?,?,?,?)`).run(`b${i}`, `n${i}`, U, now, now);
    }
  }
  const unreadInList = async () => (await getUnifiedNotifications(db, { studentId: U, limit: 500 })).notifications.filter((n) => !n.read_at).length;
  const before = await getUnreadNotificationCount(db, U);
  assert.equal(before, await unreadInList(), 'badge equals unread cards');
  assert.equal((await getUnifiedNotifications(db, { studentId: U, limit: 500 })).total, 120);
  assert.equal((await getUnifiedNotifications(db, { studentId: U, limit: 500, filter: 'unread' })).total, before);

  await markNotificationRead(db, { studentId: U, notificationId: 'n0' }); // broadcast
  await markNotificationRead(db, { studentId: U, notificationId: 'n2' }); // personal with duplicate rows
  assert.equal(await getUnreadNotificationCount(db, U), before - 2);
  assert.equal(await unreadInList(), before - 2);

  queries = 0;
  await markAllNotificationsRead(db, U);
  assert.ok(queries <= 6, `read-all should use a handful of queries, used ${queries}`);
  assert.equal(await getUnreadNotificationCount(db, U), 0);
  assert.equal(await unreadInList(), 0);
  // someone else is unaffected
  assert.ok((await getUnreadNotificationCount(db, 'stu2')) > 0);
  // new notification arrives after: it is unread again
  sql.prepare(`INSERT INTO notifications (id,student_id,category,title,message,audience_type,status,created_at) VALUES ('new1',?, 'order','New','m','individual','sent',?)`).run(U, Date.now());
  assert.equal(await getUnreadNotificationCount(db, U), 1);
});
