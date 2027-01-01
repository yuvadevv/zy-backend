import { invalidateFoodProductsCache, ensureMenuSortColumn, getDishSalesMap, handleCreateFoodOrder } from './food.js';
import { ensurePickupSlotSchema, listAdminSlots, validateSlotInput } from '../services/foodPickupSlots.js';
import { ensureFoodUpiTables } from '../services/foodSchemaService.js';
import { Router } from '../core/Router.js';
import {
  handleAdminKreyaOverview, handleAdminKreyaCreateStall, handleAdminKreyaUpdateStall, handleAdminKreyaSetOrdering, handleAdminKreyaSetStallOrder,
  handleAdminKreyaOrders, handleAdminKreyaExport, handleAdminKreyaLeaderboard, handleAdminKreyaGetConfig, handleAdminKreyaSaveConfig
} from './kreya27.js';
import { listFoodUtrPayments, reviewFoodUtrPayment } from '../services/foodUpiService.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { handleListFoodCouponsAdmin, handleCreateFoodCoupon, handlePatchFoodCoupon, handleDeleteFoodCoupon } from './admin/foodCoupons.js';
import { handleStaffNotifyOptions, handleStaffNotifyAudience, handleStaffNotifySend } from './admin/staffNotify.js';
import { verifyAdminAuth, requirePermission, requireFoodTab, getFoodVendorScope } from '../middleware/adminAuth.js';
import {
  handleAdminGetOrders,
  handleAdminGetOrder,
  handleAdminPatchOrderStatus,
  handleAdminBulkPatchOrders,
  handleAdminPatchOrderVendor,
  handleAdminGetDashboard,
  handleAdminGetDatabaseUsage,
  handleAdminGetDocumentAccess,
  handleAdminGetCommonManualBatches,
  handleAdminOrdersExport,
  handleAdminOrdersImportValidate,
  handleAdminOrdersImportCommit,
  handleAdminGetPayments, handleAdminGetVendors, handleAdminGetAuditLogs, handleAdminGetCollections, handleAdminGetAnalytics,
  handleAdminGetContent, handleAdminPostContent, handleAdminPatchContent, handleAdminDeleteContent,
  handleAdminGetExports, handleAdminUploadContent,
  handleAdminGetPaymentGatewayStatus, handleAdminPatchPaymentGateway, handleAdminTestPaymentGateway,
  handleAdminPostVendor, handleAdminGetVendor, handleAdminPatchVendor, handleAdminPatchVendorStatus,
  handleAdminResetVendorPassword, handleAdminGetVendorStats, handleAdminGetVendorOrders, handleAdminGetVendorActivity,
  handleAdminGetOversizedRequests, handleAdminPatchOversizedRequestStatus
} from './admin.js';

import {
  handlePostNotification,
  handleGetNotifications,
  handleGetNotificationStats,
  handleGetNotificationUsers,
  handlePatchNotification,
  handleDeleteNotification
} from './admin/notifications.js';
import {
  handleGetAudienceCount,
  handleAdminBroadcast,
  handleAdminGetCampaigns,
  handleAdminGetCampaignById
} from './pushNotifications.js';
import { handleGetRoles, handleGetPermissions } from './admin/roles.js';
import { handleGetTeam, handlePostTeamMember } from './admin/team.js';
import { 
  handleGetUsers, handleGetUserById, handlePatchUserStatus, handleGetUserDetails, handleUpdateUserCredentials
} from './admin/users.js';
import { handleGetAdminUsers, handlePostAdminUser, handlePatchAdminUser } from './adminUsers.js';
import { handleGetBranches, handlePostBranch, handlePatchBranch, handleGetSubjects, handlePostSubject, handleDeleteSubject } from './admin/academic.js';
import { handleGenericGet, handleGenericPost, handleGenericPatch, handleGenericDelete } from './admin/academic_generic.js';
import { handleGetManuals as handleAdminGetManuals, handleAdminGetManualById, handlePostManual, handlePatchManual, handleDeleteManual } from './admin/manuals.js';
import { handleGetSettings, handlePatchSettings, handleGetPricingSettings, handlePatchPricingSettings } from './admin/settings.js';
import { handleGetAdminDeliverySchedule, handleUpdateAdminDeliverySchedule, handleUpdateOrderDelivery } from './deliverySchedule.js';
import { handleAdminGetFaqs, handleAdminPostFaq, handleAdminPatchFaq, handleAdminDeleteFaq } from './admin/faqs.js';

import { handleAdminGetCoupons, handleAdminPostCoupon, handleAdminPatchCoupon } from './admin/coupons.js';
import { handleAdminGetOffers, handleAdminPostOffer, handleAdminPatchOffer } from './admin/offers.js';
import { handleAdminGetBindingRules, handleAdminPostBindingRule, handleAdminPutBindingRule, handleAdminDeleteBindingRule } from './admin/bindingPricing.js';
import {
  handleGetRepresentatives, handlePostRepresentative, handlePatchRepresentative,
  handlePatchRepresentativeStatus, handleDeleteRepresentative, handleResetRepresentativePassword,
  handleGetRepresentativeScopes, handlePostRepresentativeScope, handleDeleteRepresentativeScope
} from './admin/representatives.js';
import { handleMoneySummary, handleMoneyOrders, handleMoneyPayouts, handleCreatePayout, handleVoidPayout, handleSetPlatformFee, handleGetPlatformFee } from './admin/foodMoney.js';
import { handleGetFoodPaymentAccount, handlePutFoodPaymentAccount, handleTestFoodPaymentAccount, handleDeleteFoodPaymentAccount } from './admin/foodPaymentAccount.js';
import { handleGetDeviceLimit, handleSetDeviceLimit } from './admin/security.js';
import { handleAdminGetReferrals, handleAdminGetReferralStats, handleAdminGetCoins, handleAdminUpdateCoinSettings, handleAdminAdjustCoins, handleAdminUpdateReferral, handleAdminDeleteReferral, handleAdminCreateReferral, handleAdminGetBoard, handleAdminSetBoardEntry } from './admin/referrals.js';
import {
  handleAdminGetFoodOverview,
  handleAdminGetFoodVendors,
  handleAdminGetFoodVendorById,
  handleAdminPatchFoodVendorStatus,
  handleAdminGetFoodOrders,
  handleAdminGetFoodOrderById,
  handleAdminCancelFoodOrder,
  handleAdminPatchFoodOrderStatus,
  handleAdminGetFoodReconciliation,
  handleAdminGetFoodAlerts,
  handleAdminVerifyFoodPickup,
  handleAdminExportFoodOrders,
  handleAdminListFoodIssues,
  handleAdminUpdateFoodIssue,
  handleAdminPostFoodSettlement,
  handleAdminGetFoodAnalytics,
  handleAdminGetFoodInventory,
  handleAdminGetFoodInventoryLogs,
  handleAdminAdjustFoodInventory,
  handleAdminGetFoodAuditLogs,
  logAdminFoodAudit
} from './admin/food.js';

export const adminRouter = new Router();

// Create a Supabase auth user. Returns { id } or { error, status }. NEVER silently fakes an id when Supabase is configured
// (a fake id means the account can never log in, yet it would look "created" in the admin panel).
async function createSupabaseAuthUser(env, { email, password, fullName, role }) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return { id: null, skipped: true };
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { full_name: fullName, role } })
  });
  const json = await res.json().catch(() => ({}));
  if (res.ok && json?.id) return { id: String(json.id).toLowerCase() };
  const msg = json?.msg || json?.message || json?.error_description || json?.error || `Auth provider returned ${res.status}`;
  const exists = /already|registered|exists/i.test(String(msg));
  return { error: exists ? 'An account with this email already exists. Use a different email.' : `Could not create login account: ${msg}`, status: exists ? 409 : 502 };
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Middleware: Authenticate Admin & inject context
adminRouter.use(async (request, env, context) => {
  const adminAuthResult = await verifyAdminAuth(request, env);
  if (adminAuthResult.error) return adminAuthResult.error;
  context.admin = adminAuthResult.context.admin;
  context.adminId = adminAuthResult.context.adminId;
  context.role = adminAuthResult.context.role;
  context.permissions = adminAuthResult.context.permissions;
  await ensureFoodUpiTables(env.DB);
});

// A failed check returns a Response (403/401) which MUST stop the pipeline; success returns { context }.
const perm = (p) => async (request, env, context) => {
  const res = await requirePermission(p)(request, env, context);
  if (res instanceof Response) return res;
};
const fperm = (tabs) => async (request, env, context) => {
  const res = await requireFoodTab(tabs)(request, env, context);
  if (res instanceof Response) return res;
};

// Dashboard & Analytics
adminRouter.post('/push/register', async (req, env, ctx) => {
  try {
    const { token, deviceInfo, unregister } = await req.json();
    const { registerStaffToken, unregisterStaffToken } = await import('../services/staffPushService.js');
    if (unregister) await unregisterStaffToken(env, ctx.admin.id, token); else await registerStaffToken(env, ctx.admin.id, token, deviceInfo);
    return successResponse({ ok: true });
  } catch (e) { return errorResponse('BAD_REQUEST', e.message || 'Could not register this device', 400); }
});
adminRouter.get('/me', async (req, env, ctx) => {
  // Returns the authenticated admin's profile including role, permissions, and scopes
  const { successResponse } = await import('../utils/response.js');
  const adminUser = await env.DB.prepare(`SELECT id, email, name, status FROM admin_users WHERE id = ?`).bind(ctx.admin.id).first();
  return successResponse({
    id: ctx.admin.id,
    email: ctx.admin.email,
    name: adminUser?.name || ctx.admin.email,
    role: ctx.admin.role,
    permissions: ctx.admin.permissions,
    scopes: ctx.admin.scopes || []
  });
});
adminRouter.get('/dashboard', perm('dashboard.view'), handleAdminGetDashboard);
adminRouter.get('/database-usage', perm('dashboard.view'), handleAdminGetDatabaseUsage);
adminRouter.get('/analytics', perm('analytics.view'), handleAdminGetAnalytics);

// Notifications
adminRouter.post('/notifications', perm('notifications.manage'), handlePostNotification);
adminRouter.get('/notifications', perm('notifications.view'), handleGetNotifications);
adminRouter.get('/notifications/:id/statistics', perm('notifications.view'), async (req, env, ctx) => {
  const url = new URL(req.url);
  const id = url.pathname.split('/')[4];
  return handleGetNotificationStats(req, env, ctx, id);
});
adminRouter.get('/notification-users', perm('notifications.view'), handleGetNotificationUsers);
adminRouter.patch('/notifications/:id', perm('notifications.manage'), async (req, env, ctx) => {
  const url = new URL(req.url);
  const id = url.pathname.split('/')[4];
  return handlePatchNotification(req, env, ctx, id);
});
adminRouter.delete('/notifications/:id', perm('notifications.manage'), async (req, env, ctx) => {
  const url = new URL(req.url);
  const id = url.pathname.split('/')[4];
  return handleDeleteNotification(req, env, ctx, id);
});

// Push Notification Broadcast Center
// Food owner / counter staff / KREYA organisers: notify their own customers (scope is enforced inside the handlers)
adminRouter.get('/staff-notify/options', handleStaffNotifyOptions);
adminRouter.get('/staff-notify/audience', handleStaffNotifyAudience);
adminRouter.post('/staff-notify/send', handleStaffNotifySend);
adminRouter.get('/notifications/broadcast/audience-count', perm('notifications.view'), handleGetAudienceCount);
adminRouter.post('/notifications/broadcast', perm('notifications.manage'), handleAdminBroadcast);
adminRouter.get('/notifications/broadcast/campaigns', perm('notifications.view'), handleAdminGetCampaigns);
adminRouter.get('/notifications/broadcast/campaigns/:id', perm('notifications.view'), (req, env, ctx) => {
  const id = req.params?.id || new URL(req.url).pathname.split('/').pop();
  return handleAdminGetCampaignById(req, env, ctx, id);
});

// Orders
adminRouter.get('/orders/export', perm('orders.view'), handleAdminOrdersExport);
adminRouter.post('/orders/import/validate', perm('orders.edit'), handleAdminOrdersImportValidate);
adminRouter.post('/orders/import/commit', perm('orders.edit'), handleAdminOrdersImportCommit);
adminRouter.patch('/orders/bulk', perm('orders.edit'), handleAdminBulkPatchOrders);
adminRouter.get('/orders/batches', perm('orders.view'), handleAdminGetCommonManualBatches);
adminRouter.patch('/orders/:id/status', perm('orders.edit'), (req, env, ctx) => handleAdminPatchOrderStatus(req, env, ctx, req.params.id));
adminRouter.patch('/orders/:id/vendor', perm('orders.assign'), (req, env, ctx) => handleAdminPatchOrderVendor(req, env, ctx, req.params.id));
adminRouter.patch('/orders/:id/delivery', perm('orders.edit'), handleUpdateOrderDelivery);
adminRouter.get('/orders/:id', perm('orders.view'), (req, env, ctx) => handleAdminGetOrder(req, env, ctx, req.params.id));
adminRouter.get('/orders', perm('orders.view'), handleAdminGetOrders);

// Delivery Schedule
adminRouter.get('/delivery-schedule', perm('settings.view'), handleGetAdminDeliverySchedule);
adminRouter.put('/delivery-schedule', perm('settings.manage'), handleUpdateAdminDeliverySchedule);

// Representative-scoped order routes (representative role only)
adminRouter.get('/representative/orders', perm('representative.orders.view'), handleAdminGetOrders);
adminRouter.get('/representative/orders/:id', perm('representative.orders.view'), (req, env, ctx) => handleAdminGetOrder(req, env, ctx, req.params.id));
adminRouter.patch('/representative/orders/:id/status', perm('representative.orders.update_status'), (req, env, ctx) => handleAdminPatchOrderStatus(req, env, ctx, req.params.id));

// Representative management (admin only)
adminRouter.get('/representatives', perm('representatives.manage'), handleGetRepresentatives);
adminRouter.post('/representatives', perm('representatives.manage'), handlePostRepresentative);
adminRouter.patch('/representatives/:id', perm('representatives.manage'), (req, env, ctx) => handlePatchRepresentative(req, env, ctx, req.params.id));
adminRouter.patch('/representatives/:id/status', perm('representatives.manage'), (req, env, ctx) => handlePatchRepresentativeStatus(req, env, ctx, req.params.id));
adminRouter.delete('/representatives/:id', perm('representatives.manage'), (req, env, ctx) => handleDeleteRepresentative(req, env, ctx, req.params.id));
adminRouter.post('/representatives/:id/reset-password', perm('representatives.manage'), (req, env, ctx) => handleResetRepresentativePassword(req, env, ctx, req.params.id));
adminRouter.get('/representatives/:id/scopes', perm('representatives.manage'), (req, env, ctx) => handleGetRepresentativeScopes(req, env, ctx, req.params.id));
adminRouter.post('/representatives/:id/scopes', perm('representatives.manage'), (req, env, ctx) => handlePostRepresentativeScope(req, env, ctx, req.params.id));
adminRouter.delete('/representatives/:id/scopes/:scopeId', perm('representatives.manage'), (req, env, ctx) => handleDeleteRepresentativeScope(req, env, ctx, req.params.id, req.params.scopeId));

// Oversized File Requests
adminRouter.get('/oversized-requests', perm('orders.view'), handleAdminGetOversizedRequests);
adminRouter.put('/oversized-requests/:id/status', perm('orders.edit'), (req, env, ctx) => handleAdminPatchOversizedRequestStatus(req, env, ctx, req.params.id));

// Documents
adminRouter.get('/documents/:id/access', perm('orders.view'), (req, env, ctx) => handleAdminGetDocumentAccess(req, env, ctx, req.params.id));

// Roles & Team
adminRouter.get('/roles', perm('users.view'), handleGetRoles);
adminRouter.get('/permissions', perm('users.view'), handleGetPermissions);
adminRouter.get('/team', perm('users.view'), handleGetTeam);
adminRouter.post('/team', perm('users.edit'), handlePostTeamMember);

// Sub-Admins / RBAC
adminRouter.get('/admins', perm('admins.manage'), handleGetAdminUsers);
adminRouter.post('/admins', perm('admins.manage'), handlePostAdminUser);
adminRouter.patch('/admins/:id', perm('admins.manage'), (req, env, ctx) => handlePatchAdminUser(req, env, ctx, req.params.id));

// Users
adminRouter.patch('/users/:id/credentials', perm('users.edit'), (req, env, ctx) => handleUpdateUserCredentials(req, env, ctx, req.params.id));
adminRouter.get('/users/suspicious-devices', perm('users.edit'), async (req, env) => {
  const { listSuspiciousDevices } = await import('../middleware/deviceGuard.js');
  return successResponse({ devices: await listSuspiciousDevices(env, 2) });
});
adminRouter.patch('/users/:id/status', perm('users.edit'), (req, env, ctx) => handlePatchUserStatus(req, env, ctx, req.params.id));
adminRouter.get('/users/:id/details', perm('users.view'), (req, env, ctx) => handleGetUserDetails(req, env, ctx, req.params.id));
adminRouter.get('/users/:id', perm('users.view'), (req, env, ctx) => handleGetUserById(req, env, ctx, req.params.id));
adminRouter.get('/users', perm('users.view'), handleGetUsers);

// Academic - Subjects & Branches
adminRouter.get('/academic/subjects', perm('catalog.view'), handleGetSubjects);
adminRouter.post('/academic/subjects', perm('catalog.edit'), handlePostSubject);
adminRouter.delete('/academic/subjects/:id', perm('catalog.edit'), (req, env, ctx) => handleDeleteSubject(req, env, ctx, req.params.id));

adminRouter.get('/academic/branches', perm('catalog.view'), handleGetBranches);
adminRouter.post('/academic/branches', perm('catalog.edit'), handlePostBranch);
adminRouter.patch('/academic/branches/:id', perm('catalog.edit'), (req, env, ctx) => handlePatchBranch(req, env, ctx, req.params.id));

// Academic - Generic Entities
adminRouter.get('/academic/:entity/:id', perm('catalog.view'), (req, env, ctx) => handleGenericGet(req, env, ctx, req.params.entity, req.params.id));
adminRouter.patch('/academic/:entity/:id', perm('catalog.edit'), (req, env, ctx) => handleGenericPatch(req, env, ctx, req.params.entity, req.params.id));
adminRouter.delete('/academic/:entity/:id', perm('catalog.edit'), (req, env, ctx) => handleGenericDelete(req, env, ctx, req.params.entity, req.params.id));
adminRouter.get('/academic/:entity', perm('catalog.view'), (req, env, ctx) => handleGenericGet(req, env, ctx, req.params.entity));
adminRouter.post('/academic/:entity', perm('catalog.edit'), (req, env, ctx) => handleGenericPost(req, env, ctx, req.params.entity));

// Manuals
adminRouter.get('/manuals/:id', perm('catalog.view'), (req, env, ctx) => handleAdminGetManualById(req, env, ctx, req.params.id));
adminRouter.patch('/manuals/:id', perm('catalog.edit'), (req, env, ctx) => handlePatchManual(req, env, ctx, req.params.id));
adminRouter.delete('/manuals/:id', perm('catalog.edit'), (req, env, ctx) => handleDeleteManual(req, env, ctx, req.params.id));
adminRouter.get('/manuals', perm('catalog.view'), handleAdminGetManuals);
adminRouter.post('/manuals', perm('catalog.edit'), handlePostManual);

// FAQs
adminRouter.get('/faqs', perm('settings.view'), handleAdminGetFaqs);
adminRouter.post('/faqs', perm('settings.edit'), handleAdminPostFaq);
adminRouter.patch('/faqs/:id', perm('settings.edit'), (req, env, ctx) => handleAdminPatchFaq(req, env, ctx, req.params.id));
adminRouter.delete('/faqs/:id', perm('settings.edit'), (req, env, ctx) => handleAdminDeleteFaq(req, env, ctx, req.params.id));

// Coupons
adminRouter.get('/coupons', perm('settings.view'), handleAdminGetCoupons);
adminRouter.post('/coupons', perm('settings.edit'), handleAdminPostCoupon);
adminRouter.patch('/coupons/:id', perm('settings.edit'), (req, env, ctx) => handleAdminPatchCoupon(req, env, ctx, req.params.id));

// Offers & Campaigns
adminRouter.get('/offers', perm('settings.view'), handleAdminGetOffers);
adminRouter.post('/offers', perm('settings.edit'), handleAdminPostOffer);
adminRouter.patch('/offers/:id', perm('settings.edit'), (req, env, ctx) => handleAdminPatchOffer(req, env, ctx, req.params.id));

// Settings & Pricing
adminRouter.get('/settings/pricing', perm('settings.view'), handleGetPricingSettings);
adminRouter.patch('/settings/pricing', perm('settings.edit'), handlePatchPricingSettings);
adminRouter.get('/settings/pricing/binding', perm('settings.view'), handleAdminGetBindingRules);
adminRouter.post('/settings/pricing/binding', perm('settings.edit'), handleAdminPostBindingRule);
adminRouter.put('/settings/pricing/binding/:id', perm('settings.edit'), (req, env, ctx) => handleAdminPutBindingRule(req, env, ctx, req.params.id));
adminRouter.delete('/settings/pricing/binding/:id', perm('settings.edit'), (req, env, ctx) => handleAdminDeleteBindingRule(req, env, ctx, req.params.id));
adminRouter.get('/settings', perm('settings.view'), handleGetSettings);
adminRouter.patch('/settings', perm('settings.edit'), handlePatchSettings);

import { handleAdminGetRefunds, handleAdminPostRefund, handleAdminGetStudentRefunds } from './admin.js';
import { 
  handleGetVendorBlintzyPricing, handlePostVendorBlintzyPricing, handlePutVendorBlintzyPricing, handleDeleteVendorBlintzyPricing,
  handleGetEarningsSummary, handleGetEarningsOrders, handleGetOrderRevenue 
} from './admin/revenue.js';

// Payment Gateway, Payments, Revenue & Refunds
adminRouter.get('/payment-gateway/status', perm('payments.view'), handleAdminGetPaymentGatewayStatus);
adminRouter.patch('/payment-gateway', perm('payments.edit'), handleAdminPatchPaymentGateway);
adminRouter.post('/payment-gateway/test', perm('payments.edit'), handleAdminTestPaymentGateway);
adminRouter.get('/payment-gateway/food', perm('payments.view'), handleGetFoodPaymentAccount);
adminRouter.put('/payment-gateway/food', perm('payments.edit'), handlePutFoodPaymentAccount);
adminRouter.post('/payment-gateway/food/test', perm('payments.edit'), handleTestFoodPaymentAccount);
adminRouter.delete('/payment-gateway/food', perm('payments.edit'), handleDeleteFoodPaymentAccount);
adminRouter.get('/payments', perm('payments.view'), handleAdminGetPayments);

// Revenue
adminRouter.get('/pricing/vendor-blintzy', perm('settings.view'), handleGetVendorBlintzyPricing);
adminRouter.post('/pricing/vendor-blintzy', perm('settings.edit'), handlePostVendorBlintzyPricing);
adminRouter.put('/pricing/vendor-blintzy/:id', perm('settings.edit'), (req, env, ctx) => handlePutVendorBlintzyPricing(req, env, ctx, req.params.id));
adminRouter.delete('/pricing/vendor-blintzy/:id', perm('settings.edit'), (req, env, ctx) => handleDeleteVendorBlintzyPricing(req, env, ctx, req.params.id));

adminRouter.get('/earnings/summary', perm('payments.view'), handleGetEarningsSummary);
adminRouter.get('/earnings/orders', perm('payments.view'), handleGetEarningsOrders);
adminRouter.get('/orders/:id/revenue', perm('payments.view'), (req, env, ctx) => handleGetOrderRevenue(req, env, ctx, req.params.id));

adminRouter.get('/refunds', perm('payments.view'), handleAdminGetRefunds);
adminRouter.post('/refunds', perm('payments.edit'), handleAdminPostRefund);
adminRouter.get('/students/:studentId/refunds', perm('users.view'), (req, env, ctx) => handleAdminGetStudentRefunds(req, env, ctx, req.params.studentId));

// Vendors
adminRouter.patch('/vendors/:id/status', perm('vendors.edit'), (req, env, ctx) => handleAdminPatchVendorStatus(req, env, ctx, req.params.id));
adminRouter.post('/vendors/:id/reset-password', perm('vendors.edit'), (req, env, ctx) => handleAdminResetVendorPassword(req, env, ctx, req.params.id));
adminRouter.get('/vendors/:id/stats', perm('vendors.view'), (req, env, ctx) => handleAdminGetVendorStats(req, env, req.params.id));
adminRouter.get('/vendors/:id/orders', perm('vendors.view'), (req, env, ctx) => handleAdminGetVendorOrders(req, env, req.params.id));
adminRouter.get('/vendors/:id/activity', perm('vendors.view'), (req, env, ctx) => handleAdminGetVendorActivity(req, env, req.params.id));
adminRouter.patch('/vendors/:id', perm('vendors.edit'), (req, env, ctx) => handleAdminPatchVendor(req, env, ctx, req.params.id));
adminRouter.get('/vendors/:id', perm('vendors.view'), (req, env, ctx) => handleAdminGetVendor(req, env, req.params.id));
adminRouter.get('/vendors', perm('vendors.view'), handleAdminGetVendors);
adminRouter.post('/vendors', perm('vendors.edit'), handleAdminPostVendor);

// Audit & Content & Exports
adminRouter.get('/referrals', perm('users.view'), handleAdminGetReferrals);
adminRouter.get('/security/device-limit', perm('settings.manage'), handleGetDeviceLimit);
adminRouter.put('/security/device-limit', perm('settings.manage'), handleSetDeviceLimit);
adminRouter.get('/referrals/board', perm('users.view'), handleAdminGetBoard);
adminRouter.put('/referrals/board/:studentId', perm('settings.manage'), (req, env, ctx) => handleAdminSetBoardEntry(req, env, ctx, req.params.studentId));
adminRouter.post('/referrals', perm('settings.manage'), handleAdminCreateReferral);
adminRouter.patch('/referrals/:id', perm('settings.manage'), (req, env, ctx) => handleAdminUpdateReferral(req, env, ctx, req.params.id));
adminRouter.delete('/referrals/:id', perm('settings.manage'), (req, env, ctx) => handleAdminDeleteReferral(req, env, ctx, req.params.id));
adminRouter.get('/referrals/stats', perm('analytics.view'), handleAdminGetReferralStats);
adminRouter.get('/referrals/coins', perm('users.view'), handleAdminGetCoins);
adminRouter.put('/referrals/coins/settings', perm('settings.manage'), handleAdminUpdateCoinSettings);
adminRouter.post('/referrals/coins/adjust', perm('settings.manage'), handleAdminAdjustCoins);
adminRouter.get('/audit', perm('audit.view'), handleAdminGetAuditLogs);
adminRouter.get('/collections', perm('audit.view'), handleAdminGetCollections);
adminRouter.get('/content', perm('content.view'), handleAdminGetContent);
adminRouter.post('/content', perm('content.edit'), handleAdminPostContent);
adminRouter.patch('/content/:id', perm('content.edit'), (req, env, ctx) => handleAdminPatchContent(req, env, ctx, req.params.id));
adminRouter.delete('/content/:id', perm('content.edit'), (req, env, ctx) => handleAdminDeleteContent(req, env, ctx, req.params.id));
adminRouter.post('/content/upload', perm('content.upload'), handleAdminUploadContent);
adminRouter.get('/exports/:type', (req, env, ctx) => perm(`exports.${req.params.type}`)(req, env, ctx).then(err => err || handleAdminGetExports(req, env, req.params.type)));

// ==========================================
// CENTRAL BLINTZY FOOD ADMINISTRATION
// ==========================================
adminRouter.get('/food/overview', fperm('overview'), handleAdminGetFoodOverview);
adminRouter.get('/food/vendors', fperm('*'), handleAdminGetFoodVendors);
adminRouter.get('/food/vendors/:id', fperm('vendors'), (req, env, ctx) => handleAdminGetFoodVendorById(req, env, ctx, req.params.id));
adminRouter.patch('/food/vendors/:id/status', fperm('vendors'), (req, env, ctx) => handleAdminPatchFoodVendorStatus(req, env, ctx, req.params.id));
// Lock / unlock a counter for students (shows "locked" in the app; existing orders are unaffected)
adminRouter.patch('/food/vendors/:id/lock', fperm('vendors'), async (req, env, ctx) => {
  try {
    const { locked, message } = await req.json().catch(() => ({}));
    const v = await env.DB.prepare('SELECT id, name FROM food_vendors WHERE id = ?').bind(req.params.id).first();
    if (!v) return errorResponse('NOT_FOUND', 'Vendor not found', 404);
    const lock = Boolean(locked);
    const note = lock ? (String(message || '').trim().slice(0, 300) || `${v.name} is locked for now and will open soon.`) : '';
    await env.DB.prepare('UPDATE food_vendors SET is_accepting_orders = ?, announcement = ?, updated_at = ? WHERE id = ?')
      .bind(lock ? 0 : 1, note, Date.now(), v.id).run();
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, ctx.admin, lock ? 'vendor_locked' : 'vendor_unlocked', 'vendor', v.id, { name: v.name }, note || 'Vendor unlocked');
    return successResponse({ success: true, vendorId: v.id, locked: lock });
  } catch (err) {
    console.error('Admin vendor lock error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update vendor lock', 500);
  }
});

// Counter staff: open / close their OWN shop (never another counter)
adminRouter.patch('/food/my-shop', fperm('inventory'), async (req, env, ctx) => {
  try {
    const scope = getFoodVendorScope(ctx.admin);
    if (!scope || !scope.length) return errorResponse('FORBIDDEN', 'Only counter staff can use this', 403);
    const { vendorId, locked, message } = await req.json().catch(() => ({}));
    const id = vendorId && scope.includes(String(vendorId)) ? String(vendorId) : scope[0];
    const v = await env.DB.prepare('SELECT id, name FROM food_vendors WHERE id = ?').bind(id).first();
    if (!v) return errorResponse('NOT_FOUND', 'Shop not found', 404);
    const lock = Boolean(locked);
    const note = lock ? (String(message || '').trim().slice(0, 300) || `${v.name} is closed for now and will open soon.`) : '';
    await env.DB.prepare('UPDATE food_vendors SET is_accepting_orders = ?, announcement = ?, updated_at = ? WHERE id = ?')
      .bind(lock ? 0 : 1, note, Date.now(), v.id).run();
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, ctx.admin, lock ? 'vendor_locked' : 'vendor_unlocked', 'vendor', v.id, { name: v.name, by: 'counter_staff' }, note || 'Shop reopened');
    return successResponse({ success: true, vendorId: v.id, locked: lock });
  } catch (err) {
    console.error('my-shop error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update shop', 500);
  }
});

adminRouter.get('/food/orders-export', fperm('orders'), (req, env, ctx) => handleAdminExportFoodOrders(req, env, ctx));
adminRouter.get('/food/issues', fperm('support'), (req, env, ctx) => handleAdminListFoodIssues(req, env, ctx));
adminRouter.patch('/food/issues/:id', fperm('support'), (req, env, ctx) => handleAdminUpdateFoodIssue(req, env, ctx, req.params.id));
// A visitor reserved an order and said they will pay cash. Stall staff take the cash, then accept: only now the order becomes
// a real order (paid, cooking list) and the visitor's token and code appear.
adminRouter.post('/food/orders/:id/accept-cash', fperm(['orders']), async (request, env, context) => {
  try {
    const id = request.params.id;
    const order = await env.DB.prepare('SELECT * FROM food_orders WHERE id = ?').bind(id).first();
    const scope = getFoodVendorScope(context.admin);
    if (!order || (scope && !scope.includes(order.vendor_id))) return errorResponse('NOT_FOUND', 'Order not found', 404);
    if (order.payment_method !== 'CASH_AT_COUNTER') return errorResponse('CONFLICT', 'This order is not a cash order.', 409);
    if (order.order_status !== 'payment_pending') return errorResponse('CONFLICT', 'This order was already accepted or cancelled.', 409);
    const now = Date.now();
    const r = await env.DB.prepare("UPDATE food_orders SET payment_status = 'paid', order_status = 'confirmed', updated_at = ? WHERE id = ? AND order_status = 'payment_pending'").bind(now, id).run();
    if (!r.meta || r.meta.changes !== 1) return errorResponse('CONFLICT', 'This order was already accepted or cancelled.', 409);
    if (order.checkout_id) await env.DB.prepare("UPDATE food_checkouts SET payment_status = 'paid', updated_at = ? WHERE id = ?").bind(now, order.checkout_id).run().catch(() => {});
    return successResponse({ id, token_number: order.token_number, pickup_otp: order.pickup_otp });
  } catch (err) {
    console.error('Accept cash error:', err);
    return errorResponse('SERVER_ERROR', 'Could not accept the order. Please try again.', 500);
  }
});
adminRouter.get('/food/orders', fperm(['orders','pickup']), handleAdminGetFoodOrders);
adminRouter.get('/food/orders/:id', fperm(['orders','pickup']), (req, env, ctx) => handleAdminGetFoodOrderById(req, env, ctx, req.params.id));
adminRouter.post('/food/orders/:id/verify-pickup', fperm(['orders','pickup']), (req, env, ctx) => handleAdminVerifyFoodPickup(req, env, ctx, req.params.id));
adminRouter.patch('/food/orders/:id/cancel', fperm('orders'), (req, env, ctx) => handleAdminCancelFoodOrder(req, env, ctx, req.params.id));
adminRouter.patch('/food/orders/:id/status', fperm('orders'), (req, env, ctx) => handleAdminPatchFoodOrderStatus(req, env, ctx, req.params.id));

adminRouter.get('/food/reconciliation', fperm('reconciliation'), handleAdminGetFoodReconciliation);
adminRouter.get('/food/alerts', fperm('overview'), handleAdminGetFoodAlerts);
adminRouter.post('/food/vendors/create', fperm('vendors'), async (req, env, ctx) => {
  try {
    const { name, email, password, category } = await req.json();
    if (!name || !String(name).trim() || !email) {
      return errorResponse('BAD_REQUEST', 'Vendor name and contact email are required', 400);
    }
    const cleanEmail = String(email).trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      return errorResponse('BAD_REQUEST', 'Please enter a valid email address', 400);
    }
    const cleanName = String(name).trim();
    const vendorType = String(category || 'canteen').toLowerCase();
    if (vendorType !== 'canteen') {
      return errorResponse('BAD_REQUEST', "Only canteen counters can be created right now", 400);
    }
    const dup = await env.DB.prepare('SELECT id FROM food_vendors WHERE LOWER(owner_email) = ? OR LOWER(name) = LOWER(?) LIMIT 1').bind(cleanEmail, cleanName).first();
    if (dup) {
      return errorResponse('CONFLICT', 'A food vendor with this name or email already exists', 409);
    }

    // Counters are run from the admin panel (no vendor portal), so a login is not needed.
    const authUserId = `fv_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO vendors (id, name, email, created_at) VALUES (?, ?, ?, ?)').bind(authUserId, cleanName, cleanEmail, now),
      env.DB.prepare(
        "INSERT INTO food_vendors (id, name, vendor_type, counter_location, owner_email, status, onboarding_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'approved', ?, ?)"
      ).bind(authUserId, cleanName, vendorType, `${cleanName} Counter`, cleanEmail, now, now),
    ]);
    const inserted = await env.DB.prepare('SELECT * FROM food_vendors WHERE id = ?').bind(authUserId).first();
    if (!inserted) {
      return errorResponse('SERVER_ERROR', 'Vendor insert did not persist in food_vendors', 500);
    }
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_vendor_created', 'vendor', authUserId, { name: cleanName, email: cleanEmail, type: vendorType });
    return successResponse({ vendor: inserted }, 201);
  } catch (err) {
    console.error('Create food vendor error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create food vendor', 500);
  }
});
adminRouter.delete('/food/vendors/:vendorId', fperm('vendors'), async (req, env, ctx) => {
  try {
    const vendorId = req.params.vendorId;
    const vendor = await env.DB.prepare('SELECT id, name FROM food_vendors WHERE id = ?').bind(vendorId).first();
    if (!vendor) return errorResponse('NOT_FOUND', 'Vendor not found', 404);
    const orderCount = await env.DB.prepare('SELECT COUNT(*) AS c FROM food_orders WHERE vendor_id = ?').bind(vendorId).first();
    if ((orderCount?.c ?? 0) > 0) {
      return errorResponse('CONFLICT', 'Cannot delete vendor: food orders exist. Suspend the vendor instead (Vendor Management → status).', 409);
    }
    // Atomic cleanup of everything that belongs to this vendor
    await env.DB.batch([
      env.DB.prepare('DELETE FROM food_menu_items WHERE vendor_id = ?').bind(vendorId),
      env.DB.prepare('DELETE FROM food_vendor_staff WHERE vendor_id = ?').bind(vendorId),
      env.DB.prepare('DELETE FROM food_ingredients WHERE vendor_id = ?').bind(vendorId),
      env.DB.prepare('DELETE FROM food_vendors WHERE id = ?').bind(vendorId),
    ]);
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_vendor_deleted', 'vendor', vendorId, { name: vendor.name });
    return successResponse({ deleted: true, id: vendorId });
  } catch (err) {
    console.error('Delete food vendor error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to delete food vendor', 500);
  }
});
adminRouter.post('/food/vendors/:vendorId/link-all-items', fperm('vendors'), async (req, env) => {
  try {
    const vendorId = req.params.vendorId;
    const now = Date.now();
    const res = await env.DB.prepare('UPDATE food_menu_items SET vendor_id = ?, updated_at = ? WHERE vendor_id IS NULL OR vendor_id = ?').bind(vendorId, now, vendorId).run();
    return successResponse({ vendorId, linkedItems: res?.meta?.changes ?? 0 });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to link food items', 500);
  }
});
adminRouter.get('/food/menu-items', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    const scope = getFoodVendorScope(ctx.admin);
    await ensureMenuSortColumn(env.DB);
    await ensureComboColumn(env.DB);
    await ensurePreorderColumn(env.DB);
    const priceWin = await getPricingWindow(env.DB);
    const sales = await getDishSalesMap(env.DB).catch(() => ({}));
    const { results } = await env.DB.prepare(
      `SELECT id, vendor_id, name, description, dietary, image, category_id, price, preorder_price, stock, is_available, sort_order, combo_items FROM food_menu_items ${scope ? `WHERE vendor_id IN (${scope.map(() => '?').join(',')})` : ''} ORDER BY name ASC`
    ).bind(...(scope || [])).all();
    return successResponse({ items: (results || []).map((r) => ({ ...r, sold_30d: sales[r.id] || 0, price_phase: priceInfo(r, priceWin).pricePhase, live_price: priceInfo(r, priceWin).price })), eventDayAt: priceWin.eventDayAt });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to list food items', 500);
  }
});
// ---- Pickup time slots (owner: any counter or all counters; counter staff: only their own counter) ----
adminRouter.get('/food/pickup-slots', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    const scope = getFoodVendorScope(ctx.admin);
    return successResponse({ slots: await listAdminSlots(env.DB, { scope }) });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to load slots', 500);
  }
});
adminRouter.post('/food/pickup-slots', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    await ensurePickupSlotSchema(env.DB);
    const body = await req.json().catch(() => ({}));
    const scope = getFoodVendorScope(ctx.admin);
    let vendorId = body.vendorId ? String(body.vendorId) : null;
    if (scope) {
      if (!vendorId && scope.length === 1) vendorId = scope[0];
      if (!vendorId || !scope.includes(vendorId)) return errorResponse('FORBIDDEN', 'You can only add slots for your own counter', 403);
    }
    const err = validateSlotInput(body);
    if (err) return errorResponse('BAD_REQUEST', err, 400);
    if (vendorId) {
      const v = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ?').bind(vendorId).first();
      if (!v) return errorResponse('BAD_REQUEST', 'Counter not found', 400);
    }
    const dup = await env.DB.prepare('SELECT id FROM food_pickup_slots WHERE COALESCE(vendor_id, \'\') = ? AND start_time = ? AND end_time = ?').bind(vendorId || '', body.startTime, body.endTime).first();
    if (dup) return errorResponse('CONFLICT', 'That slot already exists', 409);
    const now = Date.now();
    const id = `slot_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const capacity = body.capacity === '' || body.capacity == null ? null : Number(body.capacity);
    await env.DB.prepare('INSERT INTO food_pickup_slots (id, vendor_id, start_time, end_time, capacity, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').bind(id, vendorId, body.startTime, body.endTime, capacity, now, now).run();
    return successResponse({ id });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to add slot', 500);
  }
});
adminRouter.patch('/food/pickup-slots/:id', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    await ensurePickupSlotSchema(env.DB);
    const slot = await env.DB.prepare('SELECT * FROM food_pickup_slots WHERE id = ?').bind(req.params.id).first();
    const scope = getFoodVendorScope(ctx.admin);
    if (!slot || (scope && (!slot.vendor_id || !scope.includes(slot.vendor_id)))) return errorResponse('NOT_FOUND', 'Slot not found', 404);
    const body = await req.json().catch(() => ({}));
    const next = {
      start: body.startTime ?? slot.start_time,
      end: body.endTime ?? slot.end_time,
      capacity: body.capacity === undefined ? slot.capacity : (body.capacity === '' || body.capacity === null ? null : Number(body.capacity)),
      active: body.isActive === undefined ? slot.is_active : (body.isActive ? 1 : 0),
    };
    const err = validateSlotInput({ startTime: next.start, endTime: next.end, capacity: next.capacity });
    if (err) return errorResponse('BAD_REQUEST', err, 400);
    await env.DB.prepare('UPDATE food_pickup_slots SET start_time = ?, end_time = ?, capacity = ?, is_active = ?, updated_at = ? WHERE id = ?').bind(next.start, next.end, next.capacity, next.active, Date.now(), slot.id).run();
    return successResponse({ success: true });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to update slot', 500);
  }
});
adminRouter.delete('/food/pickup-slots/:id', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    await ensurePickupSlotSchema(env.DB);
    const slot = await env.DB.prepare('SELECT * FROM food_pickup_slots WHERE id = ?').bind(req.params.id).first();
    const scope = getFoodVendorScope(ctx.admin);
    if (!slot || (scope && (!slot.vendor_id || !scope.includes(slot.vendor_id)))) return errorResponse('NOT_FOUND', 'Slot not found', 404);
    await env.DB.prepare('DELETE FROM food_pickup_slots WHERE id = ?').bind(slot.id).run();
    return successResponse({ success: true });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to delete slot', 500);
  }
});

// Save the display order: body { itemIds: [first, second, third, ...] }. Listed dishes get positions 1..n; unlisted dishes
// in the caller's scope are un-pinned (they fall back to best-seller order).
adminRouter.put('/food/menu-order', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    await ensureMenuSortColumn(env.DB);
    const body = await req.json().catch(() => ({}));
    const ids = [...new Set((Array.isArray(body.itemIds) ? body.itemIds : []).map(String))];
    if (ids.length > 60) return errorResponse('BAD_REQUEST', 'Pin at most 60 dishes', 400);
    const scope = getFoodVendorScope(ctx.admin);
    if (ids.length) {
      const { results } = await env.DB.prepare(`SELECT id, vendor_id FROM food_menu_items WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
      if ((results || []).length !== ids.length) return errorResponse('BAD_REQUEST', 'Some dishes were not found', 400);
      if (scope && results.some((r) => !scope.includes(r.vendor_id))) return errorResponse('FORBIDDEN', 'You can only order your own counter\'s dishes', 403);
    }
    const stmts = [env.DB.prepare(`UPDATE food_menu_items SET sort_order = NULL ${scope ? `WHERE vendor_id IN (${scope.map(() => '?').join(',')})` : ''}`).bind(...(scope || []))];
    ids.forEach((id, i) => stmts.push(env.DB.prepare('UPDATE food_menu_items SET sort_order = ?, updated_at = ? WHERE id = ?').bind(i + 1, Date.now(), id)));
    await env.DB.batch(stmts);
    invalidateFoodProductsCache();
    return successResponse({ success: true, pinned: ids.length });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to save order', 500);
  }
});
adminRouter.patch('/food/menu-items/:itemId/vendor', fperm('vendors'), async (req, env) => {
  try {
    const { vendorId } = await req.json();
    if (!vendorId) return errorResponse('BAD_REQUEST', 'vendorId is required', 400);
    const v = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ?').bind(vendorId).first();
    if (!v) return errorResponse('NOT_FOUND', 'Vendor not found', 404);
    const r = await env.DB.prepare('UPDATE food_menu_items SET vendor_id = ?, updated_at = ? WHERE id = ?')
      .bind(vendorId, Date.now(), req.params.itemId)
      .run();
    if (r?.meta?.changes === 0) return errorResponse('NOT_FOUND', 'Menu item not found', 404);
    invalidateFoodProductsCache();
    return successResponse({ itemId: req.params.itemId, vendorId });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to link food item', 500);
  }
});
const FOOD_DIETARY = ['veg', 'non-veg', 'egg'];
import { ensureComboColumn, validateComboItems, parseComboItems } from '../services/foodComboService.js';
import { ensurePreorderColumn, getPricingWindow, priceInfo, parsePreorderPrice } from '../services/foodPricingService.js';
const FOOD_CATEGORIES = ['biryani', 'fried-rice', 'noodles', 'starters', 'pizza', 'sides', 'snacks', 'beverages', 'desserts', 'chaat', 'rolls', 'burgers', 'south-indian', 'chinese', 'ice-cream', 'meals', 'fast-food', 'sweets'];
adminRouter.patch('/food/menu-items/:itemId', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    const itemId = req.params.itemId;
    const { name, description, price, preorderPrice, category_id, vendorId, stock, is_available, dietary, image, comboItems } = await req.json();
    await ensurePreorderColumn(env.DB);
    const before = await env.DB.prepare('SELECT vendor_id, stock FROM food_menu_items WHERE id = ?').bind(itemId).first();
    const scope = getFoodVendorScope(ctx.admin);
    if (scope) {
      const own = await env.DB.prepare('SELECT vendor_id FROM food_menu_items WHERE id = ?').bind(itemId).first();
      if (!own || !scope.includes(own.vendor_id)) return errorResponse('NOT_FOUND', 'Menu item not found', 404);
      if (vendorId !== undefined) return errorResponse('FORBIDDEN', 'You cannot move items to another counter', 403);
    }
    const updates = [];
    const params = [];
    if (name !== undefined) {
      const n = String(name).trim();
      if (n.length < 2 || n.length > 60) return errorResponse('BAD_REQUEST', 'Dish name must be 2 to 60 characters', 400);
      updates.push('name = ?'); params.push(n);
    }
    if (dietary !== undefined) {
      if (!FOOD_DIETARY.includes(dietary)) return errorResponse('BAD_REQUEST', 'Type must be veg, non-veg or egg', 400);
      updates.push('dietary = ?'); params.push(dietary);
    }
    if (description !== undefined) { updates.push('description = ?'); params.push(description); }
    if (price !== undefined) {
      const numPrice = Number(price);
      if (isNaN(numPrice) || numPrice < 1 || numPrice > 5000) return errorResponse('BAD_REQUEST', 'Price must be between 1 and 5000', 400);
      updates.push('price = ?'); params.push(numPrice);
    }
    if (preorderPrice !== undefined || price !== undefined) {
      // The pre-order price can never be above the event-day price: re-check against the price that will be saved
      const cur = await env.DB.prepare('SELECT price, preorder_price FROM food_menu_items WHERE id = ?').bind(itemId).first();
      const eventPrice = price !== undefined ? Number(price) : cur?.price;
      const pre = preorderPrice !== undefined ? parsePreorderPrice(preorderPrice, eventPrice) : (cur?.preorder_price != null && Number(cur.preorder_price) > Number(eventPrice) ? { error: 'Event day price cannot be lower than the pre-order price. Lower or clear the pre-order price first.' } : { skip: true });
      if (pre.error) return errorResponse('BAD_REQUEST', pre.error, 400);
      if (!pre.skip) { updates.push('preorder_price = ?'); params.push(pre.value); }
    }
    if (category_id !== undefined) {
      if (category_id && !FOOD_CATEGORIES.includes(category_id)) return errorResponse('BAD_REQUEST', 'Pick a valid category', 400);
      updates.push('category_id = ?'); params.push(category_id);
    }
    if (image !== undefined) {
      const img = image ? String(image).trim() : '';
      if (img && !/^(https?:\/\/|\/)/.test(img)) return errorResponse('BAD_REQUEST', 'Invalid image link', 400);
      updates.push('image = ?'); params.push(img || null);
    }
    if (vendorId !== undefined) {
      const v = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ?').bind(vendorId).first();
      if (!v) return errorResponse('NOT_FOUND', 'Vendor not found', 404);
      updates.push('vendor_id = ?'); params.push(vendorId);
    }
    if (stock !== undefined) {
      const numStock = Number(stock);
      if (!Number.isInteger(numStock) || numStock < 0 || numStock > 999) return errorResponse('BAD_REQUEST', 'Stock must be a whole number from 0 to 999', 400);
      updates.push('stock = ?'); params.push(numStock);
    }
    if (is_available !== undefined) { updates.push('is_available = ?'); params.push(is_available ? 1 : 0); }
    if (comboItems !== undefined) {
      await ensureComboColumn(env.DB);
      if (!Array.isArray(comboItems) || comboItems.length === 0) { updates.push('combo_items = ?'); params.push(null); }
      else {
        const own = await env.DB.prepare('SELECT vendor_id FROM food_menu_items WHERE id = ?').bind(itemId).first();
        const combo = await validateComboItems(env.DB, vendorId || own?.vendor_id, comboItems, itemId);
        if (combo.error) return errorResponse('BAD_REQUEST', combo.error, 400);
        updates.push('combo_items = ?'); params.push(JSON.stringify(combo.items));
        if (dietary === undefined) { updates.push('dietary = ?'); params.push(combo.dietary); }
      }
    }
    if (updates.length === 0) return errorResponse('BAD_REQUEST', 'No fields to update', 400);
    updates.push('updated_at = ?');
    params.push(Date.now(), itemId);
    await env.DB.prepare(`UPDATE food_menu_items SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
    const item = await env.DB.prepare('SELECT * FROM food_menu_items WHERE id = ?').bind(itemId).first();
    if (!item) return errorResponse('NOT_FOUND', 'Menu item not found', 404);
    if (stock !== undefined && before && Number(before.stock) !== item.stock) {
      await env.DB.prepare(`INSERT INTO food_inventory_logs (id, vendor_id, product_id, change_amount, new_stock, reason, created_at) VALUES (?, ?, ?, ?, ?, 'manual_adjustment', ?)`)
        .bind(`inv_${crypto.randomUUID().replace(/-/g, '')}`, item.vendor_id, itemId, item.stock - Number(before.stock), item.stock, Date.now()).run().catch(() => {});
    }
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_menu_item_updated', 'menu_item', itemId, { fields: updates.filter((u) => u !== 'updated_at = ?').map((u) => u.split(' ')[0]) });
    return successResponse({ item });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to update food menu item', 500);
  }
});

adminRouter.delete('/food/menu-items/:itemId', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    const row = await env.DB.prepare('SELECT id, vendor_id, name FROM food_menu_items WHERE id = ?').bind(req.params.itemId).first();
    const scope = getFoodVendorScope(ctx.admin);
    if (!row || (scope && !scope.includes(row.vendor_id))) return errorResponse('NOT_FOUND', 'Menu item not found', 404);
    await ensureComboColumn(env.DB);
    const inCombo = ((await env.DB.prepare('SELECT name, combo_items FROM food_menu_items WHERE vendor_id = ? AND combo_items IS NOT NULL').bind(row.vendor_id).all()).results || [])
      .find((c) => parseComboItems(c.combo_items).some((x) => x.id === row.id));
    if (inCombo) return errorResponse('CONFLICT', `"${row.name}" is part of the combo "${inCombo.name}". Remove it from the combo (or delete the combo) first.`, 409);
    await env.DB.prepare('DELETE FROM food_menu_items WHERE id = ?').bind(row.id).run();
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_menu_item_deleted', 'menu_item', row.id, { name: row.name, vendorId: row.vendor_id });
    return successResponse({ deleted: true, id: row.id });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to delete dish', 500);
  }
});
// Food money (stall earnings, BLINTZY share, payouts). Staff are limited to their own stalls inside the handlers.
adminRouter.get('/food/money/summary', fperm('*'), handleMoneySummary);
adminRouter.get('/food/money/orders', fperm('*'), handleMoneyOrders);
adminRouter.get('/food/money/payouts', fperm('*'), handleMoneyPayouts);
adminRouter.post('/food/money/payouts', fperm('*'), handleCreatePayout);
adminRouter.post('/food/money/payouts/:id/void', fperm('*'), (req, env, ctx) => handleVoidPayout(req, env, ctx, req.params.id));
adminRouter.get('/food/money/fee', fperm('*'), handleGetPlatformFee);
adminRouter.put('/food/money/fee', fperm('*'), handleSetPlatformFee);
adminRouter.get('/food/coupons', fperm(['inventory','vendors']), handleListFoodCouponsAdmin);
adminRouter.post('/food/coupons', fperm(['inventory','vendors']), handleCreateFoodCoupon);
adminRouter.patch('/food/coupons/:id', fperm(['inventory','vendors']), (req, env, ctx) => handlePatchFoodCoupon(req, env, ctx, req.params.id));
adminRouter.delete('/food/coupons/:id', fperm(['inventory','vendors']), (req, env, ctx) => handleDeleteFoodCoupon(req, env, ctx, req.params.id));
adminRouter.post('/food/upload-image', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    const { dataUrl } = await req.json();
    const m = /^data:(image\/(?:webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) return errorResponse('BAD_REQUEST', 'Send a WebP, JPEG or PNG image', 400);
    if (m[2].length > 420000) return errorResponse('BAD_REQUEST', 'Image is too large (max ~300 KB after compression)', 413);
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS food_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, uploaded_by TEXT, created_at INTEGER NOT NULL)').run();
    const id = `img_${crypto.randomUUID().replace(/-/g, '')}`;
    await env.DB.prepare('INSERT INTO food_images (id, mime, data, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, m[1], m[2], ctx.admin.id, Date.now()).run();
    return successResponse({ url: `${new URL(req.url).origin}/api/food/img/${id}` }, 201);
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Upload failed', 500);
  }
});
adminRouter.post('/food/menu-items', fperm(['inventory','vendors']), async (req, env, ctx) => {
  try {
    const { vendorId, name: rawName, description, price, preorderPrice, category_id, stock, is_available, image, dietary, comboItems } = await req.json();
    await ensurePreorderColumn(env.DB);
    const name = String(rawName || '').trim();
    if (!vendorId || !name) return errorResponse('BAD_REQUEST', 'vendorId and name are required', 400);
    if (name.length < 2 || name.length > 60) return errorResponse('BAD_REQUEST', 'Dish name must be 2 to 60 characters', 400);
    const diet = dietary || 'veg';
    if (!FOOD_DIETARY.includes(diet)) return errorResponse('BAD_REQUEST', 'Type must be veg, non-veg or egg', 400);
    if (category_id && !FOOD_CATEGORIES.includes(category_id)) return errorResponse('BAD_REQUEST', 'Pick a valid category', 400);
    const scopeIds = getFoodVendorScope(ctx.admin);
    if (scopeIds && !scopeIds.includes(vendorId)) return errorResponse('FORBIDDEN', 'You can only add items to your own counter', 403);
    const vendorRow = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ?').bind(vendorId).first();
    if (!vendorRow) return errorResponse('NOT_FOUND', 'Vendor not found', 404);
    const numPrice = Number(price || 0);
    if (isNaN(numPrice) || numPrice < 1 || numPrice > 5000) return errorResponse('BAD_REQUEST', 'Price must be between 1 and 5000', 400);
    const pre = parsePreorderPrice(preorderPrice, numPrice);
    if (pre.error) return errorResponse('BAD_REQUEST', pre.error, 400);
    const numStock = Number(stock || 0);
    if (!Number.isInteger(numStock) || numStock < 0 || numStock > 999) return errorResponse('BAD_REQUEST', 'Stock must be a whole number from 0 to 999', 400);
    const dup = await env.DB.prepare('SELECT id FROM food_menu_items WHERE vendor_id = ? AND LOWER(name) = LOWER(?)').bind(vendorId, name).first();
    if (dup) return errorResponse('CONFLICT', 'This counter already has a dish with that name', 409);
    const id = `fmi_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = Date.now();
    await ensureComboColumn(env.DB);
    let combo = null;
    if (Array.isArray(comboItems) && comboItems.length) {
      combo = await validateComboItems(env.DB, vendorId, comboItems);
      if (combo.error) return errorResponse('BAD_REQUEST', combo.error, 400);
    }
    await env.DB.prepare(`
      INSERT INTO food_menu_items (id, vendor_id, name, description, price, preorder_price, category_id, dietary, stock, is_available, image, combo_items, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, vendorId, name, description || '', numPrice, pre.skip ? null : pre.value, category_id || 'sides', combo ? combo.dietary : diet, numStock, is_available === false ? 0 : 1, image || null, combo ? JSON.stringify(combo.items) : null, now, now).run();
    const item = await env.DB.prepare('SELECT * FROM food_menu_items WHERE id = ?').bind(id).first();
    invalidateFoodProductsCache();
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_menu_item_created', 'menu_item', id, { name, vendorId, price: numPrice });
    return successResponse({ item }, 201);
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to create food menu item', 500);
  }
});

// ---------------------------------------------------------------------------
// Food Hub staff (restricted sub-admins).  Super-admin only (admins.manage).
// Stored on admin_users: role='sub_admin', permissions=["food","food.orders",...]
// ---------------------------------------------------------------------------
const FOOD_TABS = ['overview', 'vendors', 'orders', 'pickup', 'inventory', 'reconciliation', 'ratings', 'support', 'analytics', 'audit'];

function foodStaffTabsFromPermissions(perms) {
  const listed = perms.filter((p) => p.startsWith('food.')).map((p) => p.slice(5)).filter((t) => FOOD_TABS.includes(t));
  return listed.length ? listed : FOOD_TABS;
}
const SCOPED_TABS = ['orders', 'pickup', 'inventory', 'ratings', 'support'];
function foodVendorIdsFromPermissions(perms) {
  return perms.filter((p) => p.startsWith('foodvendor:')).map((p) => p.slice(11));
}
// vendorIds = counters this person is limited to (empty = all counters)
function buildFoodPermissions(tabs, vendorIds = []) {
  const ids = [...new Set((Array.isArray(vendorIds) ? vendorIds : []).map(String).filter(Boolean))];
  let clean = [...new Set((Array.isArray(tabs) ? tabs : []).map(String).filter((t) => FOOD_TABS.includes(t)))];
  if (ids.length) clean = clean.filter((t) => SCOPED_TABS.includes(t)); // counter staff never see money/analytics/other counters
  return ['food', ...clean.map((t) => `food.${t}`), ...ids.map((v) => `foodvendor:${v}`)];
}
async function validVendorIds(env, vendorIds) {
  const ids = [...new Set((Array.isArray(vendorIds) ? vendorIds : []).map(String).filter(Boolean))];
  for (const id of ids) {
    const v = await env.DB.prepare('SELECT id FROM food_vendors WHERE id = ?').bind(id).first();
    if (!v) return { error: `Counter ${id} does not exist` };
  }
  return { ids };
}
async function supabaseAdminCall(env, method, path, body) {
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/admin/${path}`, {
    method,
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}
function isFoodStaffRow(r) {
  try { return String(r.role).toLowerCase() === 'sub_admin' && (JSON.parse(r.permissions || '[]') || []).includes('food'); } catch { return false; }
}

adminRouter.get('/food/staff', perm('admins.manage'), async (req, env) => {
  try {
    const { results } = await env.DB.prepare('SELECT id, email, name, role, permissions, status, created_at FROM admin_users ORDER BY created_at DESC').all();
    const staff = (results || []).filter(isFoodStaffRow).map((r) => {
      const perms = JSON.parse(r.permissions || '[]');
      return { id: r.id, email: r.email, name: r.name, status: r.status, createdAt: r.created_at, tabs: foodStaffTabsFromPermissions(perms), allTabs: !perms.some((p) => p.startsWith('food.')), vendorIds: foodVendorIdsFromPermissions(perms) };
    });
    return successResponse({ staff, availableTabs: FOOD_TABS });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to load food staff', 500);
  }
});

adminRouter.post('/food/staff', perm('admins.manage'), async (req, env, ctx) => {
  try {
    const { name, email, password, tabs, vendorIds } = await req.json();
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) return errorResponse('BAD_REQUEST', 'Please enter a valid email address', 400);
    if (!password || String(password).length < 8) return errorResponse('BAD_REQUEST', 'Password must be at least 8 characters', 400);
    const vv = await validVendorIds(env, vendorIds);
    if (vv.error) return errorResponse('BAD_REQUEST', vv.error, 400);
    const perms = buildFoodPermissions(tabs, vv.ids);
    if (!perms.some((p) => p.startsWith('food.'))) return errorResponse('BAD_REQUEST', vv.ids.length ? 'Pick at least one tab (counter staff can use Orders, Pickup Desk, Stock, Ratings, Support)' : 'Select at least one Food Hub tab for this person', 400);
    const displayName = String(name || cleanEmail.split('@')[0]).trim().slice(0, 80);

    const dup = await env.DB.prepare('SELECT id FROM admin_users WHERE LOWER(email) = ?').bind(cleanEmail).first();
    if (dup) return errorResponse('CONFLICT', 'An admin with this email already exists', 409);

    const auth = await createSupabaseAuthUser(env, { email: cleanEmail, password, fullName: displayName, role: 'sub_admin' });
    if (auth.error) return errorResponse('BAD_REQUEST', auth.error, auth.status || 400);
    const now = Date.now();
    try {
      await env.DB.prepare(
        "INSERT INTO admin_users (id, email, name, status, role, permissions, created_at, updated_at) VALUES (?, ?, ?, 'active', 'sub_admin', ?, ?, ?)"
      ).bind(auth.id, cleanEmail, displayName, JSON.stringify(perms), now, now).run();
    } catch (dbErr) {
      await supabaseAdminCall(env, 'DELETE', `users/${auth.id}`).catch(() => {});
      throw dbErr;
    }
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_staff_created', 'admin', auth.id, { email: cleanEmail, tabs: perms.slice(1) });
    return successResponse({ staff: { id: auth.id, email: cleanEmail, name: displayName, tabs: foodStaffTabsFromPermissions(perms) } }, 201);
  } catch (err) {
    console.error('Create food staff error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create food staff account', 500);
  }
});

adminRouter.patch('/food/staff/:id', perm('admins.manage'), async (req, env, ctx) => {
  try {
    const row = await env.DB.prepare('SELECT id, email, role, permissions FROM admin_users WHERE id = ?').bind(req.params.id).first();
    if (!row || !isFoodStaffRow(row)) return errorResponse('NOT_FOUND', 'Food staff account not found', 404);
    const { name, tabs, status, password, vendorIds } = await req.json();
    const now = Date.now();
    if (tabs !== undefined || vendorIds !== undefined) {
      const current = JSON.parse(row.permissions || '[]');
      const vv = await validVendorIds(env, vendorIds !== undefined ? vendorIds : foodVendorIdsFromPermissions(current));
      if (vv.error) return errorResponse('BAD_REQUEST', vv.error, 400);
      const perms = buildFoodPermissions(tabs !== undefined ? tabs : foodStaffTabsFromPermissions(current), vv.ids);
      if (!perms.some((p) => p.startsWith('food.'))) return errorResponse('BAD_REQUEST', 'Select at least one Food Hub tab', 400);
      await env.DB.prepare('UPDATE admin_users SET permissions = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(perms), now, row.id).run();
    }
    if (name !== undefined) await env.DB.prepare('UPDATE admin_users SET name = ?, updated_at = ? WHERE id = ?').bind(String(name).trim().slice(0, 80), now, row.id).run();
    if (status !== undefined) {
      if (!['active', 'blocked'].includes(status)) return errorResponse('BAD_REQUEST', "status must be 'active' or 'blocked'", 400);
      await env.DB.prepare('UPDATE admin_users SET status = ?, updated_at = ? WHERE id = ?').bind(status, now, row.id).run();
    }
    if (password !== undefined && password !== '') {
      if (String(password).length < 8) return errorResponse('BAD_REQUEST', 'Password must be at least 8 characters', 400);
      const r = await supabaseAdminCall(env, 'PUT', `users/${row.id}`, { password });
      if (!r.ok) return errorResponse('BAD_REQUEST', r.json?.msg || 'Could not change password', 502);
    }
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_staff_updated', 'admin', row.id, { email: row.email, changed: Object.keys({ tabs, name, status, password }).filter((k) => ({ tabs, name, status, password })[k] !== undefined && k !== 'password').concat(password ? ['password'] : []) });
    return successResponse({ updated: true });
  } catch (err) {
    console.error('Update food staff error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update food staff account', 500);
  }
});

adminRouter.delete('/food/staff/:id', perm('admins.manage'), async (req, env, ctx) => {
  try {
    const row = await env.DB.prepare('SELECT id, email, role, permissions FROM admin_users WHERE id = ?').bind(req.params.id).first();
    if (!row || !isFoodStaffRow(row)) return errorResponse('NOT_FOUND', 'Food staff account not found', 404);
    if (row.id === ctx.admin.id) return errorResponse('BAD_REQUEST', 'You cannot delete your own account', 400);
    const r = await supabaseAdminCall(env, 'DELETE', `users/${row.id}`);
    if (!r.ok && r.status !== 404) return errorResponse('BAD_REQUEST', r.json?.msg || 'Could not remove the login account', 502);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM admin_user_roles WHERE admin_id = ?').bind(row.id),
      env.DB.prepare('DELETE FROM admin_users WHERE id = ?').bind(row.id)
    ]);
    await logAdminFoodAudit(env.DB, ctx.admin, 'food_staff_deleted', 'admin', row.id, { email: row.email });
    return successResponse({ deleted: true, id: row.id });
  } catch (err) {
    console.error('Delete food staff error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to delete food staff account', 500);
  }
});

// ---- KREYA'27 fest hub (owner / 'kreya' permission). Stalls are food counters flagged event_scope='kreya27'. ----
adminRouter.get('/kreya27/overview', perm('kreya'), handleAdminKreyaOverview);
adminRouter.post('/kreya27/stalls', perm('kreya'), handleAdminKreyaCreateStall);
adminRouter.patch('/kreya27/stalls/:id', perm('kreya'), (req, env, ctx) => handleAdminKreyaUpdateStall(req, env, ctx, req.params.id));
adminRouter.post('/kreya27/ordering', perm('kreya'), handleAdminKreyaSetOrdering);
adminRouter.post('/kreya27/stall-order', perm('kreya'), handleAdminKreyaSetStallOrder);
adminRouter.get('/kreya27/orders', perm('kreya'), handleAdminKreyaOrders);
adminRouter.get('/kreya27/export', perm('kreya'), handleAdminKreyaExport);
adminRouter.get('/kreya27/leaderboard', perm('kreya'), handleAdminKreyaLeaderboard);
adminRouter.get('/kreya27/config', perm('kreya'), handleAdminKreyaGetConfig);
adminRouter.put('/kreya27/config', perm('kreya'), handleAdminKreyaSaveConfig);

// Ratings & reviews overview (Food Hub -> Ratings tab)
adminRouter.get('/food/ratings', fperm('ratings'), async (req, env, ctx) => {
  try {
    const rScope = getFoodVendorScope(ctx.admin);
    const reqVendor = new URL(req.url).searchParams.get('vendorId');
    const vendorId = rScope ? (reqVendor && rScope.includes(reqVendor) ? reqVendor : null) : reqVendor;
    const scopeIn = rScope ? `r.vendor_id IN (${rScope.map(() => '?').join(',')})` : '';
    const where = vendorId ? 'WHERE r.vendor_id = ?' : (scopeIn ? `WHERE ${scopeIn}` : '');
    const bind = vendorId ? [vendorId] : (rScope || []);
    const recent = await env.DB.prepare(`
      SELECT r.id, r.order_id, r.vendor_id, r.rating, r.comment, r.created_at,
             o.order_number, o.token_number, o.student_name, v.name AS vendor_name
      FROM food_order_ratings r
      LEFT JOIN food_orders o ON o.id = r.order_id
      LEFT JOIN food_vendors v ON v.id = r.vendor_id
      ${where}
      ORDER BY r.created_at DESC LIMIT 100
    `).bind(...bind).all();
    const perVendor = await env.DB.prepare(`
      SELECT r.vendor_id, COALESCE(v.name, r.vendor_id) AS vendor_name, COUNT(*) AS count, ROUND(AVG(r.rating), 2) AS avg,
             SUM(CASE WHEN r.rating <= 2 THEN 1 ELSE 0 END) AS low
      FROM food_order_ratings r LEFT JOIN food_vendors v ON v.id = r.vendor_id
      ${scopeIn ? `WHERE ${scopeIn}` : ''}
      GROUP BY r.vendor_id ORDER BY avg ASC
    `).bind(...(rScope || [])).all();
    return successResponse({ recent: recent.results || [], vendors: perVendor.results || [] });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to load ratings', 500);
  }
});

adminRouter.get('/food/upi-payments', fperm('reconciliation'), async (req, env) => {
  const status = new URL(req.url).searchParams.get('status') || 'PENDING_VERIFICATION';
  return successResponse({ payments: await listFoodUtrPayments(env.DB, status) });
});
adminRouter.post('/food/upi-payments/:paymentId/review', fperm('reconciliation'), async (req, env, ctx) => {
  try {
    const { decision, reason } = await req.json();
    const res = await reviewFoodUtrPayment(env.DB, {
      paymentId: req.params.paymentId,
      decision,
      reason,
      adminId: ctx.admin?.id || 'admin'
    });
    return successResponse(res);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
});
adminRouter.post('/food/reconciliation/settle', fperm('reconciliation'), handleAdminPostFoodSettlement);

adminRouter.get('/food/analytics', fperm('analytics'), handleAdminGetFoodAnalytics);

adminRouter.get('/food/inventory', fperm('inventory'), handleAdminGetFoodInventory);
adminRouter.get('/food/inventory/logs', fperm('inventory'), handleAdminGetFoodInventoryLogs);
adminRouter.post('/food/inventory/adjust', fperm('inventory'), handleAdminAdjustFoodInventory);

adminRouter.get('/food/audit-logs', fperm('audit'), handleAdminGetFoodAuditLogs);

