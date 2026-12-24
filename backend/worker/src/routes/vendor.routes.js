import { Router } from '../core/Router.js';
import { verifyVendorAuth } from '../middleware/vendorAuth.js';
import {
  handleVendorGetOrders,
  handleVendorGetOrder,
  handleVendorPatchOrderStatus,
  handleVendorGetDashboard,
  handleVendorGetDocumentAccess,
  handleVendorBulkPatchOrders,
  handleVendorGetCommonManualBatches,
  handleVendorOrdersExport,
  handleVendorOrdersImportValidate,
  handleVendorOrdersImportCommit,
  handleVendorPasswordChanged,
  handleVendorGetDocuments,
  handleVendorGetActivity,
  handleVendorGetProfile,
  handleVendorPatchProfile,
  handleGetVendorPricing,
  handleVendorVerifyCollection,
  handleVendorGetReports
} from './vendor.js';

export const vendorRouter = new Router();

// Middleware: Authenticate Vendor & inject context
vendorRouter.use(async (request, env, context) => {
  const vendorAuthResult = await verifyVendorAuth(request, env);
  if (vendorAuthResult.error) return vendorAuthResult.error;
  context.vendor = vendorAuthResult.context.vendor;
  context.vendorId = vendorAuthResult.context.vendorId;
});

// Dashboard
vendorRouter.get('/dashboard', handleVendorGetDashboard);

// Orders
vendorRouter.get('/orders/export', handleVendorOrdersExport);
vendorRouter.post('/orders/import/validate', handleVendorOrdersImportValidate);
vendorRouter.post('/orders/import/commit', handleVendorOrdersImportCommit);
vendorRouter.patch('/orders/bulk', handleVendorBulkPatchOrders);
vendorRouter.get('/orders/batches', handleVendorGetCommonManualBatches);
vendorRouter.get('/orders/:id', (req, env, ctx) => handleVendorGetOrder(req, env, ctx, req.params.id));
vendorRouter.patch('/orders/:id/status', (req, env, ctx) => handleVendorPatchOrderStatus(req, env, ctx, req.params.id));
vendorRouter.get('/orders', handleVendorGetOrders);

// Documents & Profile & Activity
vendorRouter.get('/documents', handleVendorGetDocuments);
vendorRouter.get('/documents/:id/access', (req, env, ctx) => handleVendorGetDocumentAccess(req, env, ctx, req.params.id));
vendorRouter.get('/activity', handleVendorGetActivity);
vendorRouter.get('/profile', handleVendorGetProfile);
vendorRouter.patch('/profile', handleVendorPatchProfile);
vendorRouter.post('/profile/password-changed', handleVendorPasswordChanged);
vendorRouter.get('/pricing', handleGetVendorPricing);
vendorRouter.get('/reports', handleVendorGetReports);
vendorRouter.post('/verify-collection', handleVendorVerifyCollection);
