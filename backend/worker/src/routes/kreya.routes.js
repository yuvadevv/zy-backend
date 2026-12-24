import { Router } from '../core/Router.js';
import { verifyAuth } from '../middleware/auth.js';

async function requireStudentAuth(request, env, context) {
  const user = await verifyAuth(request, env);
  if (!user) {
    return new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  context.user = user;
}
import { verifyVendorAuth } from '../middleware/vendorAuth.js';
import { verifyKreyaVendorSession } from '../services/kreyaService.js';

async function requireVendorAuth(request, env, context) {
  const authHeader = request.headers.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer kvt_')) {
    const token = authHeader.slice(7).trim();
    const session = await verifyKreyaVendorSession(env.DB, token);
    if (session) {
      context.vendor = session;
      return;
    }
  }
  const vendor = await verifyVendorAuth(request, env);
  if (!vendor) {
    return new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  context.vendor = vendor;
}
import { requirePermission } from '../middleware/adminAuth.js';
import {
  handleGetKreyaEvent,
  handleListKreyaStalls,
  handleGetKreyaStall,
  handleGetKreyaStallMenu,
  handleCreateKreyaOrder,
  handleListStudentKreyaOrders,
  handleGetStudentKreyaOrder,
  handleGetStudentKreyaTicket,
  handleVendorGetMe,
  handleVendorGetOrders,
  handleVendorUpdateOrderStatus,
  handleVendorGetMenu,
  handleVendorCreateMenuItem,
  handleVendorUpdateMenuItem,
  handleVendorDeleteMenuItem,
  handleVendorRedeemTicket,
  handleVendorLogin,
  handleVendorLogout,
  handleAdminGetOverview,
  handleAdminListStalls,
  handleAdminCreateStall,
  handleAdminApproveStall,
  handleAdminUpdateStallStatus,
  handleAdminResetVendorPassword,
  handleSubmitKreyaUtr,
  handleAdminListUtrPayments,
  handleAdminReviewUtrPayment
} from './kreya.js';

export const kreyaRouter = new Router();

// Public / Student
kreyaRouter.get('/event', handleGetKreyaEvent);
kreyaRouter.get('/stalls', handleListKreyaStalls);
kreyaRouter.get('/stalls/:stallId', (req, env, ctx) => handleGetKreyaStall(req, env, ctx, req.params.stallId));
kreyaRouter.get('/stalls/:stallId/menu', (req, env, ctx) => handleGetKreyaStallMenu(req, env, ctx, req.params.stallId));

// Student Orders
kreyaRouter.post('/orders', requireStudentAuth, handleCreateKreyaOrder);
kreyaRouter.get('/orders', requireStudentAuth, handleListStudentKreyaOrders);
kreyaRouter.get('/orders/:orderId', requireStudentAuth, (req, env, ctx) => handleGetStudentKreyaOrder(req, env, ctx, req.params.orderId));
kreyaRouter.get('/orders/:orderId/ticket', requireStudentAuth, (req, env, ctx) => handleGetStudentKreyaTicket(req, env, ctx, req.params.orderId));
kreyaRouter.post('/orders/:orderId/upi-utr', requireStudentAuth, (req, env, ctx) => handleSubmitKreyaUtr(req, env, ctx, req.params.orderId));

// Stall Owner
kreyaRouter.post('/vendor/login', handleVendorLogin);
kreyaRouter.post('/vendor/logout', requireVendorAuth, handleVendorLogout);
kreyaRouter.get('/vendor/me', requireVendorAuth, handleVendorGetMe);
kreyaRouter.get('/vendor/orders', requireVendorAuth, handleVendorGetOrders);
kreyaRouter.patch('/vendor/orders/:orderId/status', requireVendorAuth, (req, env, ctx) => handleVendorUpdateOrderStatus(req, env, ctx, req.params.orderId));
kreyaRouter.get('/vendor/menu', requireVendorAuth, handleVendorGetMenu);
kreyaRouter.post('/vendor/menu', requireVendorAuth, handleVendorCreateMenuItem);
kreyaRouter.patch('/vendor/menu/:itemId', requireVendorAuth, (req, env, ctx) => handleVendorUpdateMenuItem(req, env, ctx, req.params.itemId));
kreyaRouter.delete('/vendor/menu/:itemId', requireVendorAuth, (req, env, ctx) => handleVendorDeleteMenuItem(req, env, ctx, req.params.itemId));
kreyaRouter.post('/vendor/tickets/redeem', requireVendorAuth, handleVendorRedeemTicket);

export const kreyaAdminRouter = new Router();
kreyaAdminRouter.get('/overview', requirePermission(), handleAdminGetOverview);
kreyaAdminRouter.get('/stalls', requirePermission(), handleAdminListStalls);
kreyaAdminRouter.post('/stalls', requirePermission(), handleAdminCreateStall);
kreyaAdminRouter.post('/stalls/:stallId/approve', requirePermission(), (req, env, ctx) => handleAdminApproveStall(req, env, ctx, req.params.stallId));
kreyaAdminRouter.patch('/stalls/:stallId/status', requirePermission(), (req, env, ctx) => handleAdminUpdateStallStatus(req, env, ctx, req.params.stallId));
kreyaAdminRouter.post('/stalls/:stallId/reset-password', requirePermission(), (req, env, ctx) => handleAdminResetVendorPassword(req, env, ctx, req.params.stallId));
kreyaAdminRouter.get('/upi-payments', requirePermission(), handleAdminListUtrPayments);
kreyaAdminRouter.post('/upi-payments/:paymentId/review', requirePermission(), (req, env, ctx) => handleAdminReviewUtrPayment(req, env, ctx, req.params.paymentId));
kreyaAdminRouter.get('/orders', requirePermission(), handleAdminGetOverview);
kreyaAdminRouter.get('/reports', requirePermission(), handleAdminGetOverview);
