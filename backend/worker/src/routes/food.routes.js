import { Router } from '../core/Router.js';
import { submitFoodUtrPayment } from '../services/foodUpiService.js';
import { successResponse } from '../utils/response.js';
import { cachedResponse } from '../utils/cache.js';
import { 
  handleGetFoodProducts,
  handleGetFoodProductById,
  handleGetFoodCategories,
  handlePreviewFoodOrder,
  handleCreateFoodOrder,
  handleVerifyFoodPayment,
  handleGetFoodOrders,
  handleGetFoodOrderById as handleGetStudentFoodOrderById,
  handleVerifyFoodPickup,
  handleVendorGetDashboard,
  handleVendorGetOrders,
  handleVendorUpdateOrderStatus,
  handleVendorGetMenu,
  handleVendorCreateMenuItem,
  handleVendorUpdateMenuItem,
  handleVendorToggleAvailability,
  handleVendorUpdateStock,
  handleVendorVerifyPickup,
  handleVendorGetMe,
  handleVendorGetStaff,
  handleVendorCreateStaff,
  handleVendorUpdateStaff,
  handleVendorDeleteStaff,
  handleVendorGetMessSchedules,
  handleVendorCreateMessSchedule,
  handleVendorUpdateMessSchedule,
  handleVendorCopyDayMessSchedule,
  handleVendorGetIngredients,
  handleVendorCreateIngredient,
  handleVendorUpdateIngredientStock,
  handleVendorLogIngredientConsumption,
  handleVendorGetSettings,
  handleVendorUpdateSettings,
  handleVendorGetPayments,
  handleVendorRequestSettlement,
  handleVendorOnboardingApply,
  handleVendorGetOnboardingProgress,
  handleVendorUpdateOnboardingStep,
  handleVendorBulkCreateMenu,
  handleVendorBulkUpdateAvailability,
  handleVendorImportMenuCSV,
  handleVendorExportMenuCSV,
  handleGetFoodCheckoutById,
  handleReportFoodOrderIssue,
  handleGetFoodVendors,
  handleGetFoodMessWeeklyMenu,
  handleUpdateFoodMessWeeklyMenu
} from './food.js';
import { verifyAuth } from '../middleware/auth.js';
import { verifyVendorAuth } from '../middleware/vendorAuth.js';
import {
  handleGetPublicMessSchedules,
  handleCreateMessBooking,
  handleVerifyMessPayment,
  handleGetStudentMessBookings,
  handleCancelMessBooking,
  handleVendorGetMessBookings,
  handleVendorConfirmMessCash
} from './mess.js';
import { verifyAdminAuth } from '../middleware/adminAuth.js';
import { ensureMessAndUpiTables } from '../services/foodSchemaService.js';
import { errorResponse } from '../utils/response.js';

export const foodRouter = new Router();

// Self-healing schema guard (mess bookings / food UPI tables) — no-op after the first successful run per instance
foodRouter.use(async (request, env) => {
  await ensureMessAndUpiTables(env.DB);
});

// Student auth middleware for protected order actions
async function requireStudentAuth(request, env, context) {
  const authHeader = request.headers.get('Authorization');
  if (authHeader && env.ENVIRONMENT === 'development') {
    if (authHeader === 'Bearer dev_test' || authHeader.startsWith('Bearer test_student_') || authHeader === 'Bearer cba45b3c-f723-4284-b86b-81b395908c12') {
      const sId = authHeader.replace('Bearer ', '');
      context.user = { id: sId, email: `${sId}@campus.edu` };
      context.userId = sId;
      return;
    }
  }
  const authRes = await verifyAuth(request, env);
  if (authRes.error) return authRes.error;
  context.user = authRes.context.user;
  context.userId = authRes.context.userId;
}

// Vendor auth middleware enforcing vendor isolation & ownership
async function requireFoodVendorAuth(request, env, context) {
  const authHeader = request.headers.get('Authorization');
  const requestedVendorId = 
    request.headers.get('X-Vendor-ID') || 
    new URL(request.url).searchParams.get('vendorId');

  // Dev bypass for automated testing & local verification
  if (authHeader && env.ENVIRONMENT === 'development') {
    if (authHeader === 'Bearer dev_vendor_stall') {
      context.vendor = { id: 'vendor_canteen_stall', name: 'Campus Canteen Stall', type: 'canteen' };
      context.vendorId = 'vendor_canteen_stall';
    } else if (authHeader === 'Bearer dev_vendor_mess') {
      context.vendor = { id: 'vendor_college_mess', name: 'College Mess Dining', type: 'mess' };
      context.vendorId = 'vendor_college_mess';
    } else if (authHeader === 'Bearer dev_admin') {
      context.admin = { id: 'admin_dev', role: 'super_admin' };
      context.vendorId = requestedVendorId || 'vendor_canteen_stall';
      return;
    }
  }

  // Real JWT verification
  if (!context.vendorId && authHeader?.startsWith('Bearer ')) {
    const authRes = await verifyVendorAuth(request, env);
    if (!authRes.error && authRes.context?.vendor && ['canteen', 'mess'].includes(authRes.context.vendor.vendor_type)) {
      context.vendor = authRes.context.vendor;
      context.vendorId = authRes.context.vendor.id;
    } else {
      // Fallback: verify Supabase JWT via verifyAuth and match against food_vendors
      const userAuth = await verifyAuth(request, env);
      if (!userAuth.error && userAuth.context?.user?.email) {
        const fv = await env.DB.prepare(
          `SELECT id, name, vendor_type, status FROM food_vendors WHERE LOWER(owner_email) = LOWER(?) AND status = 'active' LIMIT 1`
        ).bind(userAuth.context.user.email).first().catch(() => null);
        if (fv) {
          context.vendor = fv;
          context.vendorId = fv.id;
        }
      }
    }
  }

  // Fallback to X-Vendor-ID in dev if still not set
  if (!context.vendorId && env.ENVIRONMENT === 'development' && requestedVendorId) {
    context.vendorId = requestedVendorId;
    context.vendor = {
      id: requestedVendorId,
      name: requestedVendorId === 'vendor_college_mess' ? 'College Mess Dining' : 'Campus Canteen Stall',
      type: requestedVendorId === 'vendor_college_mess' ? 'mess' : 'canteen'
    };
  }

  // If vendor context was set, enforce vendor isolation
  if (context.vendorId && requestedVendorId && context.vendorId !== requestedVendorId && !context.admin) {
    return errorResponse('FORBIDDEN', `Access Denied: You cannot view or modify data for another vendor (${requestedVendorId}).`, 403);
  }

  if (!context.vendorId && !context.admin) {
    return errorResponse('UNAUTHORIZED', 'Vendor authentication required', 401);
  }
}

// ==========================================
// PUBLIC STUDENT FOOD CATALOGUE ENDPOINTS
// ==========================================
foodRouter.get('/vendors', (req, env, ctx) => cachedResponse(`food:vendors:${new URL(req.url).search}`, 15000, () => handleGetFoodVendors(req, env, ctx)));
foodRouter.get('/products', (req, env, ctx) => cachedResponse(`food:products:${new URL(req.url).search}`, 15000, () => handleGetFoodProducts(req, env, ctx)));
foodRouter.get('/products/:id', (req, env, ctx) => handleGetFoodProductById(req, env, ctx, req.params.id));
foodRouter.get('/categories', (req, env, ctx) => cachedResponse('food:categories', 30000, () => handleGetFoodCategories(req, env, ctx)));
foodRouter.get('/mess/weekly-menu', (req, env, ctx) => cachedResponse(`mess:weekly-menu:${new URL(req.url).search}`, 10000, () => handleGetFoodMessWeeklyMenu(req, env, ctx)));
foodRouter.put('/mess/weekly-menu/:id', requireFoodVendorAuth, (req, env, ctx) => handleUpdateFoodMessWeeklyMenu(req, env, ctx, req.params.id));

// ==========================================
// VENDOR OPERATIONS ENDPOINTS (Isolated Data)
// ==========================================
foodRouter.get('/vendor/me', requireFoodVendorAuth, handleVendorGetMe);
foodRouter.get('/vendor/dashboard', requireFoodVendorAuth, handleVendorGetDashboard);
foodRouter.get('/vendor/orders', requireFoodVendorAuth, handleVendorGetOrders);
foodRouter.get('/vendor/me/permissions', requireFoodVendorAuth, async (req, env, ctx) => {
  try {
    const vendorId = ctx.foodVendor?.id || ctx.vendor?.id;
    if (!vendorId) return errorResponse('UNAUTHORIZED', 'Vendor context missing', 401);
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS food_vendor_permissions (vendor_id TEXT PRIMARY KEY, permissions_json TEXT NOT NULL, updated_at INTEGER NOT NULL)'
    ).run();
    const row = await env.DB.prepare('SELECT permissions_json FROM food_vendor_permissions WHERE vendor_id = ?')
      .bind(vendorId)
      .first();
    const defaults = {
      orders: true,
      menu: true,
      stock: true,
      users: false,
      revenue: true,
      food_hub: false
    };
    const permissions = row?.permissions_json ? { ...defaults, ...JSON.parse(row.permissions_json) } : defaults;
    return successResponse({ vendorId, permissions });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to load permissions', 500);
  }
});
foodRouter.get('/vendor/revenue', requireFoodVendorAuth, async (req, env, ctx) => {
  try {
    const vendorId = ctx.foodVendor?.id || ctx.vendor?.id;
    if (!vendorId) return errorResponse('UNAUTHORIZED', 'Vendor context missing', 401);
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

    const summary = await env.DB.prepare(`
      SELECT
        COUNT(*) as totalOrders,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as totalRevenue,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) as todayOrders,
        COALESCE(SUM(CASE WHEN created_at >= ? AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as todayRevenue,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) as monthOrders,
        COALESCE(SUM(CASE WHEN created_at >= ? AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as monthRevenue
      FROM food_orders
      WHERE vendor_id = ?
    `).bind(startOfDay, startOfDay, startOfMonth, startOfMonth, vendorId).first();

    const { results: daily } = await env.DB.prepare(`
      SELECT
        strftime('%Y-%m-%d', created_at / 1000, 'unixepoch') as day,
        COUNT(*) as orders,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as revenue
      FROM food_orders
      WHERE vendor_id = ?
      GROUP BY day
      ORDER BY day DESC
      LIMIT 30
    `).bind(vendorId).all();

    const { results: monthly } = await env.DB.prepare(`
      SELECT
        strftime('%Y-%m', created_at / 1000, 'unixepoch') as month,
        COUNT(*) as orders,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as revenue
      FROM food_orders
      WHERE vendor_id = ?
      GROUP BY month
      ORDER BY month DESC
      LIMIT 12
    `).bind(vendorId).all();

    return successResponse({
      summary: summary || { totalOrders: 0, totalRevenue: 0, todayOrders: 0, todayRevenue: 0, monthOrders: 0, monthRevenue: 0 },
      daily: daily || [],
      monthly: monthly || []
    });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message || 'Failed to load revenue', 500);
  }
});
foodRouter.patch('/vendor/orders/:id/status', requireFoodVendorAuth, (req, env, ctx) => handleVendorUpdateOrderStatus(req, env, ctx, req.params.id));
foodRouter.get('/vendor/menu', requireFoodVendorAuth, handleVendorGetMenu);
foodRouter.post('/vendor/menu', requireFoodVendorAuth, handleVendorCreateMenuItem);
foodRouter.put('/vendor/menu/:id', requireFoodVendorAuth, (req, env, ctx) => handleVendorUpdateMenuItem(req, env, ctx, req.params.id));
foodRouter.patch('/vendor/menu/:id/toggle-availability', requireFoodVendorAuth, (req, env, ctx) => handleVendorToggleAvailability(req, env, ctx, req.params.id));
foodRouter.patch('/vendor/inventory/update-stock', requireFoodVendorAuth, handleVendorUpdateStock);
foodRouter.post('/vendor/verify-pickup', requireFoodVendorAuth, handleVendorVerifyPickup);

// Step 10 Vendor Enterprise Modules
foodRouter.get('/vendor/staff', requireFoodVendorAuth, handleVendorGetStaff);
foodRouter.post('/vendor/staff', requireFoodVendorAuth, handleVendorCreateStaff);
foodRouter.patch('/vendor/staff/:id', requireFoodVendorAuth, (req, env, ctx) => handleVendorUpdateStaff(req, env, ctx, req.params.id));
foodRouter.delete('/vendor/staff/:id', requireFoodVendorAuth, (req, env, ctx) => handleVendorDeleteStaff(req, env, ctx, req.params.id));

foodRouter.get('/vendor/mess/schedules', requireFoodVendorAuth, handleVendorGetMessSchedules);
foodRouter.post('/vendor/mess/schedules', requireFoodVendorAuth, handleVendorCreateMessSchedule);
foodRouter.patch('/vendor/mess/schedules/:id', requireFoodVendorAuth, (req, env, ctx) => handleVendorUpdateMessSchedule(req, env, ctx, req.params.id));
foodRouter.post('/vendor/mess/schedules/copy-day', requireFoodVendorAuth, handleVendorCopyDayMessSchedule);

foodRouter.get('/vendor/ingredients', requireFoodVendorAuth, handleVendorGetIngredients);
foodRouter.post('/vendor/ingredients', requireFoodVendorAuth, handleVendorCreateIngredient);
foodRouter.patch('/vendor/ingredients/:id/stock', requireFoodVendorAuth, (req, env, ctx) => handleVendorUpdateIngredientStock(req, env, ctx, req.params.id));
foodRouter.post('/vendor/ingredients/consumption', requireFoodVendorAuth, handleVendorLogIngredientConsumption);

foodRouter.get('/vendor/settings', requireFoodVendorAuth, handleVendorGetSettings);
foodRouter.patch('/vendor/settings', requireFoodVendorAuth, handleVendorUpdateSettings);

foodRouter.get('/vendor/payments', requireFoodVendorAuth, handleVendorGetPayments);
foodRouter.post('/vendor/settlements/request', requireFoodVendorAuth, handleVendorRequestSettlement);

// Step 11 Vendor Onboarding & Bulk Menu Operations
foodRouter.post('/vendor/onboarding/apply', handleVendorOnboardingApply);
foodRouter.get('/vendor/onboarding/progress', requireFoodVendorAuth, handleVendorGetOnboardingProgress);
foodRouter.patch('/vendor/onboarding/step', requireFoodVendorAuth, handleVendorUpdateOnboardingStep);
foodRouter.post('/vendor/menu/bulk-create', requireFoodVendorAuth, handleVendorBulkCreateMenu);
foodRouter.post('/vendor/menu/bulk-availability', requireFoodVendorAuth, handleVendorBulkUpdateAvailability);
foodRouter.post('/vendor/menu/import-csv', requireFoodVendorAuth, handleVendorImportMenuCSV);
foodRouter.get('/vendor/menu/export-csv', requireFoodVendorAuth, handleVendorExportMenuCSV);

// ==========================================
// STUDENT & GENERAL FOOD ENDPOINTS
// ==========================================
// 1. Order Preview (Public & authenticated preview)
foodRouter.post('/orders/preview', handlePreviewFoodOrder);

// 2. Quick pickup verification by ID
foodRouter.post('/orders/:id/verify-pickup', requireFoodVendorAuth, (req, env, ctx) => handleVerifyFoodPickup(req, env, ctx, req.params.id));

// 3. Student authenticated order actions
foodRouter.post('/orders/create', requireStudentAuth, handleCreateFoodOrder);
foodRouter.post('/orders', requireStudentAuth, handleCreateFoodOrder); // Alias for RESTful POST /orders
foodRouter.post('/order/create', requireStudentAuth, handleCreateFoodOrder); // Alias for singular route
foodRouter.post('/orders/verify-payment', requireStudentAuth, handleVerifyFoodPayment);
foodRouter.post('/orders/:id/upi-utr', requireStudentAuth, async (req, env, ctx) => {
  try {
    const { utr, screenshotUrl } = await req.json();
    const payment = await submitFoodUtrPayment(env.DB, {
      studentId: ctx.user.id,
      orderId: req.params.id,
      utr,
      screenshotUrl
    });
    return successResponse({ payment }, 201);
  } catch (err) {
    return errorResponse(err.code || 'BAD_REQUEST', err.message, err.status || 400);
  }
});
foodRouter.get('/orders', requireStudentAuth, handleGetFoodOrders);
foodRouter.get('/orders/:id', requireStudentAuth, (req, env, ctx) => handleGetStudentFoodOrderById(req, env, ctx, req.params.id));
foodRouter.get('/checkouts/:id', requireStudentAuth, (req, env, ctx) => handleGetFoodCheckoutById(req, env, ctx, req.params.id));
foodRouter.post('/orders/:id/issue', requireStudentAuth, (req, env, ctx) => handleReportFoodOrderIssue(req, env, ctx, req.params.id));

// 4. College Mess Student & Vendor Booking Routes
foodRouter.get('/mess/schedules', handleGetPublicMessSchedules);
foodRouter.post('/mess/bookings/create', requireStudentAuth, handleCreateMessBooking);
foodRouter.post('/mess/bookings/verify-payment', requireStudentAuth, handleVerifyMessPayment);
foodRouter.get('/mess/bookings', requireStudentAuth, handleGetStudentMessBookings);
foodRouter.post('/mess/bookings/:id/cancel', requireStudentAuth, (req, env, ctx) => handleCancelMessBooking(req, env, ctx, req.params.id));
foodRouter.get('/vendor/mess/bookings', requireFoodVendorAuth, handleVendorGetMessBookings);
foodRouter.post('/vendor/mess/bookings/:id/confirm-cash', requireFoodVendorAuth, (req, env, ctx) => handleVendorConfirmMessCash(req, env, ctx, req.params.id));
