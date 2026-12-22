import { successResponse, errorResponse } from '../utils/response.js';
import * as kreyaService from '../services/kreyaService.js';

export async function handleGetKreyaEvent(request, env) {
  const event = await kreyaService.getKreyaEvent(env.DB);
  return successResponse({ event, mode: 'd1' });
}

export async function handleListKreyaStalls(request, env) {
  const category = new URL(request.url).searchParams.get('category') || undefined;
  return successResponse({ stalls: await kreyaService.listApprovedStalls(env.DB, { category }) });
}

export async function handleGetKreyaStall(request, env, ctx, stallId) {
  const stall = await kreyaService.getStallById(env.DB, stallId);
  if (!stall || stall.approvalStatus !== 'approved') return errorResponse('NOT_FOUND', 'Stall not found', 404);
  return successResponse({ stall });
}

export async function handleGetKreyaStallMenu(request, env, ctx, stallId) {
  const stall = await kreyaService.getStallById(env.DB, stallId);
  if (!stall || stall.approvalStatus !== 'approved') return errorResponse('NOT_FOUND', 'Stall not found', 404);
  return successResponse({ items: await kreyaService.getStallMenu(env.DB, stallId) });
}

export async function handleCreateKreyaOrder(request, env, ctx) {
  try {
    const body = await request.json();
    const result = await kreyaService.createKreyaOrder(env.DB, { studentId: ctx.user.id, ...body });
    return successResponse(result, result.idempotent ? 200 : 201);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
}

export async function handleListStudentKreyaOrders(request, env, ctx) {
  return successResponse({ orders: await kreyaService.listStudentOrders(env.DB, ctx.user.id) });
}

export async function handleGetStudentKreyaOrder(request, env, ctx, orderId) {
  const order = await kreyaService.getStudentOrder(env.DB, ctx.user.id, orderId);
  if (!order) return errorResponse('NOT_FOUND', 'Order not found', 404);
  return successResponse({ order });
}

export async function handleGetStudentKreyaTicket(request, env, ctx, orderId) {
  const order = await kreyaService.getStudentOrder(env.DB, ctx.user.id, orderId);
  if (!order) return errorResponse('NOT_FOUND', 'Order not found', 404);
  return successResponse({ ticketCode: order.ticketCode, orderId: order.id, stallId: order.stallId });
}

export async function handleVendorGetMe(request, env, ctx) {
  return successResponse({ vendorId: ctx.vendor.id, stall: await kreyaService.getStallById(env.DB, ctx.vendor.id) });
}

export async function handleVendorGetOrders(request, env, ctx) {
  return successResponse({ orders: await kreyaService.listVendorOrders(env.DB, ctx.vendor.id) });
}

export async function handleVendorUpdateOrderStatus(request, env, ctx, orderId) {
  const { status } = await request.json();
  const order = await kreyaService.updateVendorOrderStatus(env.DB, ctx.vendor.id, orderId, status);
  if (!order) return errorResponse('NOT_FOUND', 'Order not found for stall', 404);
  return successResponse({ order });
}

export async function handleVendorGetMenu(request, env, ctx) {
  return successResponse({ items: await kreyaService.getStallMenu(env.DB, ctx.vendor.id) });
}

export async function handleVendorCreateMenuItem(request, env, ctx) {
  const body = await request.json();
  const item = await kreyaService.addVendorMenuItem(env.DB, ctx.vendor.id, body);
  return successResponse({ item }, 201);
}

export async function handleVendorUpdateMenuItem(request, env, ctx, itemId) {
  const body = await request.json();
  const item = await kreyaService.updateVendorMenuItem(env.DB, ctx.vendor.id, itemId, body);
  if (!item) return errorResponse('NOT_FOUND', 'Menu item not found', 404);
  return successResponse({ item });
}

export async function handleVendorRedeemTicket(request, env, ctx) {
  try {
    const { ticketCode } = await request.json();
    const ticket = await kreyaService.redeemVendorTicket(env.DB, ctx.vendor.id, ticketCode, ctx.vendor.id);
    return successResponse({ ticket });
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
}

export async function handleAdminGetOverview(request, env) {
  return successResponse(await kreyaService.getAdminOverview(env.DB));
}

export async function handleAdminListStalls(request, env) {
  return successResponse({ stalls: await kreyaService.listAllStallsAdmin(env.DB) });
}

export async function handleAdminApproveStall(request, env, ctx, stallId) {
  const stall = await kreyaService.approveStallAdmin(env.DB, stallId, ctx.admin?.id || 'admin');
  if (!stall) return errorResponse('NOT_FOUND', 'Stall not found', 404);
  return successResponse({ stall });
}

export async function handleAdminUpdateStallStatus(request, env, ctx, stallId) {
  const { status } = await request.json();
  const stall = await kreyaService.updateStallStatusAdmin(env.DB, stallId, status, ctx.admin?.id || 'admin');
  if (!stall) return errorResponse('NOT_FOUND', 'Stall not found', 404);
  return successResponse({ stall });
}

export async function handleVendorLogin(request, env) {
  try {
    const body = await request.json();
    const session = await kreyaService.loginKreyaVendor(env.DB, body);
    return successResponse(session);
  } catch (err) {
    return errorResponse(err.code || 'UNAUTHORIZED', err.message, err.status || 401);
  }
}

export async function handleVendorLogout(request, env, ctx) {
  if (ctx.vendor?.token) {
    await kreyaService.logoutKreyaVendor(env.DB, ctx.vendor.token);
  }
  return successResponse({ loggedOut: true });
}

export async function handleVendorDeleteMenuItem(request, env, ctx, itemId) {
  const deleted = await kreyaService.deleteVendorMenuItem(env.DB, ctx.vendor.id, itemId);
  if (!deleted) return errorResponse('NOT_FOUND', 'Menu item not found', 404);
  return successResponse({ deleted: true });
}

export async function handleAdminCreateStall(request, env, ctx) {
  try {
    const body = await request.json();
    const created = await kreyaService.createStallAndVendorAdmin(env.DB, body, ctx.admin?.id || 'admin');
    return successResponse(created, 201);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
}

export async function handleAdminResetVendorPassword(request, env, ctx, stallId) {
  try {
    const { password } = await request.json();
    const res = await kreyaService.resetVendorPasswordAdmin(env.DB, stallId, password, ctx.admin?.id || 'admin');
    if (!res) return errorResponse('NOT_FOUND', 'Vendor account not found', 404);
    return successResponse(res);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
}

export async function handleSubmitKreyaUtr(request, env, ctx, orderId) {
  try {
    const { utr, screenshotUrl } = await request.json();
    const payment = await kreyaService.submitKreyaUtrPayment(env.DB, {
      studentId: ctx.user.id,
      orderId,
      utr,
      screenshotUrl
    });
    return successResponse({ payment }, 201);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
}

export async function handleAdminListUtrPayments(request, env) {
  const status = new URL(request.url).searchParams.get('status') || 'PENDING_VERIFICATION';
  return successResponse({ payments: await kreyaService.listPendingKreyaUtrPayments(env.DB, status) });
}

export async function handleAdminReviewUtrPayment(request, env, ctx, paymentId) {
  try {
    const { decision, reason } = await request.json();
    const res = await kreyaService.reviewKreyaUtrPayment(env.DB, {
      paymentId,
      decision,
      reason,
      adminId: ctx.admin?.id || 'admin'
    });
    return successResponse(res);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
}
