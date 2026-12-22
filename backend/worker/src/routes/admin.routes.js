import { Router } from '../core/Router.js';
import { listFoodUtrPayments, reviewFoodUtrPayment } from '../services/foodUpiService.js';
import { successResponse, errorResponse } from '../utils/response.js';
import { verifyAdminAuth, requirePermission } from '../middleware/adminAuth.js';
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
  handleAdminGetPayments, handleAdminGetVendors, handleAdminGetAuditLogs, handleAdminGetCollections, handleAdminGetMessOverview, handleAdminPatchMessSchedule, handleAdminGetMessAudit, handleAdminGetAnalytics,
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
import { handleAdminGetReferrals, handleAdminGetReferralStats } from './admin/referrals.js';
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
  handleAdminPostFoodSettlement,
  handleAdminGetFoodAnalytics,
  handleAdminGetFoodInventory,
  handleAdminGetFoodInventoryLogs,
  handleAdminAdjustFoodInventory,
  handleAdminGetFoodAuditLogs,
  handleAdminGetVendorApplications,
  handleAdminApproveVendor,
  handleAdminRejectVendor
} from './admin/food.js';

export const adminRouter = new Router();

// Middleware: Authenticate Admin & inject context
adminRouter.use(async (request, env, context) => {
  const adminAuthResult = await verifyAdminAuth(request, env);
  if (adminAuthResult.error) return adminAuthResult.error;
  context.admin = adminAuthResult.context.admin;
  context.adminId = adminAuthResult.context.adminId;
  context.role = adminAuthResult.context.role;
  context.permissions = adminAuthResult.context.permissions;
});

const perm = (p) => async (request, env, context) => {
  const res = await requirePermission(p)(request, env, context);
  if (res && res.error) return res.error;
};

// Dashboard & Analytics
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
adminRouter.post('/notifications', handlePostNotification);
adminRouter.get('/notifications', handleGetNotifications);
adminRouter.get('/notifications/:id/statistics', async (req, env, ctx) => {
  const url = new URL(req.url);
  const id = url.pathname.split('/')[4];
  return handleGetNotificationStats(req, env, ctx, id);
});
adminRouter.get('/notification-users', handleGetNotificationUsers);
adminRouter.patch('/notifications/:id', async (req, env, ctx) => {
  const url = new URL(req.url);
  const id = url.pathname.split('/')[4];
  return handlePatchNotification(req, env, ctx, id);
});
adminRouter.delete('/notifications/:id', async (req, env, ctx) => {
  const url = new URL(req.url);
  const id = url.pathname.split('/')[4];
  return handleDeleteNotification(req, env, ctx, id);
});

// Push Notification Broadcast Center
adminRouter.get('/notifications/broadcast/audience-count', handleGetAudienceCount);
adminRouter.post('/notifications/broadcast', handleAdminBroadcast);
adminRouter.get('/notifications/broadcast/campaigns', handleAdminGetCampaigns);
adminRouter.get('/notifications/broadcast/campaigns/:id', (req, env, ctx) => {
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
adminRouter.get('/referrals/stats', perm('analytics.view'), handleAdminGetReferralStats);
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
adminRouter.get('/food/overview', perm('analytics.view'), handleAdminGetFoodOverview);
adminRouter.get('/food/vendors', perm('vendors.view'), handleAdminGetFoodVendors);
adminRouter.get('/food/vendors/applications', perm('vendors.view'), handleAdminGetVendorApplications);
adminRouter.get('/food/vendors/:id', perm('vendors.view'), (req, env, ctx) => handleAdminGetFoodVendorById(req, env, ctx, req.params.id));
adminRouter.patch('/food/vendors/:id/status', perm('vendors.edit'), (req, env, ctx) => handleAdminPatchFoodVendorStatus(req, env, ctx, req.params.id));
adminRouter.post('/food/vendors/:id/approve', perm('vendors.edit'), (req, env, ctx) => handleAdminApproveVendor(req, env, ctx, req.params.id));
adminRouter.post('/food/vendors/:id/reject', perm('vendors.edit'), (req, env, ctx) => handleAdminRejectVendor(req, env, ctx, req.params.id));

adminRouter.get('/food/orders', perm('orders.view'), handleAdminGetFoodOrders);
adminRouter.get('/food/orders/:id', perm('orders.view'), (req, env, ctx) => handleAdminGetFoodOrderById(req, env, ctx, req.params.id));
adminRouter.patch('/food/orders/:id/cancel', perm('orders.edit'), (req, env, ctx) => handleAdminCancelFoodOrder(req, env, ctx, req.params.id));
adminRouter.patch('/food/orders/:id/status', perm('orders.edit'), (req, env, ctx) => handleAdminPatchFoodOrderStatus(req, env, ctx, req.params.id));

adminRouter.get('/food/reconciliation', perm('financials.view'), handleAdminGetFoodReconciliation);
adminRouter.get('/food/upi-payments', perm('financials.view'), async (req, env) => {
  const status = new URL(req.url).searchParams.get('status') || 'PENDING_VERIFICATION';
  return successResponse({ payments: await listFoodUtrPayments(env.DB, status) });
});
adminRouter.post('/food/upi-payments/:paymentId/review', perm('financials.edit'), async (req, env, ctx) => {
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
adminRouter.post('/food/reconciliation/settle', perm('financials.edit'), handleAdminPostFoodSettlement);

adminRouter.get('/food/analytics', perm('analytics.view'), handleAdminGetFoodAnalytics);

adminRouter.get('/food/inventory', perm('vendors.view'), handleAdminGetFoodInventory);
adminRouter.get('/food/inventory/logs', perm('vendors.view'), handleAdminGetFoodInventoryLogs);
adminRouter.post('/food/inventory/adjust', perm('vendors.edit'), handleAdminAdjustFoodInventory);

adminRouter.get('/food/audit-logs', perm('audit.view'), handleAdminGetFoodAuditLogs);
adminRouter.get('/mess/overview', perm('analytics.view'), handleAdminGetMessOverview);
adminRouter.patch('/mess/schedules/:id', perm('mess.schedules.edit'), (req, env, ctx) => handleAdminPatchMessSchedule(req, env, ctx, req.params.id));
adminRouter.get('/mess/audit', perm('mess.audit.view'), handleAdminGetMessAudit);

