// Dish photo upload + serve + edit + delete through the real worker on throwaway SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../backend/worker/src/index.js';

const sql = new DatabaseSync(':memory:');
const raw = fs.readFileSync(new URL('../schema_utf8.sql', import.meta.url), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1).join('\n');
for (const stmt of raw.split(/\n(?=CREATE (?:TABLE|INDEX|UNIQUE INDEX|VIEW|TRIGGER) )/)) { try { sql.exec(stmt.trim()); } catch { /* ignore */ } }
const wrap = (stmt, params = []) => ({ bind: (...p) => wrap(stmt, p), async first() { return stmt.get(...params) ?? null; }, async all() { return { results: stmt.all(...params) }; }, async run() { const r = stmt.run(...params); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }, _stmt: stmt, _params: params });
const env = { DB: { prepare: (q) => wrap(sql.prepare(q)), async batch(l) { return l.map((s) => { s._stmt.run(...s._params); return { success: true, meta: {} }; }); } }, ENVIRONMENT: 'development', PAYMENT_MODE: 'mock' };
const call = async (method, path, body) => {
  const res = await worker.fetch(new Request('http://t' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dev_admin' }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
  return res;
};

test('upload, serve, set on dish, delete', async () => {
  let r = await call('POST', '/api/admin/kreya27/stalls', { name: 'Test Stall', cuisine: 'Snacks' });
  assert.ok(r.status < 300, 'stall ' + r.status);
  const vendor = sql.prepare("SELECT id FROM food_vendors WHERE event_scope='kreya27' LIMIT 1").get();
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  r = await call('POST', '/api/admin/food/upload-image', { dataUrl: png });
  assert.equal(r.status, 201);
  const url = (await r.json()).data.url;
  assert.match(url, /\/api\/food\/img\/img_/);
  const img = await worker.fetch(new Request(url), env, { waitUntil() {} });
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
  assert.ok((await img.arrayBuffer()).byteLength > 20);
  r = await call('POST', '/api/admin/food/upload-image', { dataUrl: 'data:text/html;base64,AAAA' });
  assert.equal(r.status, 400);

  r = await call('POST', '/api/admin/food/menu-items', { vendorId: vendor.id, name: 'Samosa', category_id: 'snacks', dietary: 'veg', price: 20, stock: 30, image: url });
  assert.ok(r.status < 300, 'create ' + r.status);
  const item = sql.prepare("SELECT id, image FROM food_menu_items WHERE name='Samosa'").get();
  assert.equal(item.image, url);
  r = await call('PATCH', `/api/admin/food/menu-items/${item.id}`, { name: 'Big Samosa', image: '' });
  assert.ok(r.status < 300);
  assert.equal(sql.prepare('SELECT name, image FROM food_menu_items WHERE id=?').get(item.id).name, 'Big Samosa');
  r = await call('DELETE', `/api/admin/food/menu-items/${item.id}`);
  assert.equal(r.status, 200);
  assert.equal(sql.prepare('SELECT COUNT(*) c FROM food_menu_items WHERE id=?').get(item.id).c, 0);
});
