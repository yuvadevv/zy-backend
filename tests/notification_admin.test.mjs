import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handlePostNotification, handleDeleteNotification } from '../backend/worker/src/routes/admin/notifications.js';
import { dispatchDueCampaigns, deliverCampaign } from '../backend/worker/src/routes/pushNotifications.js';

const raw = new DatabaseSync(':memory:');
const mk = (sql, p = []) => ({
  bind: (...a) => mk(sql, a),
  first: async () => raw.prepare(sql).get(...p) ?? null,
  all: async () => ({ results: raw.prepare(sql).all(...p) }),
  run: async () => { const r = raw.prepare(sql).run(...p); return { meta: { changes: Number(r.changes) } }; },
  _run: () => raw.prepare(sql).run(...p),
});
const db = { prepare: (sql) => mk(sql), async batch(st) { raw.exec('BEGIN'); try { for (const s of st) s._run(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } return []; } };

raw.exec(`CREATE TABLE notifications (id TEXT PRIMARY KEY, student_id TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, related_order_id TEXT, related_refund_id TEXT, dedupe_key TEXT, is_read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, read_at INTEGER, category TEXT, icon TEXT, action_label TEXT, action_url TEXT, audience_type TEXT, audience_filter_snapshot TEXT, created_by TEXT, status TEXT, sent_at INTEGER, updated_at INTEGER)`);
raw.exec(`CREATE TABLE notification_recipients (id TEXT PRIMARY KEY, notification_id TEXT NOT NULL, user_id TEXT NOT NULL, delivery_status TEXT NOT NULL, delivered_at INTEGER, read_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(notification_id, user_id))`);
raw.exec(`CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, name TEXT, email TEXT, roll_number TEXT, branch_id TEXT, study_year_id TEXT, section TEXT, account_status TEXT)`);
raw.exec(`CREATE TABLE IF NOT EXISTS audit_logs (id TEXT, actor_id TEXT, actor_role TEXT, action TEXT, entity_type TEXT, entity_id TEXT, after_value TEXT, created_at INTEGER)`);
raw.exec(`CREATE TABLE IF NOT EXISTS roles (id TEXT, name TEXT)`); raw.exec(`CREATE TABLE IF NOT EXISTS admin_user_roles (admin_id TEXT, role_id TEXT)`);
raw.exec(`CREATE TABLE IF NOT EXISTS role_permissions (role_id TEXT, permission_id TEXT)`); raw.exec(`CREATE TABLE IF NOT EXISTS permissions (id TEXT, action TEXT)`);
for (let i = 0; i < 40; i++) raw.prepare(`INSERT INTO students VALUES (?,?,?,?,?,?,?,?)`).run('s' + i, 'S' + i, `s${i}@x.com`, 'R' + i, i < 25 ? 'cse' : 'ece', 'y2', 'A', i === 39 ? 'suspended' : 'active');

const env = { DB: db };
const owner = { admin: { id: 'o', role: 'super_admin', permissions: [] } };
const counter = { admin: { id: 'c', role: 'sub_admin', permissions: ['food', 'food.orders', 'foodvendor:v1'] } };
const post = (ctx, body) => handlePostNotification({ json: async () => body }, env, ctx);
const base = { title: 'Hello', message: 'World', category: 'general', icon: 'Bell' };

test('owner can send to everyone (active students only), all get a recipient row', async () => {
  const r = await post(owner, { ...base, audience_type: 'all' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.data.recipient_count, 39);
  assert.equal(raw.prepare('select count(*) c from notification_recipients where notification_id=?').get(j.data.id).c, 39);
});

test('counter staff cannot send notifications', async () => {
  const r = await post(counter, { ...base, audience_type: 'all' });
  assert.equal(r.status, 403);
});

test('filtered audience works, and an empty filter is rejected instead of crashing', async () => {
  const ok = await (await post(owner, { ...base, audience_type: 'filtered', audience_filter: { branches: ['ece'] } })).json();
  assert.equal(ok.data.recipient_count, 14); // 15 ece students minus the suspended one
  assert.equal((await post(owner, { ...base, audience_type: 'filtered' })).status, 400);
  assert.equal((await post(owner, { ...base, audience_type: 'filtered', audience_filter: {} })).status, 400);
});

test('validation: long title, bad link, too many individuals', async () => {
  assert.equal((await post(owner, { ...base, title: 'x'.repeat(101), audience_type: 'all' })).status, 400);
  assert.equal((await post(owner, { ...base, action_url: 'javascript:alert(1)', audience_type: 'all' })).status, 400);
  const ids = Array.from({ length: 95 }, (_, i) => 's' + i);
  assert.equal((await post(owner, { ...base, audience_type: 'individual', audience_filter: { selected_users: ids } })).status, 400);
});

test('delete removes the notification and its recipient rows', async () => {
  const j = await (await post(owner, { ...base, audience_type: 'individual', audience_filter: { selected_users: ['s1', 's2'] } })).json();
  assert.equal((await handleDeleteNotification({}, env, owner, j.data.id)).status, 200);
  assert.equal(raw.prepare('select count(*) c from notification_recipients where notification_id=?').get(j.data.id).c, 0);
  assert.equal(raw.prepare('select count(*) c from notifications where id=?').get(j.data.id).c, 0);
});

test('a campaign reaches every student in the audience even without push enabled; scheduled ones are sent when due', async () => {
  raw.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (id TEXT PRIMARY KEY, student_id TEXT, fcm_token TEXT, is_active INTEGER DEFAULT 1, preferences_json TEXT)`);
  raw.exec(`CREATE TABLE IF NOT EXISTS push_campaigns (id TEXT PRIMARY KEY, title TEXT, message TEXT, image_url TEXT, action_url TEXT, action_label TEXT, category TEXT, audience_filter_json TEXT, status TEXT, target_count INTEGER, sent_count INTEGER DEFAULT 0, failed_count INTEGER DEFAULT 0, created_by TEXT, scheduled_at INTEGER, started_at INTEGER, completed_at INTEGER, created_at INTEGER, updated_at INTEGER)`);
  raw.exec(`CREATE TABLE IF NOT EXISTS push_delivery_logs (id TEXT PRIMARY KEY, campaign_id TEXT, student_id TEXT, subscription_id TEXT, status TEXT, error TEXT, created_at INTEGER)`);
  const now = Date.now();
  raw.prepare(`INSERT INTO push_campaigns (id,title,message,action_url,category,audience_filter_json,status,target_count,created_by,scheduled_at,created_at,updated_at) VALUES ('camp1','Menu out','Fresh menu','/app','general',?, 'scheduled',0,'o',?,?,?)`).run(JSON.stringify({ branchId: 'cse' }), now - 1000, now, now);
  raw.prepare(`INSERT INTO push_campaigns (id,title,message,action_url,category,audience_filter_json,status,target_count,created_by,scheduled_at,created_at,updated_at) VALUES ('camp2','Later','Later','/app','general','{}','scheduled',0,'o',?,?,?)`).run(now + 3600_000, now, now);
  const r = await dispatchDueCampaigns(env);
  assert.deepEqual(r, { due: 1, sent: 1 });
  assert.equal(raw.prepare("select count(*) c from notification_recipients where notification_id='notif_camp1'").get().c, 25);
  assert.equal(raw.prepare("select status from push_campaigns where id='camp1'").get().status, 'completed');
  assert.equal(raw.prepare("select status from push_campaigns where id='camp2'").get().status, 'scheduled');
  assert.deepEqual(await dispatchDueCampaigns(env), { due: 0, sent: 0 }); // never sent twice
});

test('route guard: counter staff are blocked from broadcast and notification pages, owner passes', async () => {
  const { requirePermission } = await import('../backend/worker/src/middleware/adminAuth.js');
  for (const p of ['notifications.manage', 'notifications.view']) {
    const denied = await requirePermission(p)({}, env, counter);
    assert.equal(denied.status, 403);
    const ok = await requirePermission(p)({}, env, owner);
    assert.ok(!(ok instanceof Response));
  }
});

test('student side: an all-students campaign is visible to every student; a targeted one only to its recipients', async () => {
  const { getUnifiedNotifications } = await import('../backend/worker/src/services/notificationService.js');
  raw.exec(`CREATE TABLE IF NOT EXISTS notification_reads (notification_id TEXT NOT NULL, user_id TEXT NOT NULL, read_at INTEGER NOT NULL, PRIMARY KEY (notification_id, user_id))`);
  const now = Date.now();
  const mkCamp = (id, filter) => raw.prepare(`INSERT INTO push_campaigns (id,title,message,action_url,category,audience_filter_json,status,target_count,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,'o',?,?)`).run(id, 'T ' + id, 'm', '/app', 'general', JSON.stringify(filter), 'sending', now, now);
  mkCamp('campAll', { mode: 'all', branchId: 'all', studyYearId: 'all', section: 'all', service: 'all' });
  mkCamp('campOne', { mode: 'selected', studentIds: ['s3'] });
  for (const id of ['campAll', 'campOne']) {
    const c = raw.prepare('select * from push_campaigns where id=?').get(id);
    await deliverCampaign(env, { campaignId: id, subscriptions: [], title: c.title, message: c.message, actionUrl: '/app', category: 'general', audienceFilter: JSON.parse(c.audience_filter_json), adminId: 'o', now });
  }
  const titles = async (sid) => (await getUnifiedNotifications(db, { studentId: sid, limit: 50 })).notifications.map((n) => n.title);
  assert.ok((await titles('s3')).includes('T campAll') && (await titles('s3')).includes('T campOne'));
  const other = await titles('s7');
  assert.ok(other.includes('T campAll'), 'everyone sees the all-students campaign');
  assert.ok(!other.includes('T campOne'), 'others must NOT see a targeted campaign');
});
