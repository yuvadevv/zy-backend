import { errorResponse, successResponse } from '../../utils/response.js';
import { getFoodVendorScope } from '../../middleware/adminAuth.js';
import { ensureFoodCouponSchema, sanitizeCouponInput } from '../../services/foodCouponService.js';

const inScope = (scope, vendorId) => !scope || (vendorId && scope.includes(vendorId));

export async function handleListFoodCouponsAdmin(request, env, context) {
  try {
    await ensureFoodCouponSchema(env.DB);
    const scope = getFoodVendorScope(context.admin);
    const url = new URL(request.url);
    const only = url.searchParams.get('scope'); // 'kreya27' => fest coupons only
    const vendorId = url.searchParams.get('vendorId');
    const rows = (await env.DB.prepare(`
      SELECT c.*, v.name AS vendor_name, v.event_scope AS vendor_scope,
        (SELECT COALESCE(SUM(amount),0) FROM food_coupon_redemptions r WHERE r.coupon_id = c.id) AS total_discount
      FROM food_coupons c LEFT JOIN food_vendors v ON v.id = c.vendor_id ORDER BY c.created_at DESC LIMIT 300`).all()).results || [];
    let list = rows.filter((c) => !scope || (c.vendor_id && scope.includes(c.vendor_id)));
    if (vendorId) list = list.filter((c) => c.vendor_id === vendorId);
    if (only === 'kreya27') list = list.filter((c) => c.scope === 'kreya27' || c.vendor_scope === 'kreya27');
    if (only === 'campus') list = list.filter((c) => c.scope !== 'kreya27' && c.vendor_scope !== 'kreya27');
    const now = Date.now();
    return successResponse({ coupons: list.map((c) => ({
      id: c.id, code: c.code, description: c.description, vendorId: c.vendor_id, vendorName: c.vendor_name || null, scope: c.scope,
      discountType: c.discount_type, discountValue: c.discount_value, maxDiscount: c.max_discount, minOrder: c.min_order,
      usageLimit: c.usage_limit, perStudentLimit: c.per_student_limit, used: c.used_count, totalDiscount: c.total_discount,
      startsAt: c.starts_at, expiresAt: c.expires_at, isActive: !!c.is_active, isPublic: !!c.is_public,
      status: !c.is_active ? 'off' : (c.expires_at && c.expires_at < now) ? 'expired' : (c.usage_limit && c.used_count >= c.usage_limit) ? 'used_up' : 'live',
    })) });
  } catch (e) { return errorResponse('SERVER_ERROR', e.message || 'Could not load coupons', 500); }
}

export async function handleCreateFoodCoupon(request, env, context) {
  try {
    await ensureFoodCouponSchema(env.DB);
    const body = await request.json();
    const scope = getFoodVendorScope(context.admin);
    let forVendor = null;
    if (scope) { // counter / stall staff can only make codes for their own stall
      forVendor = body.vendorId && scope.includes(String(body.vendorId)) ? String(body.vendorId) : (scope.length === 1 ? scope[0] : null);
      if (!forVendor) return errorResponse('FORBIDDEN', 'Choose which of your stalls this coupon is for', 403);
    }
    const { v, error } = sanitizeCouponInput(body, { forVendorId: forVendor });
    if (error) return errorResponse('BAD_REQUEST', error, 400);
    if (v.vendorId) {
      const vend = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ?').bind(v.vendorId).first();
      if (!vend) return errorResponse('BAD_REQUEST', 'Stall not found', 400);
    }
    const now = Date.now(); const id = `fc_${crypto.randomUUID().replace(/-/g, '')}`;
    try {
      await env.DB.prepare(`INSERT INTO food_coupons (id, code, description, vendor_id, scope, discount_type, discount_value, max_discount, min_order, usage_limit, per_student_limit, starts_at, expires_at, is_active, is_public, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, v.code, v.description, v.vendorId, v.scope, v.type, v.value, v.maxDiscount, v.minOrder, v.usageLimit, v.perStudent, v.startsAt, v.expiresAt, v.isActive, v.isPublic, context.admin.id, now, now).run();
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return errorResponse('CONFLICT', 'This code already exists. Pick another.', 409);
      throw e;
    }
    return successResponse({ id, code: v.code }, 201);
  } catch (e) { return errorResponse('SERVER_ERROR', e.message || 'Could not create coupon', 500); }
}

async function loadOwned(env, context, id) {
  const row = await env.DB.prepare('SELECT * FROM food_coupons WHERE id = ?').bind(id).first();
  const scope = getFoodVendorScope(context.admin);
  if (!row || (scope && !inScope(scope, row.vendor_id))) return null;
  return row;
}

export async function handlePatchFoodCoupon(request, env, context, id) {
  try {
    await ensureFoodCouponSchema(env.DB);
    const row = await loadOwned(env, context, id);
    if (!row) return errorResponse('NOT_FOUND', 'Coupon not found', 404);
    const b = await request.json();
    const sets = []; const p = [];
    if (b.isActive !== undefined) { sets.push('is_active = ?'); p.push(b.isActive ? 1 : 0); }
    if (b.isPublic !== undefined) { sets.push('is_public = ?'); p.push(b.isPublic ? 1 : 0); }
    if (b.description !== undefined) { sets.push('description = ?'); p.push(String(b.description || '').slice(0, 120) || null); }
    if (b.expiresAt !== undefined) { sets.push('expires_at = ?'); p.push(b.expiresAt ? Number(b.expiresAt) : null); }
    if (b.usageLimit !== undefined) { sets.push('usage_limit = ?'); p.push(b.usageLimit ? Number(b.usageLimit) : null); }
    if (!sets.length) return errorResponse('BAD_REQUEST', 'Nothing to change', 400);
    sets.push('updated_at = ?'); p.push(Date.now());
    await env.DB.prepare(`UPDATE food_coupons SET ${sets.join(', ')} WHERE id = ?`).bind(...p, id).run();
    return successResponse({ id });
  } catch (e) { return errorResponse('SERVER_ERROR', e.message || 'Could not update coupon', 500); }
}

export async function handleDeleteFoodCoupon(request, env, context, id) {
  try {
    await ensureFoodCouponSchema(env.DB);
    const row = await loadOwned(env, context, id);
    if (!row) return errorResponse('NOT_FOUND', 'Coupon not found', 404);
    if (row.used_count > 0) { // keep history: just switch it off
      await env.DB.prepare('UPDATE food_coupons SET is_active = 0, updated_at = ? WHERE id = ?').bind(Date.now(), id).run();
      return successResponse({ id, deactivated: true });
    }
    await env.DB.prepare('DELETE FROM food_coupons WHERE id = ?').bind(id).run();
    return successResponse({ id, deleted: true });
  } catch (e) { return errorResponse('SERVER_ERROR', e.message || 'Could not delete coupon', 500); }
}
