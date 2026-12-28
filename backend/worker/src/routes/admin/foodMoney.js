import { errorResponse, successResponse } from '../../utils/response.js';
import { getFoodVendorScope } from '../../middleware/adminAuth.js';
import { ensureMoneySchema, getPlatformFee, setPlatformFee, moneySummary, moneyLedger, listPayouts } from '../../services/foodMoneyService.js';

const isOwner = (admin) => admin?.role === 'super_admin';
const dayStart = (s) => (s ? new Date(`${s}T00:00:00+05:30`).getTime() : undefined);
const dayEnd = (s) => (s ? new Date(`${s}T23:59:59.999+05:30`).getTime() : undefined);

function filters(request, context) {
  const u = new URL(request.url);
  const scope = getFoodVendorScope(context.admin); // null for the owner
  return { scope, vendorId: u.searchParams.get('vendorId') || null, from: dayStart(u.searchParams.get('from')), to: dayEnd(u.searchParams.get('to')), page: Math.max(1, Number(u.searchParams.get('page')) || 1), u };
}
// A staff login can only ever see its own stalls, whatever vendorId it asks for.
const allowed = (scope, vendorId) => !scope || (vendorId && scope.includes(vendorId));

export async function handleMoneySummary(request, env, context) {
  try {
    const f = filters(request, context);
    if (f.vendorId && !allowed(f.scope, f.vendorId)) return errorResponse('FORBIDDEN', 'Not your stall', 403);
    const ids = f.vendorId ? [f.vendorId] : f.scope;
    const data = await moneySummary(env.DB, { vendorIds: ids, from: f.from, to: f.to });
    return successResponse({ ...data, platformFee: await getPlatformFee(env.DB), canPayout: isOwner(context.admin) });
  } catch (e) { console.error('money summary', e); return errorResponse('SERVER_ERROR', 'Could not load money summary', 500); }
}

export async function handleMoneyOrders(request, env, context) {
  try {
    const f = filters(request, context);
    if (f.vendorId && !allowed(f.scope, f.vendorId)) return errorResponse('FORBIDDEN', 'Not your stall', 403);
    const limit = Math.min(500, Math.max(1, Number(f.u.searchParams.get('limit')) || 50));
    return successResponse(await moneyLedger(env.DB, { vendorIds: f.scope, vendorId: f.vendorId, from: f.from, to: f.to, page: f.page, limit }));
  } catch (e) { console.error('money orders', e); return errorResponse('SERVER_ERROR', 'Could not load orders', 500); }
}

export async function handleMoneyPayouts(request, env, context) {
  try {
    const f = filters(request, context);
    if (f.vendorId && !allowed(f.scope, f.vendorId)) return errorResponse('FORBIDDEN', 'Not your stall', 403);
    return successResponse({ payouts: await listPayouts(env.DB, { vendorIds: f.scope, vendorId: f.vendorId }) });
  } catch (e) { return errorResponse('SERVER_ERROR', 'Could not load payouts', 500); }
}

async function audit(env, context, action, id, after) {
  try {
    await env.DB.prepare(`INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, before_value, after_value, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, context.admin?.id || 'admin', context.admin?.role || 'ADMIN', action, 'food_payout', id, null, JSON.stringify(after), Date.now()).run();
  } catch { /* audit is best effort, the payout row itself is the permanent record */ }
}

/** Owner only: write down that you handed money to a stall. Rows are never edited or deleted, only voided with a reason. */
export async function handleCreatePayout(request, env, context) {
  try {
    if (!isOwner(context.admin)) return errorResponse('FORBIDDEN', 'Only the owner can record payouts', 403);
    await ensureMoneySchema(env.DB);
    const b = await request.json().catch(() => ({}));
    const vendorId = String(b.vendorId || '');
    const amount = Math.round(Number(b.amount) * 100) / 100;
    if (!vendorId || !Number.isFinite(amount) || amount <= 0 || amount > 10000000) return errorResponse('BAD_REQUEST', 'Choose a stall and enter an amount', 400);
    const v = await env.DB.prepare('SELECT id, name FROM food_vendors WHERE id = ?').bind(vendorId).first();
    if (!v) return errorResponse('NOT_FOUND', 'Stall not found', 404);
    const sum = await moneySummary(env.DB, { vendorIds: [vendorId] });
    const due = sum.stalls[0]?.balanceDue || 0;
    if (amount > due + 0.009 && b.confirmOverpay !== true) return errorResponse('OVERPAY', `This is more than the ₹${due} still due to ${v.name}. Confirm to record it anyway.`, 409);
    const method = ['cash', 'upi', 'bank', 'other'].includes(b.method) ? b.method : 'cash';
    const id = `po_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const paidAt = Number(b.paidAt) > 0 ? Number(b.paidAt) : Date.now();
    await env.DB.prepare(`INSERT INTO food_payouts (id, vendor_id, amount, method, reference, note, paid_at, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(id, vendorId, amount, method, String(b.reference || '').slice(0, 80) || null, String(b.note || '').slice(0, 200) || null, paidAt, context.admin?.id || 'admin', Date.now()).run();
    await audit(env, context, 'payout_recorded', id, { vendorId, amount, method });
    return successResponse({ id });
  } catch (e) { console.error('payout', e); return errorResponse('SERVER_ERROR', 'Could not record the payout', 500); }
}

export async function handleVoidPayout(request, env, context, payoutId) {
  try {
    if (!isOwner(context.admin)) return errorResponse('FORBIDDEN', 'Only the owner can cancel payouts', 403);
    await ensureMoneySchema(env.DB);
    const b = await request.json().catch(() => ({}));
    const reason = String(b.reason || '').trim();
    if (reason.length < 3) return errorResponse('BAD_REQUEST', 'Write a reason', 400);
    const row = await env.DB.prepare('SELECT id, voided_at, amount, vendor_id FROM food_payouts WHERE id = ?').bind(payoutId).first();
    if (!row) return errorResponse('NOT_FOUND', 'Payout not found', 404);
    if (row.voided_at) return errorResponse('CONFLICT', 'Already cancelled', 409);
    await env.DB.prepare('UPDATE food_payouts SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?').bind(Date.now(), context.admin?.id || 'admin', reason.slice(0, 200), payoutId).run();
    await audit(env, context, 'payout_voided', payoutId, { vendorId: row.vendor_id, amount: row.amount, reason });
    return successResponse({ ok: true });
  } catch (e) { return errorResponse('SERVER_ERROR', 'Could not cancel the payout', 500); }
}

export async function handleGetPlatformFee(request, env, context) {
  try {
    await ensureMoneySchema(env.DB);
    return successResponse({ fee: await getPlatformFee(env.DB), canEdit: isOwner(context.admin) });
  } catch (e) { return errorResponse('SERVER_ERROR', 'Could not load the fee', 500); }
}

export async function handleSetPlatformFee(request, env, context) {
  try {
    if (!isOwner(context.admin)) return errorResponse('FORBIDDEN', 'Only the owner can change the fee', 403);
    await ensureMoneySchema(env.DB);
    const b = await request.json().catch(() => ({}));
    const fee = Math.round(Number(b.fee) * 100) / 100;
    if (!Number.isFinite(fee) || fee < 0 || fee > 50) return errorResponse('BAD_REQUEST', 'Fee must be between ₹0 and ₹50', 400);
    await setPlatformFee(env.DB, fee, context.admin?.id);
    await audit(env, context, 'platform_fee_changed', 'food_platform_fee', { fee });
    return successResponse({ fee });
  } catch (e) { return errorResponse('SERVER_ERROR', 'Could not save the fee', 500); }
}
