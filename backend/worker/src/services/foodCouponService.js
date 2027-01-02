// Coupon codes for food: campus counters and KREYA'27 stalls. Staff manage their own stall's codes; owner manages all.
let ready = null;
export function ensureFoodCouponSchema(db) {
  if (!ready) {
    ready = (async () => {
      await db.prepare(`CREATE TABLE IF NOT EXISTS food_coupons (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, description TEXT,
        vendor_id TEXT, scope TEXT NOT NULL DEFAULT 'all',
        discount_type TEXT NOT NULL DEFAULT 'flat', discount_value REAL NOT NULL, max_discount REAL,
        min_order REAL NOT NULL DEFAULT 0, usage_limit INTEGER, per_student_limit INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0, starts_at INTEGER, expires_at INTEGER,
        is_active INTEGER NOT NULL DEFAULT 1, is_public INTEGER NOT NULL DEFAULT 1,
        created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`).run();
      await db.prepare(`CREATE TABLE IF NOT EXISTS food_coupon_redemptions (
        id TEXT PRIMARY KEY, coupon_id TEXT NOT NULL, code TEXT NOT NULL, student_id TEXT NOT NULL,
        checkout_id TEXT NOT NULL, amount REAL NOT NULL, created_at INTEGER NOT NULL)`).run();
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_fcr_coupon_student ON food_coupon_redemptions(coupon_id, student_id)').run();
      await db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_fcr_checkout ON food_coupon_redemptions(checkout_id)').run();
      await db.prepare('CREATE INDEX IF NOT EXISTS idx_fc_vendor ON food_coupons(vendor_id)').run();
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const r2 = (n) => Math.round(n * 100) / 100;
export const normCode = (c) => String(c || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);

/**
 * Work out the discount for a cart. `groups` = per-counter groups ({vendorId, grandTotal}) from the pricing step.
 * Returns { ok, coupon, discount, shares: {vendorId: amount} } or { ok:false, error }.
 */
export async function evaluateCoupon(db, { code, studentId, phone, groups, now = Date.now(), skipUsageCheck = false }) {
  await ensureFoodCouponSchema(db);
  const c = normCode(code);
  if (!c) return { ok: false, error: 'Enter a coupon code' };
  const coupon = await db.prepare('SELECT * FROM food_coupons WHERE code = ?').bind(c).first();
  if (!coupon || !coupon.is_active) return { ok: false, error: 'This coupon code is not valid' };
  if (coupon.starts_at && now < coupon.starts_at) return { ok: false, error: 'This coupon is not active yet' };
  if (coupon.expires_at && now > coupon.expires_at) return { ok: false, error: 'This coupon has expired' };
  if (coupon.usage_limit && coupon.used_count >= coupon.usage_limit) return { ok: false, error: 'This coupon has been fully claimed' };

  // which counters in the cart can use it
  const ids = groups.map((g) => g.vendorId);
  const ph = ids.map(() => '?').join(',');
  const rows = ids.length ? (await db.prepare(`SELECT id, name, event_scope FROM food_vendors WHERE id IN (${ph})`).bind(...ids).all()).results || [] : [];
  const meta = Object.fromEntries(rows.map((r) => [r.id, r]));
  const eligible = groups.filter((g) => {
    const m = meta[g.vendorId] || {};
    if (coupon.vendor_id) return g.vendorId === coupon.vendor_id;
    if (coupon.scope === 'kreya27') return m.event_scope === 'kreya27';
    if (coupon.scope === 'campus') return !m.event_scope;
    return true;
  });
  if (!eligible.length) {
    let where = 'selected items';
    if (coupon.vendor_id) { const v = await db.prepare('SELECT name FROM food_vendors WHERE id = ?').bind(coupon.vendor_id).first(); where = v?.name || 'one stall'; }
    else if (coupon.scope === 'kreya27') where = "KREYA'27 stalls"; else if (coupon.scope === 'campus') where = 'campus food counters';
    return { ok: false, error: `This coupon works only on ${where}` };
  }
  const base = r2(eligible.reduce((s, g) => s + Number(g.grandTotal || 0), 0));
  if (base < Number(coupon.min_order || 0)) return { ok: false, error: `Add ₹${r2(coupon.min_order - base)} more to use this coupon (min order ₹${coupon.min_order})` };

  if (!skipUsageCheck && studentId) {
    // A visitor (guest) gets a new pass id each time they sign up, so count by mobile number too: one person, one use.
    const used = phone
      ? await db.prepare('SELECT COUNT(*) AS n FROM food_coupon_redemptions WHERE coupon_id = ? AND (student_id = ? OR student_id IN (SELECT id FROM kreya_guests WHERE phone = ?))').bind(coupon.id, studentId, String(phone)).first()
      : await db.prepare('SELECT COUNT(*) AS n FROM food_coupon_redemptions WHERE coupon_id = ? AND student_id = ?').bind(coupon.id, studentId).first();
    if ((used?.n || 0) >= (coupon.per_student_limit || 1)) return { ok: false, error: 'You have already used this coupon' };
  }
  let discount = coupon.discount_type === 'percent' ? base * Number(coupon.discount_value) / 100 : Number(coupon.discount_value);
  if (coupon.discount_type === 'percent' && coupon.max_discount) discount = Math.min(discount, Number(coupon.max_discount));
  discount = r2(Math.min(discount, base));
  if (discount <= 0) return { ok: false, error: 'This coupon gives no discount on your cart' };

  // share over the eligible counters in proportion to their bill (last takes the rounding)
  const shares = {}; let left = discount;
  eligible.forEach((g, i) => {
    const last = i === eligible.length - 1;
    const s = last ? left : Math.min(left, r2(discount * (Number(g.grandTotal) / base)));
    shares[g.vendorId] = s; left = r2(left - s);
  });
  return { ok: true, coupon, discount, shares, label: coupon.discount_type === 'percent' ? `${coupon.discount_value}% off` : `₹${coupon.discount_value} off` };
}

/** Record the use (call once the order rows are being created). Returns false if the limits were hit in the meantime. */
export async function redeemCoupon(db, { coupon, studentId, checkoutId, amount }) {
  const now = Date.now();
  const upd = await db.prepare('UPDATE food_coupons SET used_count = used_count + 1, updated_at = ? WHERE id = ? AND (usage_limit IS NULL OR used_count < usage_limit)').bind(now, coupon.id).run();
  if (!upd?.meta?.changes) return false;
  await db.prepare('INSERT INTO food_coupon_redemptions (id, coupon_id, code, student_id, checkout_id, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(`fcr_${crypto.randomUUID().replace(/-/g, '')}`, coupon.id, coupon.code, studentId, checkoutId, amount, now).run();
  return true;
}

/** Give the use back when the order failed or was never paid. */
export async function releaseCoupon(db, checkoutId) {
  try {
    const r = await db.prepare('SELECT id, coupon_id FROM food_coupon_redemptions WHERE checkout_id = ?').bind(checkoutId).first();
    if (!r) return;
    await db.prepare('DELETE FROM food_coupon_redemptions WHERE id = ?').bind(r.id).run();
    await db.prepare('UPDATE food_coupons SET used_count = MAX(0, used_count - 1) WHERE id = ?').bind(r.coupon_id).run();
  } catch { /* best effort */ }
}

/** Public list of codes students can see on a cart (is_public only). */
export async function listPublicCoupons(db, vendorIds = []) {
  await ensureFoodCouponSchema(db);
  const now = Date.now();
  const rows = (await db.prepare(`SELECT c.*, v.name AS vendor_name FROM food_coupons c LEFT JOIN food_vendors v ON v.id = c.vendor_id
    WHERE c.is_active = 1 AND c.is_public = 1 AND (c.starts_at IS NULL OR c.starts_at <= ?) AND (c.expires_at IS NULL OR c.expires_at >= ?)
    AND (c.usage_limit IS NULL OR c.used_count < c.usage_limit) ORDER BY c.created_at DESC LIMIT 50`).bind(now, now).all()).results || [];
  return rows.filter((c) => !c.vendor_id || !vendorIds.length || vendorIds.includes(c.vendor_id)).map((c) => ({
    code: c.code, description: c.description, vendorId: c.vendor_id, vendorName: c.vendor_name || null, scope: c.scope,
    type: c.discount_type, value: c.discount_value, maxDiscount: c.max_discount, minOrder: c.min_order, expiresAt: c.expires_at,
    label: c.discount_type === 'percent' ? `${c.discount_value}% off${c.max_discount ? ` up to ₹${c.max_discount}` : ''}` : `₹${c.discount_value} off`,
  }));
}

// ---- admin CRUD ----
export function sanitizeCouponInput(b, { forVendorId = null } = {}) {
  const code = normCode(b.code);
  if (code.length < 3) return { error: 'Code must be 3–24 letters or numbers' };
  const type = b.discountType === 'percent' ? 'percent' : 'flat';
  const value = Number(b.discountValue);
  if (!Number.isFinite(value) || value <= 0) return { error: 'Enter the discount' };
  if (type === 'percent' && value > 90) return { error: 'Percent discount can be at most 90%' };
  if (type === 'flat' && value > 2000) return { error: 'Flat discount can be at most ₹2000' };
  const num = (v, max) => (v === '' || v == null ? null : Math.max(0, Math.min(max, Number(v) || 0)));
  const vendorId = forVendorId || (b.vendorId ? String(b.vendorId) : null);
  const scope = vendorId ? 'all' : (['kreya27', 'campus', 'all'].includes(b.scope) ? b.scope : 'all');
  return { v: {
    code, description: b.description ? String(b.description).trim().slice(0, 120) : null, vendorId, scope,
    type, value, maxDiscount: type === 'percent' ? num(b.maxDiscount, 2000) || null : null,
    minOrder: num(b.minOrder, 5000) || 0, usageLimit: num(b.usageLimit, 100000) || null,
    perStudent: Math.max(1, Math.min(20, Number(b.perStudentLimit) || 1)),
    startsAt: b.startsAt ? Number(b.startsAt) || null : null, expiresAt: b.expiresAt ? Number(b.expiresAt) || null : null,
    isActive: b.isActive === false ? 0 : 1, isPublic: b.isPublic === false ? 0 : 1,
  } };
}
