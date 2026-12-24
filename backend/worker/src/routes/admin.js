import { errorResponse, successResponse } from '../utils/response.js';
import { 
  getPayments, getVendors, getAuditLogs, getAnalytics, 
  getContent, createContent, updateContent, deleteContent, getExports, getPublicStatus, getOrders,
  updateAdminOrderStatus, updateAdminOrdersBulk, getDashboardStats, getDatabaseUsage, getOrderDetails,
  updateAdminOrderVendor, getDocumentAccessMetadata, getCommonManualBatches, validateImportOrders
} from '../services/adminService.js';
import { createVendor, getVendor, updateVendor, updateVendorStatus, resetVendorPassword, getVendorStats } from '../services/vendorManagementService.js';
import { sendUnifiedNotification } from '../services/notificationService.js';

export async function handleAdminGetPayments(request, env) {
  const url = new URL(request.url);
  return successResponse(await getPayments(env.DB, { 
    search: url.searchParams.get('search'), status: url.searchParams.get('status'),
    page: parseInt(url.searchParams.get('page') || '1'), limit: parseInt(url.searchParams.get('limit') || '25')
  }));
}

export async function handleAdminGetVendors(request, env) {
  const url = new URL(request.url);
  return successResponse(await getVendors(env.DB, { 
    search: url.searchParams.get('search'), status: url.searchParams.get('status'),
    page: parseInt(url.searchParams.get('page') || '1'), limit: parseInt(url.searchParams.get('limit') || '25')
  }));
}

export async function handleAdminPostVendor(request, env, context) {
  const body = await request.json();
  const res = await createVendor(env.DB, env, body, context.admin.id);
  if (res.error) return errorResponse(res.error.includes('exists') ? 'CONFLICT' : 'BAD_REQUEST', res.error, res.status);
  return successResponse(res);
}

export async function handleAdminGetVendor(request, env, id) {
  const res = await getVendor(env.DB, id);
  if (res.error) return errorResponse('NOT_FOUND', res.error, res.status);
  return successResponse(res.vendor);
}

export async function handleAdminPatchVendor(request, env, context, id) {
  const body = await request.json();
  const res = await updateVendor(env.DB, id, body, context.admin.id);
  if (res.error) return errorResponse(res.error.includes('exists') ? 'CONFLICT' : 'BAD_REQUEST', res.error, res.status);
  return successResponse(res);
}

export async function handleAdminPatchVendorStatus(request, env, context, id) {
  const body = await request.json();
  const res = await updateVendorStatus(env.DB, id, body.status, context.admin.id);
  if (res.error) return errorResponse('BAD_REQUEST', res.error, res.status);
  return successResponse(res);
}

export async function handleAdminResetVendorPassword(request, env, context, id) {
  const body = await request.json();
  const res = await resetVendorPassword(env.DB, env, id, body.password, context.admin.id);
  if (res.error) return errorResponse('SERVER_ERROR', res.error, res.status);
  return successResponse(res);
}

export async function handleAdminGetVendorStats(request, env, id) {
  const res = await getVendorStats(env.DB, id);
  if (res.error) return errorResponse('NOT_FOUND', res.error, res.status);
  return successResponse(res.stats);
}

export async function handleAdminGetVendorOrders(request, env, id) {
  const url = new URL(request.url);
  const res = await getOrders(env.DB, {
    vendor_id: id,
    status: url.searchParams.get('status') || 'all',
    search: url.searchParams.get('search') || '',
    page: parseInt(url.searchParams.get('page') || '1'), 
    limit: parseInt(url.searchParams.get('limit') || '25')
  });
  return successResponse(res);
}

export async function handleAdminGetVendorActivity(request, env, id) {
  const url = new URL(request.url);
  const res = await getAuditLogs(env.DB, {
    actor: id, // Assuming actor_id corresponds to the vendor if they performed actions, but wait, we want actions on the vendor?
    // Actually, actions where entity_id = vendorId or actor = vendorId. Let's just fetch from DB directly for simplicity.
  });
  // Since we don't have a specific getVendorActivity, we will just implement it inline here.
  const query = 'SELECT * FROM audit_logs WHERE entity_type = "vendor" AND entity_id = ? OR actor_id = ? ORDER BY created_at DESC LIMIT 25';
  const logs = await env.DB.prepare(query).bind(id, id).all();
  return successResponse({ logs: logs.results });
}

export async function handleAdminGetAuditLogs(request, env) {
  const url = new URL(request.url);
  return successResponse(await getAuditLogs(env.DB, { 
    actor: url.searchParams.get('actor'), action: url.searchParams.get('action'),
    page: parseInt(url.searchParams.get('page') || '1'), limit: parseInt(url.searchParams.get('limit') || '25')
  }));
}

export async function handleAdminGetAnalytics(request, env) {
  return successResponse(await getAnalytics(env.DB));
}

export async function handleAdminGetContent(request, env) {
  return successResponse(await getContent(env.DB));
}

// Normalize frontend flat-shape to DB schema shape
function normalizeContentBody(body) {
  // If already using DB shape, pass through
  if (body.content_type) return body;
  // Convert from frontend flat shape to DB shape
  const metadata = {};
  if (body.link_url)   metadata.url = body.link_url;
  if (body.image_url)  metadata.image_key = body.image_url;
  if (body.description) metadata.subtitle = body.description;
  if (body.cta_label)  metadata.cta = body.cta_label;
  if (body.theme) metadata.theme = body.theme;
  if (body.icon) metadata.icon = body.icon;
  return {
    content_type: body.type || 'banner',
    title: body.title,
    metadata,
    priority: body.priority ?? 0,
    status: body.is_active ? 'active' : 'inactive',
    start_time: body.start_time || null,
    end_time: body.end_time || null
  };
}

export async function handleAdminPostContent(request, env, context) {
  const body = await request.json();
  const res = await createContent(env.DB, normalizeContentBody(body), context.admin.id);
  return successResponse(res);
}

export async function handleAdminPatchContent(request, env, context, id) {
  const body = await request.json();
  const res = await updateContent(env.DB, id, normalizeContentBody(body), context.admin.id);
  return successResponse(res);
}

export async function handleAdminDeleteContent(request, env, context, id) {
  const res = await deleteContent(env.DB, id, context.admin.id);
  return successResponse(res);
}

export async function handleAdminGetExports(request, env, type) {
  const url = new URL(request.url);
  const params = {
    status: url.searchParams.get('status'),
    branch: url.searchParams.get('branch'),
    search: url.searchParams.get('search')
  };
  
  const csv = await getExports(env.DB, type, params);
  if (csv === null) return errorResponse('BAD_REQUEST', 'Invalid export type', 400);
  
  const headers = new Headers();
  headers.set('Content-Type', 'text/csv');
  headers.set('Content-Disposition', `attachment; filename="${type}_export.csv"`);
  return new Response(csv, { headers });
}

export async function handleAdminUploadContent(request, env, context) {
  const formData = await request.formData();
  const file = formData.get('file');
  if (!file) return errorResponse('BAD_REQUEST', 'No file provided', 400);
  
  const key = `media/${crypto.randomUUID()}-${file.name}`;
  await env.PUBLIC_MEDIA.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type }
  });
  
  return successResponse({ success: true, key });
}

export async function handlePublicGetStatus(request, env) {
  return successResponse(await getPublicStatus(env.DB));
}



export async function handleAdminGetOrders(request, env, context) {
  try {
    const url = new URL(request.url);
    const params = {
      status: url.searchParams.get('status') || 'all',
      search: url.searchParams.get('search') || '',
      page: parseInt(url.searchParams.get('page') || '1', 10),
      limit: Math.min(parseInt(url.searchParams.get('limit') || '25', 10), 100),
      branch: url.searchParams.get('branch') || '',
      year: url.searchParams.get('year') || '',
      semester: url.searchParams.get('semester') || '',
      manual_id: url.searchParams.get('manual_id') || '',
      payment_status: url.searchParams.get('payment_status') || '',
      min_price: url.searchParams.get('min_price') || '',
      max_price: url.searchParams.get('max_price') || '',
      sort: url.searchParams.get('sort') || 'newest',
      order_type: url.searchParams.get('order_type') || 'all'
    };

    // If the caller is a representative, enforce their academic scope server-side.
    // The scopeFilter takes precedence — frontend branch/year params are still applied 
    // as additional filters but can never expand beyond the assigned scopes.
    if (context?.admin?.role === 'representative') {
      const scopes = context.admin.scopes || [];
      if (scopes.length === 0) {
        // Representative with no assigned scopes sees nothing
        return successResponse({ orders: [], total: 0, page: 1, limit: 25, totalPages: 0 });
      }
      params.scopeFilter = scopes;
    }

    const result = await getOrders(env.DB, params);
    return successResponse(result);
  } catch (err) {
    console.error('Admin Get Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch orders', 500);
  }
}

export async function handleAdminGetOrder(request, env, context, id) {
  try {
    const details = await getOrderDetails(env.DB, id);
    if (!details) {
      return errorResponse('NOT_FOUND', 'Order not found', 404);
    }
    return successResponse(details);
  } catch (err) {
    console.error('Admin Get Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch order details', 500);
  }
}

export async function handleAdminBulkPatchOrders(request, env, context) {
  try {
    const body = await request.json();
    const { orderIds, updates } = body;
    
    if (!orderIds || !Array.isArray(orderIds) || orderIds.length === 0) {
      return errorResponse('BAD_REQUEST', 'orderIds array is required', 400);
    }

    const result = await updateAdminOrdersBulk(env.DB, orderIds, updates || {}, context.admin.id);
    
    if (result.error) {
      return errorResponse('BAD_REQUEST', result.error, result.status);
    }

    if (updates.status === 'delivered') {
      try {
        for (const orderId of orderIds) {
          const internalIdResult = await env.DB.prepare('SELECT internal_id FROM orders WHERE public_id = ?').bind(orderId).first();
          if (internalIdResult) {
            const docs = await env.DB.prepare('SELECT id, r2_object_key FROM documents WHERE order_id = ? AND deleted_at IS NULL AND document_type IN (\'custom\', \'hall_ticket\')').bind(internalIdResult.internal_id).all();
            if (docs && docs.results && docs.results.length > 0) {
              for (const doc of docs.results) {
                await env.DOCUMENTS.delete(doc.r2_object_key);
                await env.DB.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').bind(Date.now(), doc.id).run();
              }
            }
          }
        }
      } catch (cleanupErr) {
        console.error('Failed to cleanup documents on bulk delivery', cleanupErr);
      }
    }

    return successResponse(result);
  } catch (err) {
    console.error('Admin Bulk Patch Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to bulk update orders', 500);
  }
}

export async function handleAdminPatchOrderStatus(request, env, context, id) {
  try {
    const body = await request.json();
    const { status, currentStatus } = body;
    
    if (!status || !currentStatus) {
      return errorResponse('BAD_REQUEST', 'Both status and currentStatus are required', 400);
    }

    // REPRESENTATIVE SECURITY CHECKS
    if (context?.admin?.role === 'representative') {
      // 1. Check allowed status transitions for representatives
      const REPRESENTATIVE_ALLOWED_STATUSES = ['collected', 'delivered'];
      if (!REPRESENTATIVE_ALLOWED_STATUSES.includes(status)) {
        return errorResponse('FORBIDDEN', `Representatives can only set status to: ${REPRESENTATIVE_ALLOWED_STATUSES.join(', ')}`, 403);
      }

      // 2. Check the order belongs to a student within the representative's assigned scope
      const scopes = context.admin.scopes || [];
      if (scopes.length === 0) {
        return errorResponse('FORBIDDEN', 'You have no assigned academic scopes', 403);
      }

      const orderStudent = await env.DB.prepare(`
        SELECT s.study_year_id, s.branch_id, s.section
        FROM orders o
        JOIN students s ON o.student_id = s.id
        WHERE o.public_id = ?
      `).bind(id).first();

      if (!orderStudent) {
        return errorResponse('NOT_FOUND', 'Order not found', 404);
      }

      const isInScope = scopes.some(scope =>
        scope.study_year_id === orderStudent.study_year_id &&
        scope.branch_id === orderStudent.branch_id &&
        scope.section === orderStudent.section
      );

      if (!isInScope) {
        return errorResponse('FORBIDDEN', 'This order is outside your assigned academic scope', 403);
      }
    }

    const result = await updateAdminOrderStatus(env.DB, id, status, currentStatus, context.admin.id);
    
    if (result.error) {
      return errorResponse('BAD_REQUEST', result.error, result.status);
    }

    if (status === 'delivered') {
      try {
        const internalIdResult = await env.DB.prepare('SELECT internal_id FROM orders WHERE public_id = ?').bind(id).first();
        if (internalIdResult) {
          const docs = await env.DB.prepare('SELECT id, r2_object_key FROM documents WHERE order_id = ? AND deleted_at IS NULL AND document_type IN (\'custom\', \'hall_ticket\')').bind(internalIdResult.internal_id).all();
          if (docs && docs.results && docs.results.length > 0) {
            for (const doc of docs.results) {
              await env.DOCUMENTS.delete(doc.r2_object_key);
              await env.DB.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').bind(Date.now(), doc.id).run();
            }
          }
        }
      } catch (cleanupErr) {
        console.error('Failed to cleanup documents on delivery', cleanupErr);
      }
    }

    return successResponse({ success: true, newStatus: status });
  } catch (err) {
    console.error('Admin Patch Order Status Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update order status', 500);
  }
}

export async function handleAdminGetDashboard(request, env) {
  try {
    const stats = await getDashboardStats(env.DB, env);
    return successResponse(stats);
  } catch (err) {
    console.error('Admin Get Dashboard Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch dashboard stats', 500);
  }
}

export async function handleAdminGetDatabaseUsage(request, env) {
  try {
    const usage = await getDatabaseUsage(env.DB, env);
    return successResponse(usage);
  } catch (err) {
    console.error('Admin Get Database Usage Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch database usage metrics', 500);
  }
}

export async function handleAdminPatchOrderVendor(request, env, context, id) {
  try {
    const body = await request.json();
    const { vendor_id } = body;
    
    const adminId = context.admin.id;
    const result = await updateAdminOrdersBulk(env.DB, [id], { vendorId: vendor_id }, adminId);
    
    if (result.error) {
      return errorResponse('BAD_REQUEST', result.error, result.status);
    }

    return successResponse({ success: true });
  } catch (err) {
    console.error('Admin Patch Order Vendor Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update order vendor', 500);
  }
}


export async function handleAdminGetDocumentAccess(request, env, context, documentId) {
  try {
    const metadata = await getDocumentAccessMetadata(env.DB, documentId);
    if (!metadata) {
      return errorResponse('NOT_FOUND', 'Document not found or deleted', 404);
    }

    // Stream the document securely from R2
    const object = await env.DOCUMENTS.get(metadata.r2_object_key);
    if (!object) {
      return errorResponse('NOT_FOUND', 'Document content not found in storage', 404);
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('Content-Disposition', `inline; filename="${metadata.original_filename}"`);
    headers.set('Content-Type', metadata.file_type || 'application/pdf');

    return new Response(object.body, { headers });
  } catch (err) {
    console.error('Admin Get Document Access Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to securely fetch document', 500);
  }
}

import { PaymentProvider } from "../services/paymentProvider.js";

export async function handleAdminGetPaymentGatewayStatus(request, env) {
  try {
    const provider = new PaymentProvider(env);
    const status = await provider.getStatus();
    return successResponse(status);
  } catch (err) {
    return errorResponse("SERVER_ERROR", "Failed to get payment gateway status", 500);
  }
}

export async function handleAdminPatchPaymentGateway(request, env, context) {
  try {
    const body = await request.json();
    const { provider, environment, enabled } = body;
    
    // Read current
    const current = await new PaymentProvider(env).getGatewaySettings();
    
    const nextConfig = {
      provider: provider || current.provider || "razorpay",
      environment: environment || current.environment || "test",
      enabled: typeof enabled === "boolean" ? enabled : current.enabled
    };
    
    await env.DB.prepare(
      `INSERT INTO platform_settings (setting_key, setting_value, updated_by, updated_at) 
       VALUES ("payment_gateway", ?, ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET 
       setting_value = excluded.setting_value, 
       updated_by = excluded.updated_by, 
       updated_at = excluded.updated_at`
    ).bind(JSON.stringify(nextConfig), context.admin?.id || 'admin', Date.now()).run();
    
    // Log audit
    await env.DB.prepare(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, before_value, after_value, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      context.admin?.id || 'admin',
      context.user.role || "ADMIN",
      "updated",
      "payment_gateway",
      "payment_gateway",
      JSON.stringify(current),
      JSON.stringify(nextConfig),
      Date.now()
    ).run();

    return successResponse(nextConfig);
  } catch (err) {
    return errorResponse("SERVER_ERROR", "Failed to update payment gateway", 500);
  }
}

export async function handleAdminTestPaymentGateway(request, env) {
  try {
    const provider = new PaymentProvider(env);
    const result = await provider.testConnection();
    return successResponse(result);
  } catch (err) {
    return errorResponse("SERVER_ERROR", "Failed to test connection", 500);
  }
}


export async function handleAdminGetCommonManualBatches(request, env) {
  try {
    const url = new URL(request.url);
    const params = {
      status: url.searchParams.get('status') || 'all'
    };
    const result = await getCommonManualBatches(env.DB, params);
    return successResponse(result);
  } catch (err) {
    console.error('Admin Get Batches Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch common manual batches', 500);
  }
}

export async function handleAdminOrdersExport(request, env) {
  try {
    const url = new URL(request.url);
    const params = {
      status: url.searchParams.get('status') || 'all',
      search: url.searchParams.get('search') || '',
      limit: 'all', // Get all for export
      branch: url.searchParams.get('branch') || '',
      year: url.searchParams.get('year') || '',
      semester: url.searchParams.get('semester') || '',
      manual_id: url.searchParams.get('manual_id') || '',
      payment_status: url.searchParams.get('payment_status') || '',
      min_price: url.searchParams.get('min_price') || '',
      max_price: url.searchParams.get('max_price') || '',
      sort: url.searchParams.get('sort') || 'newest'
    };
    const result = await getOrders(env.DB, params);
    return successResponse(result);
  } catch (err) {
    console.error('Admin Export Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to export orders', 500);
  }
}

export async function handleAdminOrdersImportValidate(request, env, context) {
  try {
    const body = await request.json();
    if (!body.rows || !Array.isArray(body.rows)) {
      return errorResponse('BAD_REQUEST', 'Missing rows array', 400);
    }
    const result = await validateImportOrders(env.DB, body.rows);
    return successResponse(result);
  } catch (err) {
    console.error('Admin Import Validate Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to validate import', 500);
  }
}

export async function handleAdminOrdersImportCommit(request, env, context) {
  try {
    const body = await request.json();
    if (!body.updates || !Array.isArray(body.updates)) {
      return errorResponse('BAD_REQUEST', 'Missing updates array', 400);
    }
    
    // updates is expected to be array of: { orderId: "BLZ-..", status: "...", estimatedDelivery: 1234, ... }
    // We execute them one by one or grouped. We'll reuse updateAdminOrdersBulk for each row essentially.
    
    let totalUpdated = 0;
    let totalSkipped = 0;
    let totalFailures = [];
    
    for (const update of body.updates) {
       const res = await updateAdminOrdersBulk(env.DB, [update.orderId], update, context.admin.id);
       if (res.error) {
         totalSkipped++;
         totalFailures.push({ orderId: update.orderId, reason: res.error });
       } else if (res.results) {
         totalUpdated += res.results.updated;
         totalSkipped += res.results.skipped;
         totalFailures = totalFailures.concat(res.results.failures);
       }
    }
    
    return successResponse({
      success: true,
      results: { updated: totalUpdated, skipped: totalSkipped, failures: totalFailures }
    });
  } catch (err) {
    console.error('Admin Import Commit Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to commit import', 500);
  }
}

export async function handleAdminGetRefunds(request, env) {
  try {
    const url = new URL(request.url);
    const limit = parseInt(url.searchParams.get('limit') || '25', 10);
    const offset = (parseInt(url.searchParams.get('page') || '1', 10) - 1) * limit;

    const query = `
      SELECT r.*, o.public_id as order_public_id, s.name as student_name, s.email as student_email
      FROM refunds r
      JOIN orders o ON r.order_id = o.internal_id
      JOIN students s ON r.student_id = s.id
      ORDER BY r.created_at DESC LIMIT ? OFFSET ?
    `;
    
    const countQuery = `SELECT COUNT(*) as total FROM refunds`;
    
    const [results, totalRes] = await env.DB.batch([
      env.DB.prepare(query).bind(limit, offset),
      env.DB.prepare(countQuery)
    ]);
    
    return successResponse({
      refunds: results.results,
      pagination: {
        total: totalRes.results[0].total,
        page: Math.floor(offset / limit) + 1,
        limit
      }
    });
  } catch (err) {
    console.error('Admin Get Refunds Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch refunds', 500);
  }
}

export async function handleAdminGetStudentRefunds(request, env, context, studentId) {
  try {
    const query = `
      SELECT r.*, o.public_id as order_public_id
      FROM refunds r
      JOIN orders o ON r.order_id = o.internal_id
      WHERE r.student_id = ?
      ORDER BY r.created_at DESC
    `;
    const results = await env.DB.prepare(query).bind(studentId).all();
    return successResponse(results.results);
  } catch (err) {
    console.error('Admin Get Student Refunds Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch student refunds', 500);
  }
}

export async function handleAdminPostRefund(request, env, context) {
  try {
    const body = await request.json();
    const { orderId, amount, reason, adminNote } = body;
    
    if (!orderId || !amount || amount <= 0 || !reason) {
      return errorResponse('BAD_REQUEST', 'Missing or invalid refund parameters', 400);
    }
    
    const order = await env.DB.prepare(`SELECT * FROM orders WHERE public_id = ?`).bind(orderId).first();
    if (!order) return errorResponse('NOT_FOUND', 'Order not found', 404);
    
    const payment = await env.DB.prepare(`SELECT * FROM payments WHERE order_id = ? AND status = 'paid'`).bind(order.internal_id).first();
    if (!payment) return errorResponse('BAD_REQUEST', 'No captured payment found for order', 400);
    
    const existingRefunds = await env.DB.prepare(`SELECT SUM(amount) as total_refunded FROM refunds WHERE payment_id = ? AND status != 'failed' AND status != 'cancelled'`).bind(payment.id).first();
    const totalRefunded = existingRefunds ? (existingRefunds.total_refunded || 0) : 0;
    
    if (amount > (payment.amount - totalRefunded)) {
      return errorResponse('BAD_REQUEST', 'Refund amount exceeds remaining refundable balance', 400);
    }
    
    const internalRefundId = crypto.randomUUID();
    const publicRefundId = `ref_${Date.now()}`;
    
    // Process manual refund directly
    await env.DB.prepare(`
      INSERT INTO refunds (
        id, public_refund_id, order_id, payment_id, student_id, provider, provider_payment_id,
        amount, currency, status, reason, admin_id, admin_note, initiated_at, processed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'processed', ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      internalRefundId, publicRefundId, order.internal_id, payment.id, order.student_id, payment.provider, payment.provider_payment_id,
      amount, payment.currency, reason, context.admin.id, adminNote || null, Date.now(), Date.now(), Date.now(), Date.now()
    ).run();

    // Audit log
    await env.DB.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, after_value, created_at)
      VALUES (?, ?, ?, 'refund.created_manual', 'refund', ?, ?, ?)
    `).bind(crypto.randomUUID(), context.admin.id, context.role || 'ADMIN', internalRefundId, JSON.stringify({ amount, status: 'processed', type: 'manual' }), Date.now()).run();

    // Notification for student
    sendUnifiedNotification(env, {
      studentId: order.student_id,
      title: 'Refund Processed 💳',
      body: `₹${amount} has been refunded for order #${order.public_id}. Reason: ${reason}`,
      category: 'order_updates',
      icon: 'CreditCard',
      actionLabel: 'View Order',
      actionUrl: `/app/orders/${order.public_id}`,
      dedupeKey: `refund_processed_${internalRefundId}`,
      relatedOrderId: order.public_id,
      relatedRefundId: internalRefundId,
      data: { orderId: order.public_id, refundId: internalRefundId, amount }
    }).catch((e) => console.warn('[Refund Notif Error]:', e.message));
    
    // Revert referral qualification if this order was the qualifying order
    try {
      const { revertOrderReferralQualification } = await import('../services/referralService.js');
      await revertOrderReferralQualification(env.DB, order.internal_id);
    } catch (refRevErr) {
      console.warn('Referral reversal on refund non-fatal error:', refRevErr);
    }

    return successResponse({ success: true, refundId: publicRefundId, status: 'processed' });
  } catch (err) {
    console.error('Admin Post Refund Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to process refund', 500);
  }
}

export async function handleAdminGetOversizedRequests(request, env) {
  try {
    const { results } = await env.DB.prepare(`
      SELECT 
        o.*,
        s.name as student_name,
        s.email as student_email,
        s.phone as student_phone
      FROM oversized_file_requests o
      LEFT JOIN students s ON o.student_id = s.id
      ORDER BY o.created_at DESC
    `).all();
    
    return successResponse(results);
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message, 500);
  }
}

export async function handleAdminPatchOversizedRequestStatus(request, env, context, id) {
  try {
    const body = await request.json();
    const { status } = body;
    
    if (!['PENDING_REVIEW', 'CONTACTED', 'WAITING_FOR_STUDENT', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED'].includes(status)) {
      return errorResponse('BAD_REQUEST', 'Invalid status', 400);
    }
    
    const nowMs = Date.now();
    await env.DB.prepare(`
      UPDATE oversized_file_requests 
      SET status = ?, updated_at = ?
      WHERE id = ?
    `).bind(status, nowMs, id).run();
    
    return successResponse({ success: true });
  } catch (err) {
    return errorResponse('SERVER_ERROR', err.message, 500);
  }
}

export async function handleAdminGetCollections(request, env) {
  try {
    const url = new URL(request.url);
    const search = (url.searchParams.get('search') || '').trim();
    const businessType = (url.searchParams.get('business_type') || '').trim();
    const status = (url.searchParams.get('status') || '').trim();

    let ticketWhere = '1=1';
    const ticketParams = [];
    if (businessType) {
      ticketWhere += ' AND business_type = ?';
      ticketParams.push(businessType);
    }
    if (status) {
      ticketWhere += ' AND status = ?';
      ticketParams.push(status);
    }
    if (search) {
      ticketWhere += ' AND (order_public_id LIKE ? OR manual_code LIKE ? OR vendor_id LIKE ?)';
      ticketParams.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const tickets = await env.DB.prepare(`
      SELECT id, order_id, order_public_id, business_type, vendor_id, student_id,
             manual_code, status, redeemed_at, redeemed_by_vendor_id, redeemed_by_staff_id,
             verification_method, created_at
      FROM collection_tickets
      WHERE ${ticketWhere}
      ORDER BY created_at DESC
      LIMIT 100
    `).bind(...ticketParams).all().catch(() => ({ results: [] }));

    const auditLogs = await env.DB.prepare(`
      SELECT id, ticket_id, order_id, business_type, vendor_id, staff_id,
             result, reason, verification_method, created_at
      FROM collection_audit_logs
      ORDER BY created_at DESC
      LIMIT 100
    `).all().catch(() => ({ results: [] }));

    return successResponse({
      tickets: tickets.results || [],
      auditLogs: auditLogs.results || []
    });
  } catch (err) {
    console.error('Admin Get Collections Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch collection records', 500);
  }
}

