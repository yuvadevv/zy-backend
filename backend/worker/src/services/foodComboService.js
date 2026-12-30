// Combos: a combo is an ordinary menu item (own price, own daily portions, so cart, coupons, tokens, money and
// stock all work unchanged) plus a list of the dishes inside it. The list is only used to show "includes" to students and
// stall staff, and to hide/refuse the combo while one of its dishes is sold out.
import { ensurePreorderColumn, getPricingWindow, priceNow } from './foodPricingService.js';
let comboColumnReady = false;
export async function ensureComboColumn(db) {
  if (comboColumnReady) return;
  const cols = await db.prepare('PRAGMA table_info(food_menu_items)').all();
  if (!(cols.results || []).some((c) => c.name === 'combo_items')) {
    await db.prepare('ALTER TABLE food_menu_items ADD COLUMN combo_items TEXT').run().catch(() => {});
  }
  comboColumnReady = true;
}

export function parseComboItems(raw) {
  if (!raw) return [];
  try { const a = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(a) ? a.filter((x) => x && x.id && x.qty > 0) : []; } catch { return []; }
}

/** Checks the dishes picked for a combo (same stall, no combo inside a combo, 2 to 6 dishes). Returns { items, dietary, value } or { error }. */
export async function validateComboItems(db, vendorId, input, selfId = null) {
  const list = Array.isArray(input) ? input : [];
  const merged = new Map();
  for (const x of list) {
    const id = String(x?.id || '').trim();
    const qty = Math.round(Number(x?.qty));
    if (!id || !(qty >= 1 && qty <= 5)) return { error: 'Each dish in a combo needs a quantity from 1 to 5' };
    merged.set(id, Math.min(5, (merged.get(id) || 0) + qty));
  }
  if (merged.size < 1 || [...merged.values()].reduce((a, b) => a + b, 0) < 2) return { error: 'A combo needs at least 2 dishes in total' };
  if (merged.size > 6) return { error: 'A combo can have at most 6 different dishes' };
  const ids = [...merged.keys()];
  if (selfId && ids.includes(selfId)) return { error: 'A combo cannot include itself' };
  const rows = (await db.prepare(`SELECT id, vendor_id, price, dietary, combo_items FROM food_menu_items WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || [];
  if (rows.length !== ids.length) return { error: 'One of the selected dishes no longer exists' };
  let value = 0; const diets = new Set();
  for (const r of rows) {
    if (r.vendor_id !== vendorId) return { error: 'All dishes in a combo must belong to the same stall' };
    if (parseComboItems(r.combo_items).length) return { error: 'A combo cannot contain another combo' };
    value += Number(r.price) * merged.get(r.id); diets.add(r.dietary);
  }
  const dietary = diets.has('non-veg') ? 'non-veg' : diets.has('egg') ? 'egg' : 'veg';
  return { items: ids.map((id) => ({ id, qty: merged.get(id) })), dietary, value: Math.round(value * 100) / 100 };
}

/** Adds isCombo / comboItems / comboValue / savings to product objects built from rows; a combo is unavailable while any dish inside is. */
export async function attachComboInfo(db, products, rowsById) {
  const combos = products.filter((p) => parseComboItems(rowsById.get(p.id)?.combo_items).length);
  if (!combos.length) return products;
  const need = new Set();
  for (const p of combos) for (const c of parseComboItems(rowsById.get(p.id).combo_items)) need.add(c.id);
  const ids = [...need];
  await ensurePreorderColumn(db);
  const priceWin = await getPricingWindow(db);
  const comp = new Map(((await db.prepare(`SELECT id, name, image, price, preorder_price, stock, is_available FROM food_menu_items WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results || []).map((r) => [r.id, r]));
  for (const p of combos) {
    const list = parseComboItems(rowsById.get(p.id).combo_items);
    const items = list.map((c) => ({ id: c.id, qty: c.qty, name: comp.get(c.id)?.name || 'Removed dish', image: comp.get(c.id)?.image || '', price: comp.get(c.id) ? priceNow(comp.get(c.id), priceWin) : 0 }));
    const value = items.reduce((s, i) => s + i.price * i.qty, 0);
    const missing = list.some((c) => { const r = comp.get(c.id); return !r || r.is_available !== 1 || r.stock < c.qty; });
    p.isCombo = true; p.comboItems = items; p.comboValue = value; p.comboSavings = Math.max(0, Math.round(value - p.price));
    if (missing) p.isAvailable = false;
  }
  return products;
}

/** For order placement: returns the name of a combo whose inner dishes cannot be served right now, else null. */
export async function findUnservableCombo(db, orderItems) {
  for (const it of orderItems) {
    const row = await db.prepare('SELECT name, combo_items FROM food_menu_items WHERE id = ?').bind(it.productId).first();
    const list = parseComboItems(row?.combo_items);
    const parts = [];
    for (const c of list) {
      const r = await db.prepare('SELECT name, stock, is_available FROM food_menu_items WHERE id = ?').bind(c.id).first();
      if (!r || r.is_available !== 1 || r.stock < c.qty) return row.name;
      parts.push(`${c.qty > 1 ? c.qty + '× ' : ''}${r.name}`);
    }
    // stall staff see what is inside the combo right on the order line
    if (parts.length) it.name = `${row.name} (${parts.join(' + ')})`.slice(0, 160);
  }
  return null;
}
