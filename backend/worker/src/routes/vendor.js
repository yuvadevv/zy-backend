import { errorResponse, successResponse } from '../utils/response.js';
import { verifyAndRedeemTicket } from '../services/ticketService.js';
import { getOrders, getOrderDetails, updateAdminOrdersBulk, updateAdminOrderStatus, getCommonManualBatches, validateImportOrders } from '../services/adminService.js';
import { getVendorDashboardStats, getVendorDocumentAccess, getVendorDocuments, getVendorActivity, getVendorProfile, updateVendorProfile, updateVendorOrderStatus, getVendorOrders, getVendorOrderDetails } from '../services/vendorService.js';

export async function handleVendorGetOrders(request, env, context) {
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
      order_type: url.searchParams.get('order_type') || 'all',
      payment_status: url.searchParams.get('payment_status') || '',
      min_price: url.searchParams.get('min_price') || '',
      max_price: url.searchParams.get('max_price') || '',
      sort: url.searchParams.get('sort') || 'newest'
      // Enforce vendor_id filter to isolate order access
    };

    const result = await getVendorOrders(env.DB, context.vendor.id, params);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Get Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor orders', 500);
  }
}

export async function handleVendorGetOrder(request, env, context, id) {
  try {
    // Enforce vendorId filter
    const details = await getVendorOrderDetails(env.DB, context.vendor.id, id);
    if (!details) {
      return errorResponse('NOT_FOUND', 'Order not found', 404);
    }
    return successResponse(details);
  } catch (err) {
    console.error('Vendor Get Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor order details', 500);
  }
}

export async function handleVendorBulkPatchOrders(request, env, context) {
  try {
    const body = await request.json();
    const { orderIds, updates } = body;
    
    if (!orderIds || !Array.isArray(orderIds) || orderIds.length === 0) {
      return errorResponse('BAD_REQUEST', 'orderIds array is required', 400);
    }

    // Bulk status updates are restricted to orders owned by this vendor
    const result = await updateAdminOrdersBulk(env.DB, orderIds, updates || {}, context.vendor.id, context.vendor.id);
    
    if (result.error) {
      return errorResponse('BAD_REQUEST', result.error, result.status);
    }

    if (updates.status === 'delivered') {
      try {
        const successfulOrderIds = result.updatedOrders || orderIds; // Depending on how adminService returns updated orders
        for (const orderId of orderIds) {
          // Double check vendor ownership before deleting documents!
          const internalIdResult = await env.DB.prepare('SELECT internal_id FROM orders WHERE public_id = ? AND vendor_id = ?').bind(orderId, context.vendor.id).first();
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
    console.error('Vendor Bulk Patch Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to bulk update orders', 500);
  }
}

export async function handleVendorPatchOrderStatus(request, env, context, id) {
  try {
    const body = await request.json();
    const { status, currentStatus } = body;
    
    if (!status || !currentStatus) {
      return errorResponse('BAD_REQUEST', 'Both status and currentStatus are required', 400);
    }

    // Use vendor-specific update which handles:
    // 1. Atomic claiming (received -> accepted with vendor_id IS NULL atomic check)
    // 2. Ownership verification for subsequent transitions  
    // 3. Proper 409 conflict error for concurrent claims
    // 4. 403 if vendor B tries to mutate vendor A's order
    const result = await updateVendorOrderStatus(env.DB, context.vendor.id, id, status, currentStatus);
    
    if (result.error) {
      const httpStatus = result.status || 400;
      const code = httpStatus === 403 ? 'FORBIDDEN' : httpStatus === 409 ? 'CONFLICT' : 'BAD_REQUEST';
      return errorResponse(code, result.error, httpStatus);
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
    console.error('Vendor Patch Order Status Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update order status', 500);
  }
}

export async function handleVendorGetCommonManualBatches(request, env, context) {
  try {
    const url = new URL(request.url);
    const params = {
      status: url.searchParams.get('status') || 'all',
      vendor_id: context.vendor.id
    };
    const result = await getCommonManualBatches(env.DB, params);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Get Batches Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch common manual batches', 500);
  }
}

export async function handleVendorOrdersExport(request, env, context) {
  try {
    const url = new URL(request.url);
    const params = {
      status: url.searchParams.get('status') || 'all',
      search: url.searchParams.get('search') || '',
      limit: 'all',
      branch: url.searchParams.get('branch') || '',
      year: url.searchParams.get('year') || '',
      semester: url.searchParams.get('semester') || '',
      manual_id: url.searchParams.get('manual_id') || '',
      order_type: url.searchParams.get('order_type') || 'all',
      sort: url.searchParams.get('sort') || 'newest'
      // Enforce vendor isolation
    };
    const result = await getVendorOrders(env.DB, context.vendor.id, params);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Export Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to export orders', 500);
  }
}

export async function handleVendorOrdersImportValidate(request, env, context) {
  try {
    const body = await request.json();
    if (!body.rows || !Array.isArray(body.rows)) {
      return errorResponse('BAD_REQUEST', 'Missing rows array', 400);
    }
    const result = await validateImportOrders(env.DB, body.rows, context.vendor.id);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Import Validate Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to validate import', 500);
  }
}

export async function handleVendorOrdersImportCommit(request, env, context) {
  try {
    const body = await request.json();
    if (!body.updates || !Array.isArray(body.updates)) {
      return errorResponse('BAD_REQUEST', 'Missing updates array', 400);
    }
    
    let totalUpdated = 0;
    let totalSkipped = 0;
    let totalFailures = [];
    
    for (const update of body.updates) {
       const res = await updateAdminOrdersBulk(env.DB, [update.orderId], update, context.vendor.id, context.vendor.id);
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
    console.error('Vendor Import Commit Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to commit import', 500);
  }
}

export async function handleVendorGetDashboard(request, env, context) {
  try {
    const vendorId = context.vendor.id;
    const stats = await getVendorDashboardStats(env.DB, vendorId);
    return successResponse(stats);
  } catch (err) {
    console.error('Vendor Get Dashboard Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor dashboard stats', 500);
  }
}

export async function handleVendorGetDocumentAccess(request, env, context, documentId) {
  try {
    const vendorId = context.vendor.id;
    const metadata = await getVendorDocumentAccess(env.DB, vendorId, documentId);
    if (!metadata) {
      return errorResponse('NOT_FOUND', 'Document not found, deleted, or not associated with any operational order', 404);
    }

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
    console.error('Vendor Get Document Access Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to securely fetch document', 500);
  }
}

export async function handleVendorPasswordChanged(request, env, context) {
  try {
    const vendorId = context.vendor.id;
    const supabaseUserId = context.vendor.supabase_user_id;
    const body = await request.json().catch(() => ({}));
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (newPassword) {
      if (newPassword.length < 8) {
        return errorResponse('BAD_REQUEST', 'Password must be at least 8 characters long.', 400);
      }
      if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !supabaseUserId) {
        return errorResponse('SERVER_ERROR', 'Authentication provider not configured for password update.', 500);
      }
      const sbRes = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${supabaseUserId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
          'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
        },
        body: JSON.stringify({ password: newPassword })
      });
      if (!sbRes.ok) {
        return errorResponse('BAD_REQUEST', 'Failed to update password with authentication provider.', 400);
      }
    }

    await env.DB.prepare(`UPDATE vendors SET password_change_required = 0 WHERE id = ?`).bind(vendorId).run();
    return successResponse({ success: true });
  } catch (err) {
    console.error('Vendor Password Changed Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update password change status', 500);
  }
}

export async function handleVendorGetDocuments(request, env, context) {
  try {
    const url = new URL(request.url);
    const params = {
      search: url.searchParams.get('search') || '',
      page: parseInt(url.searchParams.get('page') || '1', 10),
      limit: Math.min(parseInt(url.searchParams.get('limit') || '25', 10), 100)
    };
    const result = await getVendorDocuments(env.DB, context.vendor.id, params);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Get Documents Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor documents', 500);
  }
}

export async function handleVendorGetActivity(request, env, context) {
  try {
    const url = new URL(request.url);
    const params = {
      page: parseInt(url.searchParams.get('page') || '1', 10),
      limit: Math.min(parseInt(url.searchParams.get('limit') || '25', 10), 100)
    };
    const result = await getVendorActivity(env.DB, context.vendor.id, params);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Get Activity Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor activity', 500);
  }
}

export async function handleVendorGetProfile(request, env, context) {
  try {
    const profile = await getVendorProfile(env.DB, context.vendor.id);
    if (!profile) return errorResponse('NOT_FOUND', 'Vendor profile not found', 404);
    return successResponse(profile);
  } catch (err) {
    console.error('Vendor Get Profile Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor profile', 500);
  }
}

export async function handleVendorPatchProfile(request, env, context) {
  try {
    const body = await request.json();
    const result = await updateVendorProfile(env.DB, context.vendor.id, body);
    return successResponse(result);
  } catch (err) {
    console.error('Vendor Patch Profile Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update vendor profile', 500);
  }
}


export async function handleGetVendorPricing(request, env, context) {
  try {
    const { resolveFulfilmentPricing } = await import('../services/pricingService.js');
    const vendorRow = await env.DB.prepare(
      `SELECT id, name, fulfilment_mode, status FROM vendors WHERE id = ?`
    ).bind(context.vendor.id).first();

    const baseRes = await env.DB.prepare(
      `SELECT setting_value FROM platform_settings WHERE setting_key = 'pricing_settings'`
    ).first().catch(() => null);
    const modesRes = await env.DB.prepare(
      `SELECT setting_value FROM platform_settings WHERE setting_key = 'printing_pricing_modes'`
    ).first().catch(() => null);

    let basePricing = null;
    let modesPricing = null;
    try { if (baseRes?.setting_value) basePricing = JSON.parse(baseRes.setting_value); } catch {}
    try { if (modesRes?.setting_value) modesPricing = JSON.parse(modesRes.setting_value); } catch {}

    const pricing = resolveFulfilmentPricing(vendorRow?.fulfilment_mode || null, basePricing, modesPricing);

    return successResponse({
      vendor: vendorRow || context.vendor,
      fulfilmentMode: vendorRow?.fulfilment_mode || null,
      pricing,
      readOnly: true
    });
  } catch (err) {
    console.error('Vendor Pricing Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to load vendor pricing', 500);
  }
}

export async function handleVendorVerifyCollection(request, env, context) {
  try {
    const body = await request.json().catch(() => ({}));
    const credential = body.credential || body.token || body.code || '';
    const vendorId = context.vendor.id;
    const vendorType = context.vendor.vendor_type || 'printing';
    const businessType = vendorType === 'canteen' ? 'food' : vendorType === 'mess' ? 'mess' : 'printing';

    const result = await verifyAndRedeemTicket(env.DB, {
      credential,
      vendorId,
      businessType,
      isOrderPaidFn: async (orderId) => {
        if (businessType === 'food') {
          const ford = await env.DB.prepare(
            `SELECT payment_status, order_status FROM food_orders WHERE id = ? OR order_number = ? LIMIT 1`
          ).bind(orderId, orderId).first().catch(() => null);
          return ford?.payment_status === 'paid' && !['cancelled', 'refunded'].includes(ford?.order_status);
        }
        const ord = await env.DB.prepare(
          `SELECT payment_status, status FROM orders WHERE internal_id = ? OR public_id = ? LIMIT 1`
        ).bind(orderId, orderId).first().catch(() => null);
        return ord?.payment_status === 'paid' && !['cancelled', 'refunded'].includes(ord?.status);
      }
    });

    if (!result.ok) {
      return errorResponse(result.code, result.message, result.status || 400);
    }

    // Mark the order as collected/delivered; if order update fails, roll back ticket to 'active'
    const now = Date.now();
    try {
      let orderUpdateRes;
      if (businessType === 'food') {
        orderUpdateRes = await env.DB.prepare(`
          UPDATE food_orders SET order_status = 'collected', updated_at = ?
          WHERE (id = ? OR order_number = ?) AND vendor_id = ?
        `).bind(now, result.ticket.order_id, result.ticket.order_id, vendorId).run();
      } else {
        orderUpdateRes = await env.DB.prepare(`
          UPDATE orders SET status = 'delivered', updated_at = ?
          WHERE (internal_id = ? OR public_id = ?) AND vendor_id = ?
        `).bind(now, result.ticket.order_id, result.ticket.order_id, vendorId).run();
      }
      if (!orderUpdateRes?.meta?.changes) {
        throw new Error('Order row not updated');
      }
    } catch (orderErr) {
      const rbRes = await env.DB.prepare(`
        UPDATE collection_tickets
        SET status = 'active', redeemed_at = NULL, redeemed_by_vendor_id = NULL,
            redeemed_by_staff_id = NULL, verification_method = NULL, updated_at = ?
        WHERE id = ? AND status = 'redeemed' AND redeemed_at = ? AND redeemed_by_vendor_id = ?
      `).bind(Date.now(), result.ticket.id, result.ticket.redeemed_at, vendorId).run().catch((rbErr) => {
        console.error('CRITICAL_ROLLBACK_FAILED', { ticketId: result.ticket.id, orderId: result.ticket.order_id, vendorId, error: rbErr?.message });
        return null;
      });
      if (!rbRes?.meta?.changes) {
        await env.DB.prepare(`
          INSERT INTO collection_audit_logs (
            id, ticket_id, order_id, business_type, vendor_id, result, reason, created_at
          ) VALUES (?, ?, ?, ?, ?, 'ROLLBACK_FAILED', ?, ?)
        `).bind(
          `cal_${crypto.randomUUID().replace(/-/g, '')}`,
          result.ticket.id,
          result.ticket.order_id,
          businessType,
          vendorId,
          orderErr?.message || 'Order update failed and rollback did not revert ticket',
          Date.now()
        ).run().catch(() => {});
      }
      return errorResponse('SERVER_ERROR', 'Failed to update order status; collection rolled back', 500);
    }

    return successResponse({
      code: result.code,
      message: result.message,
      ticket: result.ticket
    });
  } catch (err) {
    console.error('Vendor Verify Collection Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify collection ticket', 500);
  }
}

export async function handleVendorGetReports(request, env, context) {
  try {
    const vendorId = context.vendor.id;
    const url = new URL(request.url);
    const startMs = parseInt(url.searchParams.get('startMs') || '0', 10);
    const endMs = parseInt(url.searchParams.get('endMs') || '0', 10);

    let dateClause = '';
    const params = [vendorId];
    if (startMs > 0) {
      dateClause += ' AND created_at >= ?';
      params.push(startMs);
    }
    if (endMs > 0) {
      dateClause += ' AND created_at <= ?';
      params.push(endMs);
    }

    const summary = await env.DB.prepare(`
      SELECT
        COUNT(*) as totalOrders,
        SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) as paidOrders,
        SUM(CASE WHEN payment_status != 'paid' AND status NOT IN ('cancelled', 'refunded') THEN 1 ELSE 0 END) as pendingOrders,
        SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelledOrders,
        SUM(CASE WHEN status = 'refunded' THEN 1 ELSE 0 END) as refundedOrders,
        SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) as collectedOrders,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' AND status NOT IN ('cancelled', 'refunded') THEN grand_total ELSE 0 END), 0) as grossPaidRevenue
      FROM orders
      WHERE vendor_id = ? AND status != 'draft'${dateClause}
    `).bind(...params).first().catch(() => null);

    const statusRows = await env.DB.prepare(`
      SELECT status, COUNT(*) as count
      FROM orders
      WHERE vendor_id = ? AND status != 'draft'${dateClause}
      GROUP BY status
    `).bind(...params).all().catch(() => ({ results: [] }));

    return successResponse({
      summary: summary || {
        totalOrders: 0,
        paidOrders: 0,
        pendingOrders: 0,
        cancelledOrders: 0,
        refundedOrders: 0,
        collectedOrders: 0,
        grossPaidRevenue: 0
      },
      statusBreakdown: statusRows.results || []
    });
  } catch (err) {
    console.error('Vendor Get Reports Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor reports', 500);
  }
}
