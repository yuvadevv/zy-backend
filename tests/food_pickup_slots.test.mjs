import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { listSlotOptions, resolvePickupSelection, listAdminSlots, validateSlotInput, istTimeToday } from '../backend/worker/src/services/foodPickupSlots.js';

const raw = new DatabaseSync(':memory:');
const mk = (sql, p = []) => ({
  bind: (...a) => mk(sql, a),
  first: async () => raw.prepare(sql).get(...p) ?? null,
  all: async () => ({ results: raw.prepare(sql).all(...p) }),
  run: async () => { const r = raw.prepare(sql).run(...p); return { meta: { changes: Number(r.changes) } }; },
});
const db = { prepare: (sql) => mk(sql) };
raw.exec(`CREATE TABLE food_orders (id TEXT PRIMARY KEY, vendor_id TEXT, order_status TEXT, created_at INTEGER)`);

// "now" = today 12:00 IST
const now = istTimeToday(Date.now(), '12:00');
const add = (id, vendor, start, end, cap, active = 1) => raw.prepare(`INSERT INTO food_pickup_slots (id,vendor_id,start_time,end_time,capacity,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`).run(id, vendor, start, end, cap, active, now, now);

test('quick options and only upcoming, active slots are offered; blocked slots are hidden', async () => {
  await listSlotOptions(db, { now }); // creates table
  add('s1', null, '11:30', '11:45', null);        // already started -> hidden
  add('s2', null, '12:03', '12:15', null);        // starts in 3 min (< 5 min lead) -> hidden
  add('s3', null, '12:30', '12:45', 2);           // ok, capacity 2
  add('s4', null, '13:00', '13:15', null, 0);     // blocked -> hidden
  add('s5', 'vA', '14:00', '14:15', null);        // counter A only
  const o = await listSlotOptions(db, { vendorIds: ['vB'], now });
  assert.deepEqual(o.quick.map((q) => q.minutes), [5, 15, 30]);
  assert.deepEqual(o.slots.map((s) => s.id), ['s3']);
  assert.equal(o.slots[0].label, '12:30 PM – 12:45 PM');
  const a = await listSlotOptions(db, { vendorIds: ['vA'], now });
  assert.deepEqual(a.slots.map((s) => s.id), ['s3', 's5']);
});

test('capacity: a full slot is rejected, cancelled orders free the place', async () => {
  raw.prepare(`INSERT INTO food_orders (id,vendor_id,order_status,created_at,pickup_slot_id) VALUES ('o1','vB','confirmed',?,'s3')`).run(now);
  raw.prepare(`INSERT INTO food_orders (id,vendor_id,order_status,created_at,pickup_slot_id) VALUES ('o2','vB','confirmed',?,'s3')`).run(now);
  const full = await resolvePickupSelection(db, { type: 'slot', slotId: 's3' }, { vendorIds: ['vB'], now });
  assert.equal(full.code, 'SLOT_FULL');
  raw.prepare(`UPDATE food_orders SET order_status='cancelled' WHERE id='o2'`).run();
  const ok = await resolvePickupSelection(db, { type: 'slot', slotId: 's3' }, { vendorIds: ['vB'], now });
  assert.equal(ok.error, undefined);
  assert.equal(ok.slotId, 's3');
  assert.equal(ok.pickupAt, istTimeToday(now, '12:30'));
});

test('selection rules: quick minutes, blocked / started / wrong-counter slots', async () => {
  const q = await resolvePickupSelection(db, { type: 'quick', minutes: 15 }, { vendorIds: ['vB'], now });
  assert.equal(q.pickupAt, now + 15 * 60000);
  assert.match(q.label, /^In 15 min · 12:15 PM$/);
  assert.equal((await resolvePickupSelection(db, { type: 'quick', minutes: 7 }, { vendorIds: ['vB'], now })).status, 400);
  assert.equal((await resolvePickupSelection(db, { type: 'slot', slotId: 's4' }, { vendorIds: ['vB'], now })).code, 'SLOT_UNAVAILABLE'); // blocked
  assert.equal((await resolvePickupSelection(db, { type: 'slot', slotId: 's1' }, { vendorIds: ['vB'], now })).code, 'SLOT_UNAVAILABLE'); // started
  assert.equal((await resolvePickupSelection(db, { type: 'slot', slotId: 's5' }, { vendorIds: ['vB'], now })).code, 'SLOT_UNAVAILABLE'); // other counter
  assert.deepEqual(await resolvePickupSelection(db, null, { vendorIds: ['vB'], now }), { pickupAt: null, label: null, slotId: null });
});

test('admin list shows blocked slots and bookings; input validation', async () => {
  const list = await listAdminSlots(db, { now });
  assert.ok(list.find((s) => s.id === 's4' && s.is_active === false));
  assert.equal(list.find((s) => s.id === 's3').booked_today, 1);
  const scoped = await listAdminSlots(db, { scope: ['vB'], now });
  assert.ok(!scoped.find((s) => s.id === 's5')); // counter A's slot not visible to counter B
  assert.ok(validateSlotInput({ startTime: '12:30', endTime: '12:45', capacity: 5 }) === null);
  assert.ok(validateSlotInput({ startTime: '13:00', endTime: '12:00' }));
  assert.ok(validateSlotInput({ startTime: '25:00', endTime: '26:00' }));
  assert.ok(validateSlotInput({ startTime: '10:00', endTime: '10:30', capacity: 0 }));
});

test('nothing runs past 5 PM: later slots are not offered, not accepted, and cannot be created', async () => {
  add('s6', null, '16:30', '17:00', null);  // ends exactly 5 PM -> ok
  add('s7', null, '16:45', '17:30', null);  // ends after 5 PM -> hidden
  const o = await listSlotOptions(db, { vendorIds: ['vB'], now });
  assert.ok(o.slots.some((s) => s.id === 's6'));
  assert.ok(!o.slots.some((s) => s.id === 's7'));
  assert.equal((await resolvePickupSelection(db, { type: 'slot', slotId: 's7' }, { vendorIds: ['vB'], now })).code, 'SLOT_UNAVAILABLE');
  assert.ok(validateSlotInput({ startTime: '16:45', endTime: '17:30' }));
  assert.equal(validateSlotInput({ startTime: '16:30', endTime: '17:00' }), null);
});
