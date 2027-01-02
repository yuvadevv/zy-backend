import { successResponse, errorResponse } from '../../utils/response.js';
import { ensureFoodTables, invalidateFoodProductsCache, getItemRatingMap } from '../food.js';
import { sendUnifiedNotification } from '../../services/notificationService.js';
import { ensurePickupSlotSchema } from '../../services/foodPickupSlots.js';
import { getFoodVendorScope } from '../../middleware/adminAuth.js';
import { reconcileFoodPayments, expireStalePendingFoodOrders } from '../../services/foodPaymentService.js';
import { refundCoinsForOrder, ensureCoinSchema } from '../../services/coinService.js';
import { ensureMoneySchema } from '../../services/foodMoneyService.js';
import { ensureFoodCouponSchema } from '../../services/foodCouponService.js';
import { getPricingWindow } from '../../services/foodPricingService.js';

// Counter-scoped staff: SQL fragment + params restricting a vendor_id column to their counters
function scopeSql(context, column = 'vendor_id') {
  const scope = getFoodVendorScope(context?.admin);
  if (!scope) return { sql: '', params: [] };
  return { sql: ` AND ${column} IN (${scope.map(() => '?').join(',')})`, params: scope };
}
function inScope(context, vendorId) {
  const scope = getFoodVendorScope(context?.admin);
  return !scope || scope.includes(vendorId);
}

// Tell the student when their order moves (same dedupe key as the vendor path => never sent twice)
function notifyFoodStatus(env, order, status) {
  if (!order?.student_id) return;
  const copy = {
    preparing: ['Kitchen Preparing 👨‍🍳', `${order.vendor_name || 'The counter'} has started cooking your order (Token ${order.token_number}).`],
    ready_for_pickup: ['Your Order Is Ready! 🔔', `Ready for pickup at ${order.vendor_name || 'the counter'}! Token ${order.token_number} — give your 6-digit code to collect.`],
    collected: ['Order Collected ✅', 'Thank you for ordering with BLINTZY! Enjoy your meal.'],
  }[status];
  if (!copy) return;
  sendUnifiedNotification(env, {
    studentId: order.student_id, title: copy[0], body: copy[1], category: 'food', icon: 'Utensils',
    actionLabel: 'View Order', actionUrl: `/app/campus-food/orders/${order.checkout_id || order.id}`,
    dedupeKey: `food_status_${order.id}_${status}`, relatedOrderId: order.id,
    data: { orderId: order.id, orderNumber: order.order_number, status }
  }).catch((e) => console.warn('[Admin Food Notif Error]:', e.message));
}

// Helper: Log Admin Food Audit Action
export async function logAdminFoodAudit(db, admin, action, targetType, targetId, details = {}, reason = '') {
  try {
    const id = `fa_log_${crypto.randomUUID().replace(/-/g, '')}`;
    const now = Date.now();
    await db.prepare(`
      INSERT INTO food_admin_audit_logs (
        id, admin_id, admin_email, action, target_type, target_id, details, reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      admin?.id || 'admin_sys',
      admin?.email || 'admin@blintzy.com',
      action,
      targetType,
      targetId,
      JSON.stringify(details),
      reason || 'Administrative action',
      now
    ).run();
  } catch (err) {
    console.error('Failed to write admin food audit log:', err);
  }
}

// 1. Central Admin Overview
export async function handleAdminGetFoodOverview(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const now = Date.now();
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const startOfDayTs = startOfDay.getTime();

    const startOfMonth = new Date(now);
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const startOfMonthTs = startOfMonth.getTime();

    // Today's order metrics
    const todayStats = await env.DB.prepare(`
      SELECT 
        COUNT(*) as totalOrders,
        SUM(CASE WHEN order_status = 'collected' THEN 1 ELSE 0 END) as completedOrders,
        SUM(CASE WHEN order_status IN ('confirmed', 'preparing', 'ready', 'ready_for_pickup') THEN 1 ELSE 0 END) as pendingOrders,
        SUM(CASE WHEN order_status = 'cancelled' THEN 1 ELSE 0 END) as cancelledOrders,
        COALESCE(SUM(CASE WHEN order_status != 'cancelled' THEN grand_total ELSE 0 END), 0) as grossOrderValue,
        COALESCE(SUM(CASE WHEN payment_method = 'ONLINE_UPI' AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as verifiedOnlinePayments,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as cashCollected,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'pending' AND order_status != 'cancelled' THEN grand_total ELSE 0 END), 0) as cashPending
      FROM food_orders
      WHERE created_at >= ?
    `).bind(startOfDayTs).first();

    // This month's order metrics
    const monthStats = await env.DB.prepare(`
      SELECT 
        COUNT(*) as totalOrders,
        COALESCE(SUM(CASE WHEN order_status != 'cancelled' THEN grand_total ELSE 0 END), 0) as grossOrderValue,
        SUM(CASE WHEN order_status = 'collected' THEN 1 ELSE 0 END) as completedOrders
      FROM food_orders
      WHERE created_at >= ?
    `).bind(startOfMonthTs).first();

    // Active food vendors
    const vendorsResult = await env.DB.prepare(`
      SELECT * FROM food_vendors WHERE COALESCE(status, 'active') != 'archived' ORDER BY name ASC
    `).all();
    const vendors = vendorsResult.results || [];
    const activeVendorsCount = vendors.filter(v => v.status === 'active').length;

    // Low stock items count (stock <= 10)
    const lowStockResult = await env.DB.prepare(`
      SELECT m.*, v.name as vendor_name, v.counter_location
      FROM food_menu_items m
      LEFT JOIN food_vendors v ON m.vendor_id = v.id
      WHERE m.stock <= 10
      ORDER BY m.stock ASC
      LIMIT 10
    `).all();
    const lowStockItems = lowStockResult.results || [];

    const lowStockTotalCount = await env.DB.prepare(`
      SELECT COUNT(*) as count FROM food_menu_items WHERE stock <= 10
    `).first();

    // Recent orders (last 8)
    const recentOrdersResult = await env.DB.prepare(`
      SELECT id, order_number, token_number, student_name, student_phone, vendor_id, vendor_name,
             payment_method, payment_status, order_status, grand_total, created_at
      FROM food_orders
      ORDER BY created_at DESC
      LIMIT 8
    `).all();

    // Mask phone numbers for privacy
    const recentOrders = (recentOrdersResult.results || []).map(o => ({
      ...o,
      student_phone: o.student_phone || ''
    }));

    return successResponse({
      overview: {
        totalOrdersToday: todayStats?.totalOrders || 0,
        completedOrdersToday: todayStats?.completedOrders || 0,
        pendingOrders: todayStats?.pendingOrders || 0,
        cancelledOrdersToday: todayStats?.cancelledOrders || 0,
        grossOrderValueToday: todayStats?.grossOrderValue || 0,
        verifiedOnlinePaymentsToday: todayStats?.verifiedOnlinePayments || 0,
        cashCollectedToday: todayStats?.cashCollected || 0,
        cashPendingToday: todayStats?.cashPending || 0,
        activeVendorsCount,
        totalVendorsCount: vendors.length,
        lowStockItemsCount: lowStockTotalCount?.count || 0,
        totalOrdersThisMonth: monthStats?.totalOrders || 0,
        grossOrderValueThisMonth: monthStats?.grossOrderValue || 0,
        completedOrdersThisMonth: monthStats?.completedOrders || 0
      },
      vendors,
      lowStockPreview: lowStockItems,
      recentOrders
    });
  } catch (err) {
    console.error('Admin Food Overview Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve admin food overview', 500);
  }
}

// 2. Vendor Management: List All Vendors with Metrics
export async function handleAdminGetFoodVendors(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const vScope = scopeSql(context, 'id');
    const vendorsResult = await env.DB.prepare(`SELECT * FROM food_vendors WHERE COALESCE(status, 'active') != 'archived'${vScope.sql} ORDER BY name ASC`).bind(...vScope.params).all();
    const vendors = vendorsResult.results || [];

    const enrichedVendors = await Promise.all(vendors.map(async (v) => {
      // Order counts & revenue
      const stats = await env.DB.prepare(`
        SELECT 
          COUNT(*) as totalOrders,
          SUM(CASE WHEN order_status = 'collected' THEN 1 ELSE 0 END) as completedOrders,
          SUM(CASE WHEN order_status IN ('confirmed', 'preparing', 'ready', 'ready_for_pickup') THEN 1 ELSE 0 END) as activeOrders,
          SUM(CASE WHEN order_status = 'cancelled' THEN 1 ELSE 0 END) as cancelledOrders,
          COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as totalRevenue
        FROM food_orders
        WHERE vendor_id = ?
      `).bind(v.id).first();

      // Menu count and low stock count
      const menuStats = await env.DB.prepare(`
        SELECT 
          COUNT(*) as totalItems,
          SUM(CASE WHEN stock <= 10 THEN 1 ELSE 0 END) as lowStockCount,
          SUM(CASE WHEN is_available = 0 OR stock = 0 THEN 1 ELSE 0 END) as soldOutCount
        FROM food_menu_items
        WHERE vendor_id = ?
      `).bind(v.id).first();

      return {
        ...v,
        stats: {
          totalOrders: stats?.totalOrders || 0,
          completedOrders: stats?.completedOrders || 0,
          activeOrders: stats?.activeOrders || 0,
          cancelledOrders: stats?.cancelledOrders || 0,
          totalRevenue: stats?.totalRevenue || 0,
          totalMenuItems: menuStats?.totalItems || 0,
          lowStockCount: menuStats?.lowStockCount || 0,
          soldOutCount: menuStats?.soldOutCount || 0
        }
      };
    }));

    return successResponse({ vendors: enrichedVendors });
  } catch (err) {
    console.error('Admin Get Food Vendors Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to list food vendors', 500);
  }
}

// 3. Vendor Management: Get Single Vendor Details
export async function handleAdminGetFoodVendorById(request, env, context, vendorId) {
  try {
    if (!inScope(context, vendorId)) return errorResponse('NOT_FOUND', 'Vendor not found', 404);
    await ensureFoodTables(env.DB);
    const vendor = await env.DB.prepare(`SELECT * FROM food_vendors WHERE id = ?`).bind(vendorId).first();
    if (!vendor) return errorResponse('NOT_FOUND', 'Vendor not found', 404);

    // Menu items
    const menuResult = await env.DB.prepare(`
      SELECT * FROM food_menu_items WHERE vendor_id = ? ORDER BY category_id ASC, name ASC
    `).bind(vendorId).all();

    // Recent orders
    const ordersResult = await env.DB.prepare(`
      SELECT id, order_number, token_number, student_name, student_phone, payment_method,
             payment_status, order_status, grand_total, created_at
      FROM food_orders
      WHERE vendor_id = ?
      ORDER BY created_at DESC
      LIMIT 20
    `).bind(vendorId).all();

    const orders = (ordersResult.results || []).map(o => ({
      ...o,
      student_phone: o.student_phone || ''
    }));

    return successResponse({
      vendor,
      menu: menuResult.results || [],
      recentOrders: orders
    });
  } catch (err) {
    console.error('Admin Get Food Vendor Detail Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to get vendor details', 500);
  }
}

// 4. Vendor Management: Activate or Suspend Vendor
export async function handleAdminPatchFoodVendorStatus(request, env, context, vendorId) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { status, reason } = body;

    if (!['active', 'suspended'].includes(status)) {
      return errorResponse('BAD_REQUEST', 'Status must be active or suspended', 400);
    }

    const now = Date.now();
    const updateResult = await env.DB.prepare(`
      UPDATE food_vendors SET status = ?, updated_at = ? WHERE id = ?
    `).bind(status, now, vendorId).run();
    invalidateFoodProductsCache();

    if (updateResult.meta.changes === 0) {
      return errorResponse('NOT_FOUND', 'Vendor not found', 404);
    }

    await logAdminFoodAudit(
      env.DB,
      context.admin,
      'vendor_status_update',
      'vendor',
      vendorId,
      { status },
      reason || `Vendor status updated to ${status}`
    );

    return successResponse({
      success: true,
      vendorId,
      status,
      message: `Vendor status successfully updated to ${status}`
    });
  } catch (err) {
    console.error('Admin Patch Food Vendor Status Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update vendor status', 500);
  }
}

// 5. Central Order Management (Paginated, Filtered)

// Branch, year, section, block and roll number of the students behind a set of orders (looked up live, so old orders get them too)
export async function loadStudentAcademics(db, studentIds) {
  const ids = [...new Set((studentIds || []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const sql = (withType, ph) => `
        SELECT s.id, s.roll_number, ${withType ? 's.user_type,' : ''} b.name AS branch_name, ay.label AS year_label, sec.name AS section_name, bl.name AS block_name
        FROM students s
        LEFT JOIN branches b ON s.branch_id = b.id
        LEFT JOIN academic_years ay ON s.study_year_id = ay.id
        LEFT JOIN sections sec ON s.section = sec.id
        LEFT JOIN blocks bl ON s.block_id = bl.id
        WHERE s.id IN (${ph})`;
  try {
    for (let i = 0; i < ids.length; i += 80) {
      const chunk = ids.slice(i, i + 80);
      const ph = chunk.map(() => '?').join(',');
      let results;
      try {
        ({ results } = await db.prepare(sql(true, ph)).bind(...chunk).all());
      } catch {
        // older schema without students.user_type
        ({ results } = await db.prepare(sql(false, ph)).bind(...chunk).all());
      }
      for (const r of results || []) out.set(r.id, r);
    }
  } catch (e) {
    console.warn('loadStudentAcademics failed (non-fatal):', e?.message);
  }
  return out;
}
export function academicFields(map, studentId) {
  const a = map.get(studentId) || {};
  return {
    student_roll_number: a.roll_number || '',
    student_branch: a.branch_name || '',
    student_year: a.year_label || '',
    student_section: a.section_name || '',
    student_block: a.block_name || '',
    is_faculty: a.user_type === 'faculty',
    ...(a.user_type === 'faculty' ? { student_year: '', student_section: '' } : {}),
  };
}

export async function handleAdminGetFoodOrders(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    // The counter polls this every few seconds: settle payments Razorpay took but the phone never confirmed, and clear expired ones
    try { await reconcileFoodPayments(env, { limit: 4, minGapMs: 20000 }); await expireStalePendingFoodOrders(env.DB, { limit: 30 }); } catch { /* never blocks the list */ }
    const url = new URL(request.url);
    const vendorId = url.searchParams.get('vendorId');
    const status = url.searchParams.get('status');
    const paymentMethod = url.searchParams.get('paymentMethod');
    const paymentStatus = url.searchParams.get('paymentStatus');
    const search = url.searchParams.get('search');
    const dateRange = url.searchParams.get('dateRange'); // 'today', '7d', '30d', 'all'
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
    const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '20', 10)));
    const offset = (page - 1) * limit;

    let conditions = ['1=1'];
    let params = [];
    const oScope = scopeSql(context);
    if (oScope.sql) { conditions.push(oScope.sql.replace(/^ AND /, '')); params.push(...oScope.params); }

    if (vendorId && vendorId !== 'all') {
      conditions.push('vendor_id = ?');
      params.push(vendorId);
    }

    if (status && status !== 'all') {
      if (status === 'ready' || status === 'ready_for_pickup') {
        // Stored value is 'ready_for_pickup' (legacy rows may say 'ready'); the UI filter says 'ready'
        conditions.push("order_status IN ('ready', 'ready_for_pickup')");
      } else {
        conditions.push('order_status = ?');
        params.push(status);
      }
    }

    if (paymentMethod && paymentMethod !== 'all') {
      conditions.push('payment_method = ?');
      params.push(paymentMethod);
    }

    if (paymentStatus && paymentStatus !== 'all') {
      conditions.push('payment_status = ?');
      params.push(paymentStatus);
    }

    if (dateRange === 'today') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      conditions.push('created_at >= ?');
      params.push(today.getTime());
    } else if (dateRange === '7d') {
      const sevenDaysAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);
      conditions.push('created_at >= ?');
      params.push(sevenDaysAgo);
    } else if (dateRange === '30d') {
      const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
      conditions.push('created_at >= ?');
      params.push(thirtyDaysAgo);
    }

    if (search && search.trim().length > 0) {
      const term = `%${search.trim()}%`;
      conditions.push('(order_number LIKE ? OR token_number LIKE ? OR student_name LIKE ? OR student_phone LIKE ? OR pickup_otp LIKE ?)');
      params.push(term, term, term, term, term);
    }

    const whereClause = conditions.join(' AND ');

    // Count
    const countSql = `SELECT COUNT(*) as total FROM food_orders WHERE ${whereClause}`;
    const countRow = await env.DB.prepare(countSql).bind(...params).first();
    const total = countRow?.total || 0;

    // Aggregate totals for the filtered set
    const aggregateSql = `
      SELECT 
        COALESCE(SUM(grand_total), 0) as totalValue,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as paidValue
      FROM food_orders 
      WHERE ${whereClause}
    `;
    const aggRow = await env.DB.prepare(aggregateSql).bind(...params).first();

    // Rows
    await ensurePickupSlotSchema(env.DB);
    try { await ensureMoneySchema(env.DB); await ensureFoodCouponSchema(env.DB); await ensureCoinSchema(env.DB); } catch { /* optional */ }
    const dataSql = `
      SELECT id, order_number, token_number, pickup_otp, student_id, student_name, student_phone,
             vendor_id, vendor_name, counter_location, payment_method, payment_status,
             order_status, subtotal, discount, grand_total, created_at, updated_at, collected_at,
             pickup_slot_id, pickup_slot_label, pickup_at,
             COALESCE(coins_used,0) AS coins_used, COALESCE(coin_discount,0) AS coin_discount, COALESCE(stall_coupon_cost,0) AS stall_coupon_cost,
             COALESCE(coupon_code, (SELECT r.code FROM food_coupon_redemptions r WHERE r.checkout_id = food_orders.checkout_id LIMIT 1)) AS coupon_code
      FROM food_orders
      WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `;
    const rows = await env.DB.prepare(dataSql).bind(...params, limit, offset).all();

    // Attach order items summary (single query instead of one per order)
    const pageRows = rows.results || [];
    const itemsByOrder = new Map();
    if (pageRows.length > 0) {
      const ph = pageRows.map(() => '?').join(',');
      const selItems = async (cols) => env.DB.prepare(`SELECT ${cols} FROM food_order_items WHERE order_id IN (${ph})`).bind(...pageRows.map((o) => o.id)).all();
      // price_phase appears with the first pre-order-aware call; fall back safely until then
      const allItems = await selItems('order_id, product_name, quantity, unit_price, item_total, cooking_notes, price_phase').catch(() => selItems('order_id, product_name, quantity, unit_price, item_total, cooking_notes'));
      for (const it of allItems.results || []) {
        if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
        itemsByOrder.get(it.order_id).push(it);
      }
    }
    const academics = await loadStudentAcademics(env.DB, pageRows.map((o) => o.student_id));
    const orders = pageRows.map((o) => ({
      ...o,
      ...academicFields(academics, o.student_id),
      student_phone: o.student_phone || '',
      // Counter staff see the 6-digit code so they can match it against what the student shows
      items: itemsByOrder.get(o.id) || []
    }));

    // Orders whose vendor_id no longer exists in food_vendors (legacy/deleted vendors) would be
    // invisible under every vendor filter — surface them so the admin can still find them.
    const orphanRes = await env.DB.prepare(`
      SELECT o.vendor_id AS vendor_id, MAX(o.vendor_name) AS vendor_name, COUNT(*) AS order_count
      FROM food_orders o
      LEFT JOIN food_vendors v ON v.id = o.vendor_id
      WHERE v.id IS NULL
      GROUP BY o.vendor_id
    `).all();

    return successResponse({
      orders,
      orphanVendors: getFoodVendorScope(context?.admin) ? [] : (orphanRes.results || []),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1
      },
      metrics: {
        totalFilteredValue: aggRow?.totalValue || 0,
        paidFilteredValue: aggRow?.paidValue || 0
      }
    });
  } catch (err) {
    console.error('Admin Get Food Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food orders', 500);
  }
}

// 6. Get Single Order Detail
export async function handleAdminGetFoodOrderById(request, env, context, orderId) {
  try {
    await ensureFoodTables(env.DB);
    const order = await env.DB.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(orderId).first();
    if (!order || !inScope(context, order.vendor_id)) return errorResponse('NOT_FOUND', 'Order not found', 404);

    const items = await env.DB.prepare(`SELECT * FROM food_order_items WHERE order_id = ?`).bind(orderId).all();

    const academics = await loadStudentAcademics(env.DB, [order.student_id]);
    return successResponse({
      order: {
        ...order,
        ...academicFields(academics, order.student_id),
        student_phone: order.student_phone || '',
        items: items.results || []
      }
    });
  } catch (err) {
    console.error('Admin Get Single Food Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food order details', 500);
  }
}

// 7. Admin Cancel Food Order (with Automatic Stock Restoral)
export async function handleAdminCancelFoodOrder(request, env, context, orderId) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { reason } = body;

    const order = await env.DB.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(orderId).first();
    if (!order || !inScope(context, order.vendor_id)) return errorResponse('NOT_FOUND', 'Order not found', 404);

    if (order.order_status === 'cancelled') {
      return errorResponse('CONFLICT', 'Order is already cancelled', 409);
    }
    if (order.order_status === 'collected') {
      return errorResponse('CONFLICT', 'Cannot cancel an order that has already been collected', 409);
    }
    if (order.payment_status === 'paid' && order.payment_method === 'ONLINE_UPI') {
      return errorResponse('CONFLICT', 'This order was paid online. BLINTZY has no refund system, so a paid order cannot be cancelled — it must be served.', 409);
    }

    const now = Date.now();
    const statements = [
      env.DB.prepare(`
        UPDATE food_orders 
        SET order_status = 'cancelled', updated_at = ?
        WHERE id = ?
      `).bind(now, orderId)
    ];

    // Restore stock for all items
    const orderItems = await env.DB.prepare(`
      SELECT product_id, quantity FROM food_order_items WHERE order_id = ?
    `).bind(orderId).all();

    for (const item of (orderItems.results || [])) {
      statements.push(
        env.DB.prepare(`
          UPDATE food_menu_items 
          SET stock = stock + ?, is_available = CASE WHEN stock <= 0 THEN 1 ELSE is_available END, updated_at = ?
          WHERE id = ?
        `).bind(item.quantity, now, item.product_id)
      );

      const logId = `inv_log_${crypto.randomUUID().replace(/-/g, '')}`;
      statements.push(
        env.DB.prepare(`
          INSERT INTO food_inventory_logs (id, vendor_id, product_id, change_amount, new_stock, reason, created_at)
          SELECT ?, ?, ?, ?, stock, ?, ? FROM food_menu_items WHERE id = ?
        `).bind(logId, order.vendor_id, item.product_id, item.quantity, `Restored via Admin Cancellation: ${reason || 'Admin Intervention'}`, now, item.product_id)
      );
    }

    statements.push(
      env.DB.prepare(`
        INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
        VALUES (?, ?, ?, 'cancelled', 'admin', ?, ?, ?)
      `).bind(`fsh_${crypto.randomUUID().replace(/-/g, '')}`, orderId, order.order_status, context.admin?.id || 'admin', reason || 'Admin cancellation', now)
    );

    await env.DB.batch(statements);
    await refundCoinsForOrder(env.DB, orderId);
    invalidateFoodProductsCache();

    await logAdminFoodAudit(
      env.DB,
      context.admin,
      'order_cancellation',
      'order',
      orderId,
      { orderNumber: order.order_number, vendorId: order.vendor_id, grandTotal: order.grand_total },
      reason || 'Administrative order cancellation'
    );

    return successResponse({
      success: true,
      orderId,
      orderNumber: order.order_number,
      status: 'cancelled',
      message: 'Order cancelled and stock restored successfully'
    });
  } catch (err) {
    console.error('Admin Cancel Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to cancel order', 500);
  }
}

// 8. Admin Status Override
export async function handleAdminPatchFoodOrderStatus(request, env, context, orderId) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { paymentStatus, reason } = body;
    // The admin UI sends 'ready'; the canonical stored value is 'ready_for_pickup'
    const orderStatus = body.orderStatus === 'ready' ? 'ready_for_pickup' : body.orderStatus;

    const order = await env.DB.prepare(`SELECT * FROM food_orders WHERE id = ?`).bind(orderId).first();
    if (!order || !inScope(context, order.vendor_id)) return errorResponse('NOT_FOUND', 'Order not found', 404);

    const ORDER_STATUSES = ['payment_pending', 'confirmed', 'preparing', 'ready_for_pickup', 'collected'];
    const PAYMENT_STATUSES = ['pending', 'paid', 'failed'];
    if (orderStatus !== undefined && orderStatus !== null && orderStatus !== order.order_status) {
      if (orderStatus === 'cancelled') {
        return errorResponse('BAD_REQUEST', 'Use the Cancel Order action to cancel (it restores stock).', 400);
      }
      if (!ORDER_STATUSES.includes(orderStatus)) {
        return errorResponse('BAD_REQUEST', `Invalid orderStatus. Allowed: ${ORDER_STATUSES.join(', ')}`, 400);
      }
      if (orderStatus === 'collected' && getFoodVendorScope(context?.admin)) {
        return errorResponse('FORBIDDEN', 'Hand the order over by entering the student\'s pickup code (Pickup Desk) - it cannot be marked collected by hand.', 403);
      }
      if (order.order_status === 'cancelled') {
        return errorResponse('CONFLICT', 'A cancelled order cannot be reopened (stock was already restored). Ask the student to place a new order.', 409);
      }
    }
    if (paymentStatus !== undefined && paymentStatus !== null && !PAYMENT_STATUSES.includes(paymentStatus)) {
      return errorResponse('BAD_REQUEST', `Invalid paymentStatus. Allowed: ${PAYMENT_STATUSES.join(', ')}`, 400);
    }
    if (!reason || !String(reason).trim()) {
      return errorResponse('BAD_REQUEST', 'A reason is required for manual overrides.', 400);
    }

    const now = Date.now();
    const newOrderStatus = orderStatus || order.order_status;
    const newPaymentStatus = paymentStatus || order.payment_status;
    const collectedAt = (newOrderStatus === 'collected' && !order.collected_at) ? now : order.collected_at;

    await env.DB.prepare(`
      UPDATE food_orders 
      SET order_status = ?, payment_status = ?, collected_at = ?, updated_at = ?
      WHERE id = ?
    `).bind(newOrderStatus, newPaymentStatus, collectedAt, now, orderId).run();

    if (newOrderStatus !== order.order_status) {
      await env.DB.prepare(`
        INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
        VALUES (?, ?, ?, ?, 'admin', ?, ?, ?)
      `).bind(`fsh_${crypto.randomUUID().replace(/-/g, '')}`, orderId, order.order_status, newOrderStatus, context.admin?.id || 'admin', String(reason).trim(), now).run();
    }

    if (newOrderStatus !== order.order_status) notifyFoodStatus(env, order, newOrderStatus);

    await logAdminFoodAudit(
      env.DB,
      context.admin,
      'order_status_override',
      'order',
      orderId,
      { previousStatus: order.order_status, newOrderStatus, previousPaymentStatus: order.payment_status, newPaymentStatus },
      reason || 'Admin manual status intervention'
    );

    return successResponse({
      success: true,
      orderId,
      orderStatus: newOrderStatus,
      paymentStatus: newPaymentStatus
    });
  } catch (err) {
    console.error('Admin Patch Order Status Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update order status', 500);
  }
}

// 9. Payment Reconciliation Module
export async function handleAdminGetFoodReconciliation(request, env, context) {
  try {
    await ensureFoodTables(env.DB);

    // Global Payment Breakdown
    const totals = await env.DB.prepare(`
      SELECT 
        COALESCE(SUM(CASE WHEN payment_method = 'ONLINE_UPI' AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as onlinePaidTotal,
        COALESCE(SUM(CASE WHEN payment_method = 'ONLINE_UPI' AND payment_status = 'paid' THEN 1 ELSE 0 END), 0) as onlinePaidCount,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as cashCollectedTotal,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'paid' THEN 1 ELSE 0 END), 0) as cashCollectedCount,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'pending' AND order_status != 'cancelled' THEN grand_total ELSE 0 END), 0) as cashPendingTotal,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'pending' AND order_status != 'cancelled' THEN 1 ELSE 0 END), 0) as cashPendingCount,
        COALESCE(SUM(CASE WHEN payment_status = 'failed' THEN grand_total ELSE 0 END), 0) as failedTotal,
        COALESCE(SUM(CASE WHEN payment_status = 'failed' THEN 1 ELSE 0 END), 0) as failedCount
      FROM food_orders
    `).first();

    // Per-Vendor Settlement Position
    const vendors = await env.DB.prepare(`SELECT * FROM food_vendors`).all();
    const vendorSettlements = await Promise.all((vendors.results || []).map(async (v) => {
      const vStats = await env.DB.prepare(`
        SELECT 
          COALESCE(SUM(CASE WHEN payment_method = 'ONLINE_UPI' AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as onlineCollected,
          COALESCE(SUM(CASE WHEN payment_method = 'CASH_AT_COUNTER' AND payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as cashCollected,
          COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN grand_total ELSE 0 END), 0) as totalGrossSales,
          COUNT(*) as totalOrders
        FROM food_orders
        WHERE vendor_id = ? AND order_status != 'cancelled'
      `).bind(v.id).first();

      const settledResult = await env.DB.prepare(`
        SELECT COALESCE(SUM(amount), 0) as totalSettled
        FROM food_settlements
        WHERE vendor_id = ?
      `).bind(v.id).first();

      const totalGross = vStats?.totalGrossSales || 0;
      const onlineCollected = vStats?.onlineCollected || 0;
      const cashHeldByVendor = vStats?.cashCollected || 0;
      const totalSettledToDate = settledResult?.totalSettled || 0;

      // Net amount owed by platform to vendor for Online UPI payments
      const netPayable = Math.max(0, onlineCollected - totalSettledToDate);

      return {
        vendorId: v.id,
        vendorName: v.name,
        counterLocation: v.counter_location,
        status: v.status,
        totalOrders: vStats?.totalOrders || 0,
        totalGrossSales: totalGross,
        onlineCollectedByPlatform: onlineCollected,
        cashCollectedByVendor: cashHeldByVendor,
        totalSettledToDate,
        netPayableToVendor: netPayable
      };
    }));

    // Recent Settlements History
    const settlementsHistory = await env.DB.prepare(`
      SELECT s.*, v.name as vendor_name
      FROM food_settlements s
      LEFT JOIN food_vendors v ON s.vendor_id = v.id
      ORDER BY s.created_at DESC
      LIMIT 20
    `).all();

    return successResponse({
      totals: {
        onlinePaidTotal: totals?.onlinePaidTotal || 0,
        onlinePaidCount: totals?.onlinePaidCount || 0,
        cashCollectedTotal: totals?.cashCollectedTotal || 0,
        cashCollectedCount: totals?.cashCollectedCount || 0,
        cashPendingTotal: totals?.cashPendingTotal || 0,
        cashPendingCount: totals?.cashPendingCount || 0,
        failedTotal: totals?.failedTotal || 0,
        failedCount: totals?.failedCount || 0,
        actualVerifiedRevenue: (totals?.onlinePaidTotal || 0) + (totals?.cashCollectedTotal || 0)
      },
      vendorPositions: vendorSettlements,
      settlementHistory: settlementsHistory.results || []
    });
  } catch (err) {
    console.error('Admin Food Reconciliation Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve reconciliation data', 500);
  }
}

// 10. Record Vendor Settlement Payout
export async function handleAdminPostFoodSettlement(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { vendorId, amount, orderCount, referenceId, notes } = body;

    if (!vendorId || !amount || amount <= 0) {
      return errorResponse('BAD_REQUEST', 'vendorId and a positive amount are required', 400);
    }

    const payout = parseFloat(amount);
    if (!Number.isFinite(payout) || payout <= 0) {
      return errorResponse('BAD_REQUEST', 'amount must be a positive number', 400);
    }
    const vendorRow = await env.DB.prepare(`SELECT id FROM food_vendors WHERE id = ?`).bind(vendorId).first();
    if (!vendorRow) return errorResponse('NOT_FOUND', 'Vendor not found', 404);

    if (referenceId) {
      const dup = await env.DB.prepare(`SELECT id FROM food_settlements WHERE reference_id = ? AND vendor_id = ?`).bind(referenceId, vendorId).first();
      if (dup) return errorResponse('CONFLICT', 'A settlement with this reference ID already exists for this vendor', 409);
    }

    // Never pay out more than the online UPI money the platform actually holds for this vendor
    const owed = await env.DB.prepare(`
      SELECT COALESCE(SUM(CASE WHEN payment_method = 'ONLINE_UPI' AND payment_status = 'paid' AND order_status != 'cancelled' THEN grand_total ELSE 0 END), 0) AS online
      FROM food_orders WHERE vendor_id = ?
    `).bind(vendorId).first();
    const paidOut = await env.DB.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM food_settlements WHERE vendor_id = ?`).bind(vendorId).first();
    const netPayable = Math.max(0, (owed?.online || 0) - (paidOut?.total || 0));
    if (payout > netPayable + 0.001) {
      return errorResponse('BAD_REQUEST', `Payout ₹${payout} exceeds the net payable ₹${netPayable} for this vendor`, 400);
    }

    const id = `stl_${crypto.randomUUID().replace(/-/g, '')}`;
    const now = Date.now();

    await env.DB.prepare(`
      INSERT INTO food_settlements (
        id, vendor_id, amount, order_count, status, reference_id, notes, created_by, created_at
      ) VALUES (?, ?, ?, ?, 'settled', ?, ?, ?, ?)
    `).bind(
      id,
      vendorId,
      payout,
      parseInt(orderCount || '0', 10),
      referenceId || `TXN-${Date.now()}`,
      notes || 'Scheduled vendor payout',
      context.admin?.email || 'admin@blintzy.com',
      now
    ).run();

    await logAdminFoodAudit(
      env.DB,
      context.admin,
      'vendor_settlement_recorded',
      'settlement',
      id,
      { vendorId, amount, referenceId },
      notes || 'Vendor settlement payout recorded'
    );

    return successResponse({
      success: true,
      settlementId: id,
      amount,
      message: 'Settlement record created successfully'
    });
  } catch (err) {
    console.error('Admin Post Settlement Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to record vendor settlement', 500);
  }
}

// 11. Central Food Analytics
export async function handleAdminGetFoodAnalytics(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const days = parseInt(url.searchParams.get('days') || '14', 10);
    const rangeStart = Date.now() - (days * 24 * 60 * 60 * 1000);
    const sc = scopeSql(context, 'vendor_id');
    const scO = scopeSql(context, 'o.vendor_id');

    // 1. Daily order trend
    const ordersResult = await env.DB.prepare(`
      SELECT created_at, grand_total, order_status, payment_method, vendor_id
      FROM food_orders
      WHERE created_at >= ?${sc.sql}
      ORDER BY created_at ASC
    `).bind(rangeStart, ...sc.params).all();

    const orders = ordersResult.results || [];
    const dailyMap = {};

    for (let i = 0; i < days; i++) {
      const d = new Date(rangeStart + (i * 24 * 60 * 60 * 1000));
      const key = d.toISOString().split('T')[0];
      dailyMap[key] = { date: key, orders: 0, revenue: 0, completed: 0, cancelled: 0 };
    }

    orders.forEach(o => {
      const d = new Date(o.created_at).toISOString().split('T')[0];
      if (!dailyMap[d]) {
        dailyMap[d] = { date: d, orders: 0, revenue: 0, completed: 0, cancelled: 0 };
      }
      dailyMap[d].orders += 1;
      if (o.order_status === 'collected') dailyMap[d].completed += 1;
      if (o.order_status === 'cancelled') dailyMap[d].cancelled += 1;
      if (o.order_status !== 'cancelled') dailyMap[d].revenue += o.grand_total;
    });

    const dailyTrend = Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date));

    // 2. Vendor Comparison
    const vendorComparison = await env.DB.prepare(`
      SELECT 
        vendor_id, vendor_name,
        COUNT(*) as totalOrders,
        COALESCE(SUM(CASE WHEN order_status != 'cancelled' THEN grand_total ELSE 0 END), 0) as totalRevenue,
        COALESCE(AVG(CASE WHEN order_status != 'cancelled' THEN grand_total ELSE NULL END), 0) as averageTicket,
        SUM(CASE WHEN order_status = 'cancelled' THEN 1 ELSE 0 END) as cancelledOrders
      FROM food_orders
      WHERE created_at >= ?${sc.sql}
      GROUP BY vendor_id
    `).bind(rangeStart, ...sc.params).all();

    // 3. Best Selling Products (Top 8)
    const bestSellers = await env.DB.prepare(`
      SELECT 
        i.product_id, i.product_name, i.category_id, i.dietary,
        SUM(i.quantity) as totalUnitsSold,
        SUM(i.item_total) as totalSales
      FROM food_order_items i
      JOIN food_orders o ON i.order_id = o.id
      WHERE o.created_at >= ? AND o.order_status != 'cancelled'${scO.sql}
      GROUP BY i.product_id
      ORDER BY totalUnitsSold DESC
      LIMIT 8
    `).bind(rangeStart, ...scO.params).all();

    // 4. Category Performance
    const categoryStats = await env.DB.prepare(`
      SELECT 
        COALESCE(i.category_id, 'Other') as category,
        SUM(i.quantity) as unitsSold,
        SUM(i.item_total) as categoryRevenue
      FROM food_order_items i
      JOIN food_orders o ON i.order_id = o.id
      WHERE o.created_at >= ? AND o.order_status != 'cancelled'${scO.sql}
      GROUP BY i.category_id
      ORDER BY categoryRevenue DESC
    `).bind(rangeStart, ...scO.params).all();

    // 5. Payment Method Breakdown
    const paymentMethods = await env.DB.prepare(`
      SELECT 
        payment_method,
        COUNT(*) as count,
        COALESCE(SUM(grand_total), 0) as totalValue
      FROM food_orders
      WHERE created_at >= ? AND order_status != 'cancelled'${sc.sql}
      GROUP BY payment_method
    `).bind(rangeStart, ...sc.params).all();

    // 6. Cancellation Rate
    const totalOrdersCount = orders.length;
    const cancelledCount = orders.filter(o => o.order_status === 'cancelled').length;
    const cancellationRate = totalOrdersCount > 0 ? ((cancelledCount / totalOrdersCount) * 100).toFixed(1) : 0;

    return successResponse({
      timeframeDays: days,
      summary: {
        totalOrders: totalOrdersCount,
        totalRevenue: orders.filter(o => o.order_status !== 'cancelled').reduce((acc, o) => acc + o.grand_total, 0),
        cancellationRate: `${cancellationRate}%`,
        cancelledCount
      },
      dailyTrend,
      vendorComparison: vendorComparison.results || [],
      bestSellers: bestSellers.results || [],
      categoryStats: categoryStats.results || [],
      paymentMethods: paymentMethods.results || []
    });
  } catch (err) {
    console.error('Admin Food Analytics Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food analytics', 500);
  }
}

// 12. Central Inventory Oversight
export async function handleAdminGetFoodInventory(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = url.searchParams.get('vendorId');

    let conditions = ['1=1'];
    let params = [];
    const iScope = scopeSql(context, 'm.vendor_id');
    if (iScope.sql) { conditions.push(iScope.sql.replace(/^ AND /, '')); params.push(...iScope.params); }
    if (vendorId && vendorId !== 'all') {
      conditions.push('m.vendor_id = ?');
      params.push(vendorId);
    }

    const whereClause = conditions.join(' AND ');

    const itemsResult = await env.DB.prepare(`
      SELECT m.*, v.name as vendor_name, v.counter_location
      FROM food_menu_items m
      LEFT JOIN food_vendors v ON m.vendor_id = v.id
      WHERE ${whereClause}
      ORDER BY m.stock ASC, m.name ASC
    `).bind(...params).all();

    const itemRatings = await getItemRatingMap(env.DB);
    const items = (itemsResult.results || []).map((m) => ({ ...m, rating: itemRatings[m.id]?.avg ?? null, rating_count: itemRatings[m.id]?.count ?? 0 }));
    const lowStockCount = items.filter(i => i.stock <= 10).length;
    const soldOutCount = items.filter(i => i.stock === 0 || i.is_available === 0).length;

    const priceWin = await getPricingWindow(env.DB);
    return successResponse({
      items,
      eventDayAt: priceWin.eventDayAt,
      metrics: {
        totalItems: items.length,
        lowStockCount,
        soldOutCount
      }
    });
  } catch (err) {
    console.error('Admin Get Food Inventory Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to get inventory overview', 500);
  }
}

// 13. Inventory Audit Logs
export async function handleAdminGetFoodInventoryLogs(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '30', 10)));

    const logsResult = await env.DB.prepare(`
      SELECT l.*, m.name as product_name, v.name as vendor_name
      FROM food_inventory_logs l
      LEFT JOIN food_menu_items m ON l.product_id = m.id
      LEFT JOIN food_vendors v ON l.vendor_id = v.id
      WHERE 1=1${scopeSql(context, 'l.vendor_id').sql}
      ORDER BY l.created_at DESC
      LIMIT ?
    `).bind(...scopeSql(context, 'l.vendor_id').params, limit).all();

    return successResponse({ logs: logsResult.results || [] });
  } catch (err) {
    console.error('Admin Get Inventory Logs Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve inventory logs', 500);
  }
}

// 14. Admin Adjust Inventory Stock (with Mandatory Audit Reason)
export async function handleAdminAdjustFoodInventory(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { productId, newStock, isAvailable, reason } = body;

    if (!productId || newStock === undefined || !reason || reason.trim().length === 0) {
      return errorResponse('BAD_REQUEST', 'productId, newStock, and an explicit reason are mandatory for admin adjustments', 400);
    }

    const item = await env.DB.prepare(`SELECT * FROM food_menu_items WHERE id = ?`).bind(productId).first();
    if (!item || !inScope(context, item.vendor_id)) return errorResponse('NOT_FOUND', 'Item not found', 404);

    const stockNum = Math.max(0, parseInt(newStock, 10));
    const availNum = typeof isAvailable === 'boolean' ? (isAvailable ? 1 : 0) : (stockNum > 0 ? 1 : 0);
    const now = Date.now();

    await env.DB.prepare(`
      UPDATE food_menu_items 
      SET stock = ?, is_available = ?, updated_at = ?
      WHERE id = ?
    `).bind(stockNum, availNum, now, productId).run();

    invalidateFoodProductsCache();

    const diff = stockNum - item.stock;
    const logId = `inv_adj_${crypto.randomUUID().replace(/-/g, '')}`;
    await env.DB.prepare(`
      INSERT INTO food_inventory_logs (id, vendor_id, product_id, change_amount, new_stock, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(logId, item.vendor_id, productId, diff, stockNum, `Admin Adjustment: ${reason.trim()}`, now).run();

    await logAdminFoodAudit(
      env.DB,
      context.admin,
      'inventory_adjustment',
      'product',
      productId,
      { previousStock: item.stock, newStock: stockNum, diff, isAvailable: Boolean(availNum) },
      reason.trim()
    );

    return successResponse({
      success: true,
      productId,
      newStock: stockNum,
      isAvailable: Boolean(availNum),
      message: 'Stock updated and audit log recorded successfully'
    });
  } catch (err) {
    console.error('Admin Adjust Food Inventory Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to adjust inventory', 500);
  }
}

// 15. Admin Audit Logs
export async function handleAdminGetFoodAuditLogs(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '50', 10)));

    const logsResult = await env.DB.prepare(`
      SELECT * FROM food_admin_audit_logs ORDER BY created_at DESC LIMIT ?
    `).bind(limit).all();

    return successResponse({ logs: logsResult.results || [] });
  } catch (err) {
    console.error('Admin Get Food Audit Logs Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food audit logs', 500);
  }
}



/**
 * ============================================================================
 * STEP 11: ADMIN VENDOR ONBOARDING APPROVALS & MANAGEMENT
 * ============================================================================
 */

/**
 * 16. Get Vendor Onboarding Applications
 * GET /api/admin/food/vendors/applications
 */

/**
 * 17. Approve Vendor Onboarding
 * POST /api/admin/food/vendors/:id/approve
 */

/**
 * 18. Reject Vendor Onboarding
 * POST /api/admin/food/vendors/:id/reject
 */



/**
 * Operational alerts for the Food Hub: stuck orders, low stock, paused/closed counters, poor ratings.
 * GET /api/admin/food/alerts
 */
export async function handleAdminGetFoodAlerts(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const now = Date.now();
    const MIN = 60 * 1000;
    const alerts = [];

    const stuckSpecs = [
      { status: 'confirmed', afterMin: 15, severity: 'warning', text: 'confirmed but the counter has not started cooking' },
      { status: 'preparing', afterMin: 45, severity: 'warning', text: 'still cooking' },
      { status: 'ready_for_pickup', afterMin: 90, severity: 'info', text: 'ready but not collected' },
    ];
    for (const spec of stuckSpecs) {
      const rows = await env.DB.prepare(`
        SELECT o.id, o.order_number, o.token_number, o.updated_at, o.vendor_id, v.name AS vendor_name
        FROM food_orders o LEFT JOIN food_vendors v ON v.id = o.vendor_id
        WHERE o.order_status = ? AND o.updated_at < ? AND o.updated_at > ?
        ORDER BY o.updated_at ASC LIMIT 20
      `).bind(spec.status, now - spec.afterMin * MIN, now - 24 * 60 * MIN).all(); // older than a day = abandoned, not a live alert
      for (const r of rows.results || []) {
        alerts.push({
          type: 'stuck_order', severity: spec.severity, vendorId: r.vendor_id, orderId: r.id,
          title: `Order #${r.order_number} ${spec.text}`,
          detail: `${r.vendor_name || 'Counter'} · ${Math.round((now - r.updated_at) / MIN)} min in "${spec.status}"`,
        });
      }
    }

    const low = await env.DB.prepare(`
      SELECT m.id, m.name, m.stock, m.vendor_id, v.name AS vendor_name
      FROM food_menu_items m LEFT JOIN food_vendors v ON v.id = m.vendor_id
      WHERE m.is_available = 1 AND m.stock <= 5 AND COALESCE(v.status, 'active') = 'active'
      ORDER BY m.stock ASC LIMIT 30
    `).all();
    for (const r of low.results || []) {
      alerts.push({
        type: 'low_stock', severity: r.stock <= 0 ? 'critical' : 'info', vendorId: r.vendor_id,
        title: `${r.name}: only ${r.stock} left`, detail: r.vendor_name || '',
      });
    }

    const paused = await env.DB.prepare(`
      SELECT id, name FROM food_vendors WHERE status = 'active' AND COALESCE(is_accepting_orders, 1) = 0
    `).all();
    for (const r of paused.results || []) {
      alerts.push({ type: 'counter_paused', severity: 'warning', vendorId: r.id, title: `${r.name} is not accepting orders`, detail: 'Paused by the counter or admin' });
    }

    try {
      const bad = await env.DB.prepare(`
        SELECT r.vendor_id, v.name, ROUND(AVG(r.rating), 1) AS avg, COUNT(*) AS n
        FROM food_order_ratings r LEFT JOIN food_vendors v ON v.id = r.vendor_id
        GROUP BY r.vendor_id HAVING n >= 5 AND avg < 3.5
      `).all();
      for (const r of bad.results || []) {
        alerts.push({ type: 'low_rating', severity: 'warning', vendorId: r.vendor_id, title: `${r.name || r.vendor_id} rated ${r.avg}/5`, detail: `${r.n} ratings` });
      }
    } catch { /* no ratings yet */ }

    const order = { critical: 0, warning: 1, info: 2 };
    alerts.sort((a, b) => order[a.severity] - order[b.severity]);
    return successResponse({ alerts, counts: { total: alerts.length, critical: alerts.filter(a => a.severity === 'critical').length, warning: alerts.filter(a => a.severity === 'warning').length } });
  } catch (err) {
    console.error('Admin Food Alerts Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load alerts', 500);
  }
}


/**
 * Admin verifies a pickup with the student's 6-digit code (same code the student sees in the app).
 * POST /api/admin/food/orders/:id/verify-pickup   body: { code }
 */
export async function handleAdminVerifyFoodPickup(request, env, context, orderId) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const code = String(body.code || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return errorResponse('BAD_REQUEST', 'Enter the 6-digit pickup code shown in the student app.', 400);
    }

    const order = await env.DB.prepare(`SELECT * FROM food_orders WHERE id = ? OR order_number = ?`).bind(orderId, orderId).first();
    if (!order || !inScope(context, order.vendor_id)) return errorResponse('NOT_FOUND', 'Order not found', 404);

    if (order.order_status === 'collected') return errorResponse('CONFLICT', `Token #${order.token_number} was already collected.`, 409);
    if (order.order_status === 'cancelled') return errorResponse('CONFLICT', 'This order was cancelled and cannot be handed over.', 409);
    if (order.payment_method === 'ONLINE_UPI' && order.payment_status !== 'paid') {
      return errorResponse('PAYMENT_NOT_VERIFIED', 'Online payment is not verified yet. Do not release this order.', 402);
    }
    if (order.pickup_otp !== code) {
      return errorResponse('FORBIDDEN', 'Wrong code. It does not match this order.', 403);
    }

    const now = Date.now();
    const paymentStatus = order.payment_method === 'CASH_AT_COUNTER' ? 'paid' : order.payment_status;
    const claim = await env.DB.prepare(`
      UPDATE food_orders SET order_status = 'collected', payment_status = ?, collected_at = ?, updated_at = ?
      WHERE id = ? AND order_status NOT IN ('collected', 'cancelled')
    `).bind(paymentStatus, now, now, order.id).run();
    if (!claim.meta || claim.meta.changes !== 1) {
      return errorResponse('CONFLICT', 'The order changed while verifying. Please refresh.', 409);
    }

    await env.DB.prepare(`
      INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
      VALUES (?, ?, ?, 'collected', 'admin', ?, 'Pickup verified by admin with student code', ?)
    `).bind(`fsh_${crypto.randomUUID().replace(/-/g, '')}`, order.id, order.order_status, context.admin?.id || 'admin', now).run().catch(() => {});

    notifyFoodStatus(env, order, 'collected');
    await logAdminFoodAudit(env.DB, context.admin, 'order_pickup_verified', 'order', order.id,
      { orderNumber: order.order_number, token: order.token_number }, 'Pickup verified by admin');

    return successResponse({ verified: true, orderStatus: 'collected', tokenNumber: order.token_number, paymentStatus, collectedAt: now });
  } catch (err) {
    console.error('Admin Verify Pickup Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify pickup', 500);
  }
}


// ---------------------------------------------------------------------------
// CSV export of food orders (Orders tab -> Export)
// GET /api/admin/food/orders-export?dateRange=today|7d|30d|all&vendorId=&status=
// ---------------------------------------------------------------------------
const csvCell = (v) => {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // neutralise spreadsheet formula injection
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export async function handleAdminExportFoodOrders(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const dateRange = url.searchParams.get('dateRange') || '7d';
    const vendorId = url.searchParams.get('vendorId');
    const status = url.searchParams.get('status');
    const where = ['1=1'];
    const params = [];
    const eScope = scopeSql(context);
    if (eScope.sql) { where.push(eScope.sql.replace(/^ AND /, '')); params.push(...eScope.params); }
    if (vendorId && vendorId !== 'all') { where.push('vendor_id = ?'); params.push(vendorId); }
    if (status && status !== 'all') { where.push('order_status = ?'); params.push(status === 'ready' ? 'ready_for_pickup' : status); }
    if (dateRange === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); where.push('created_at >= ?'); params.push(d.getTime()); }
    else if (dateRange === '7d') { where.push('created_at >= ?'); params.push(Date.now() - 7 * 86400000); }
    else if (dateRange === '30d') { where.push('created_at >= ?'); params.push(Date.now() - 30 * 86400000); }
    const rows = await env.DB.prepare(`
      SELECT order_number, token_number, created_at, student_name, vendor_name, payment_method, payment_status,
             order_status, subtotal, discount, grand_total, collected_at
      FROM food_orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 5000
    `).bind(...params).all();
    const head = ['Order','Token','Placed at','Student','Counter','Payment method','Payment status','Order status','Subtotal','Discount','Total','Collected at'];
    const iso = (t) => (t ? new Date(t).toISOString() : '');
    const lines = [head.join(',')];
    for (const r of rows.results || []) {
      lines.push([r.order_number, r.token_number, iso(r.created_at), r.student_name, r.vendor_name, r.payment_method, r.payment_status, r.order_status, r.subtotal, r.discount, r.grand_total, iso(r.collected_at)].map(csvCell).join(','));
    }
    return new Response('\ufeff' + lines.join('\r\n'), {
      status: 200,
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="food-orders-${dateRange}.csv"` }
    });
  } catch (err) {
    console.error('Food orders export error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to export orders', 500);
  }
}

// ---------------------------------------------------------------------------
// Support: problems reported by students on their orders
// ---------------------------------------------------------------------------
export async function handleAdminListFoodIssues(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const status = new URL(request.url).searchParams.get('status') || 'open';
    const iss = scopeSql(context, 'o.vendor_id');
    const conds = [];
    if (status !== 'all') conds.push('i.status = ?');
    if (iss.sql) conds.push(iss.sql.replace(/^ AND /, ''));
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const stmt = env.DB.prepare(`
      SELECT i.id, i.order_id, i.issue_type AS category, i.description AS message, i.status, i.resolution_notes AS admin_note, i.created_at, i.updated_at,
             o.order_number, o.token_number, o.student_name, o.student_phone, o.vendor_name, o.grand_total, o.order_status
      FROM food_order_issues i LEFT JOIN food_orders o ON o.id = i.order_id
      ${where} ORDER BY i.created_at DESC LIMIT 200
    `);
    const binds = [...(status !== 'all' ? [status] : []), ...iss.params];
    const rows = binds.length ? await stmt.bind(...binds).all() : await stmt.all();
    const counts = await env.DB.prepare(`SELECT i.status AS status, COUNT(*) c FROM food_order_issues i LEFT JOIN food_orders o ON o.id = i.order_id WHERE 1=1${iss.sql} GROUP BY i.status`).bind(...iss.params).all();
    return successResponse({
      issues: (rows.results || []).map((r) => ({ ...r, student_phone: r.student_phone ? String(r.student_phone).replace(/(\d{2})\d{4}(\d{4})/, '$1****$2') : '' })),
      counts: Object.fromEntries((counts.results || []).map((c) => [c.status, c.c]))
    });
  } catch (err) {
    console.error('List food issues error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load reported problems', 500);
  }
}

export async function handleAdminUpdateFoodIssue(request, env, context, issueId) {
  try {
    await ensureFoodTables(env.DB);
    const { status, note } = await request.json().catch(() => ({}));
    if (!['open', 'in_progress', 'resolved', 'rejected'].includes(status)) {
      return errorResponse('BAD_REQUEST', 'status must be open, in_progress, resolved or rejected', 400);
    }
    const issue = await env.DB.prepare(`SELECT i.*, o.order_number, o.vendor_id AS o_vendor FROM food_order_issues i LEFT JOIN food_orders o ON o.id = i.order_id WHERE i.id = ?`).bind(issueId).first();
    if (!issue || !inScope(context, issue.o_vendor)) return errorResponse('NOT_FOUND', 'Reported problem not found', 404);
    const now = Date.now();
    const done = status === 'resolved' || status === 'rejected';
    await env.DB.prepare(`UPDATE food_order_issues SET status = ?, resolution_notes = ?, updated_at = ? WHERE id = ?`)
      .bind(status, String(note || '').trim().slice(0, 500) || issue.resolution_notes || null, now, issueId).run();
    if (done && issue.student_id) {
      sendUnifiedNotification(env, {
        studentId: issue.student_id,
        title: status === 'resolved' ? 'Your problem was resolved ✅' : 'Update on your reported problem',
        body: `Order #${issue.order_number || ''}: ${String(note || (status === 'resolved' ? 'We have sorted this out.' : 'We reviewed your report.')).slice(0, 140)}`,
        category: 'food', icon: 'Utensils', actionLabel: 'View Order', actionUrl: `/app/campus-food/orders/${issue.order_id}`,
        dedupeKey: `food_issue_${issueId}_${status}`, relatedOrderId: issue.order_id, data: { issueId, status }
      }).catch(() => {});
    }
    await logAdminFoodAudit(env.DB, context.admin, 'food_issue_updated', 'issue', issueId, { status, orderId: issue.order_id }, note || '');
    return successResponse({ updated: true });
  } catch (err) {
    console.error('Update food issue error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update reported problem', 500);
  }
}
