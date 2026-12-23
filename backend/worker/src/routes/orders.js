import { errorResponse, successResponse } from '../utils/response.js';
import { calculateManualPrice, calculateOrderTotal, calculateOfferDiscount, resolveFulfilmentPricing, VALID_FULFILMENT_MODES } from '../services/pricingService.js';
import { calculateEstimatedDelivery } from '../services/deliveryService.js';
import { verifyStudentAcademicProfile } from '../services/studentService.js';

// Generate BLZ-[YEAR]-[BRANCH_CODE]-[SEQ]
export async function generateOrderId(db, branchCode) {
  const yearStr = new Date().getFullYear().toString().slice(-2);
  const prefix = `BLZ-${yearStr}-${branchCode}`;
  
  // Update sequence safely using RETURNING
  const seqResult = await db.prepare(`
    INSERT INTO sequences (prefix_key, last_sequence)
    VALUES (?, 1)
    ON CONFLICT(prefix_key) DO UPDATE SET last_sequence = last_sequence + 1
    RETURNING last_sequence
  `).bind(prefix).first();
  
  const seqNum = seqResult.last_sequence;
  const paddedSeq = seqNum.toString().padStart(3, '0');
  
  return `${prefix}-${paddedSeq}`;
}

export async function handlePostOrder(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    // 0. Strict Server-side Academic Profile Verification
    const academicVerification = await verifyStudentAcademicProfile(env.DB, studentId);
    if (!academicVerification.valid) {
      return errorResponse('PROFILE_COMPLETION_REQUIRED', academicVerification.message, 403);
    }

    const body = await request.json();
    const { items, deliveryDetails, couponCode, fulfilmentMode, deliveryBlock } = body;

    if (fulfilmentMode && !VALID_FULFILMENT_MODES.includes(fulfilmentMode)) {
      return errorResponse('BAD_REQUEST', 'Invalid fulfilment mode selected', 400);
    }

    const normalizedBlock = deliveryBlock ? String(deliveryBlock).trim().toUpperCase() : null;
    if (fulfilmentMode === 'next_day_block' && !['A', 'B', 'C'].includes(normalizedBlock || '')) {
      return errorResponse('BAD_REQUEST', 'Please select Block A, B, or C for Next-Day Block Delivery', 400);
    }

    // Server-side vendor routing for 3-mode printing
    let routedVendorId = null;
    let pickupLocation = null;
    if (fulfilmentMode) {
      const assignedVendor = await env.DB.prepare(
        `SELECT id, name, status FROM vendors WHERE fulfilment_mode = ? AND status = 'active' LIMIT 1`
      ).bind(fulfilmentMode).first();
      if (!assignedVendor) {
        return errorResponse('VENDOR_UNAVAILABLE', `The selected printing service (${fulfilmentMode}) is currently unavailable.`, 503);
      }
      routedVendorId = assignedVendor.id;
      if (fulfilmentMode === 'quick_print') {
        pickupLocation = 'Campus Quick Print — Campus Xerox Shop';
      } else if (fulfilmentMode === 'ravi_xerox') {
        pickupLocation = 'Ravi Xerox — Beside Campus Vehicle Parking';
      } else if (fulfilmentMode === 'next_day_block') {
        pickupLocation = `Block ${normalizedBlock} Collection Point`;
      }
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return errorResponse('BAD_REQUEST', 'Order must contain at least one item', 400);
    }

    // 1. Fetch student's branch code & academic info
    const studentData = await env.DB.prepare(`
      SELECT s.branch_id, s.study_year_id as academic_year_id, b.code as branch_code 
      FROM students s
      LEFT JOIN branches b ON s.branch_id = b.id
      WHERE s.id = ?
    `).bind(studentId).first();

    if (!studentData) {
      return errorResponse('NOT_FOUND', 'Student profile not found. Please complete onboarding.', 404);
    }

    const branchCode = studentData.branch_code || '00';

    // 2. Fetch pricing, launch pricing, delivery settings, and order acceptance status
    const settingsResult = await env.DB.prepare(`SELECT setting_key, setting_value FROM platform_settings WHERE setting_key IN ('pricing_settings', 'launch_pricing_settings', 'delivery_settings', 'delivery_calendar', 'orders_enabled', 'printing_orders_enabled', 'orders_paused_message')`).all();
    
    let pricingSettings = null;
    let launchPricing = null;
    let deliverySettings = null;
    let deliveryCalendar = [];
    let ordersEnabled = true;
    let printingOrdersEnabled = true;
    let ordersPausedMessage = 'We are temporarily not accepting new orders right now. Please check back soon!';

    for (const row of settingsResult.results) {
        try {
            if (row.setting_key === 'pricing_settings') pricingSettings = JSON.parse(row.setting_value);
            if (row.setting_key === 'launch_pricing_settings') launchPricing = JSON.parse(row.setting_value);
            if (row.setting_key === 'delivery_settings') deliverySettings = JSON.parse(row.setting_value);
            if (row.setting_key === 'delivery_calendar') deliveryCalendar = JSON.parse(row.setting_value);
            if (row.setting_key === 'orders_enabled') {
              ordersEnabled = row.setting_value === true || row.setting_value === 'true' || JSON.parse(row.setting_value) === true;
            }
            if (row.setting_key === 'printing_orders_enabled') {
              printingOrdersEnabled = row.setting_value === true || row.setting_value === 'true' || JSON.parse(row.setting_value) === true;
            }
            if (row.setting_key === 'orders_paused_message') {
              ordersPausedMessage = row.setting_value;
            }
        } catch(e) {
            if (row.setting_key === 'orders_paused_message') ordersPausedMessage = row.setting_value;
        }
    }

    // Stop Orders Check: reject if orders are turned off in settings
    if (!ordersEnabled || !printingOrdersEnabled) {
      return errorResponse('ORDERS_STOPPED', ordersPausedMessage, 403);
    }

    const validatedItems = [];
    const itemSubtotals = [];

    // Fetch binding pricing rules
    const rulesResult = await env.DB.prepare(`SELECT id, min_pages, max_pages, price, is_active FROM binding_pricing_rules`).all();
    const bindingRules = rulesResult.results || [];

    // 3. Validate all items and calculate individual prices
    for (const item of items) {
      if (item.printOptions.copies < 1) {
        return errorResponse('BAD_REQUEST', 'Copies must be at least 1', 400);
      }
      if (item.printOptions.bindingType && !['spiral', 'none', 'softbound', 'hardbound'].includes(item.printOptions.bindingType)) {
        return errorResponse('BAD_REQUEST', 'Unsupported binding type', 400);
      }

      let pages = 0;
      let manualId = null;
      let documentId = null;
      let priceOverride = null;
      let pricingMode = 'settings';

      let requiresPageVerification = false;

      if (item.serviceType === 'manual') {
        manualId = item.manualId || item.referenceId;
        const manual = await env.DB.prepare(`SELECT * FROM manuals WHERE id = ?`).bind(manualId).first();
        if (!manual) return errorResponse('NOT_FOUND', `Manual ${manualId} not found`, 404);
        if (manual.stock < item.printOptions.copies) {
          return errorResponse('BAD_REQUEST', `Only ${manual.stock} copies of Manual ${manualId} are currently available.`, 400);
        }
        
        pages = manual.pages;
        pricingMode = manual.pricing_mode;
        priceOverride = manual.price_override;
      } else if (item.serviceType === 'hall_ticket' || item.serviceType === 'custom') {
        documentId = item.documentId || item.referenceId;
        let doc = await env.DB.prepare(`SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL`).bind(documentId).first();
        if (!doc) {
          // Create a pending document stub so checkout can proceed seamlessly
          await env.DB.prepare(`
            INSERT INTO documents (
              id, student_id, document_type, original_filename, file_type,
              file_size, page_count, r2_object_key, scan_status, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).bind(
            documentId, studentId, item.serviceType, item.fileName || 'awaiting_whatsapp', 'application/pdf',
            0, item.pages || 0, `pending_${documentId}`, 'awaiting_whatsapp', Date.now(), Date.now() + (3 * 24 * 60 * 60 * 1000)
          ).run();
          
          pages = item.pages || 0;
        } else {
          if (doc.student_id !== studentId) return errorResponse('FORBIDDEN', `Document ${documentId} does not belong to you`, 403);
          pages = doc.page_count;
        }
      } else if (item.serviceType === 'code_tantra_files') {
        documentId = item.documentId || item.referenceId;
        const cf = await env.DB.prepare(`SELECT * FROM custom_files WHERE id = ? AND is_deleted = 0`).bind(documentId).first();
        if (!cf) return errorResponse('NOT_FOUND', `Custom file ${documentId} not found`, 404);
        
        pages = cf.page_count; // Enforce DB value, don't trust frontend payload
        pricingMode = 'settings';
        requiresPageVerification = true;
      } else {
        return errorResponse('BAD_REQUEST', `Invalid serviceType ${item.serviceType}`, 400);
      }

      const pricing = calculateManualPrice(pages, item.printOptions, pricingSettings, priceOverride, bindingRules, launchPricing);
      
      if (pricing.bindingError) {
        return errorResponse('BAD_REQUEST', pricing.bindingError, 400);
      }

      itemSubtotals.push(pricing.subtotal);

      validatedItems.push({
        item_type: item.serviceType,
        manual_id: manualId,
        document_id: item.serviceType === 'code_tantra_files' ? null : documentId,
        custom_file_id: item.serviceType === 'code_tantra_files' ? documentId : null,
        copies: item.printOptions.copies,
        page_count: pages,
        requires_page_verification: requiresPageVerification,
        paper_size: item.printOptions.paperSize || 'A4',
        print_type: item.printOptions.singleSided ? 'single' : 'double',
        print_side: item.printOptions.singleSided ? 'single' : 'double',
        color_mode: item.printOptions.color ? 1 : 0,
        binding_type: item.printOptions.bindingType || 'none',
        pricing_mode: pricingMode,
        printing_rate: pricing.printingRate,
        original_printing_rate: pricing.originalPrintingRate,
        binding_rate: pricing.bindingRate,
        original_binding_rate: pricing.originalBindingRate,
        binding_rule_id: pricing.bindingRuleId,
        base_price: pricing.unitPrice,
        original_unit_price: pricing.originalUnitPrice,
        printing_cost: pricing.printingCost,
        original_printing_cost: pricing.originalPrintingCost,
        binding_cost: pricing.bindingCost,
        original_binding_cost: pricing.originalBindingCost,
        item_total: pricing.subtotal,
        original_subtotal: pricing.originalSubtotal,
        is_launch_active: pricing.isLaunchActive || false,
        launch_savings: pricing.launchSavings || 0
      });
    }

    let couponDiscount = 0;
    let appliedCoupon = null;
    let offerDiscount = 0;
    let appliedOffer = null;
    let appliedOfferId = null;

    const { offerCode } = body;
    const nowTime = Date.now();

    // Mutual exclusivity check: coupon and offer cannot be combined
    if (couponCode && typeof couponCode === 'string' && couponCode.trim().length > 0) {
      const normalizedCode = couponCode.trim().toUpperCase();
      const coupon = await env.DB.prepare(`SELECT * FROM coupons WHERE code = ?`).bind(normalizedCode).first();

      if (!coupon || coupon.is_active !== 1) {
        return errorResponse('BAD_REQUEST', 'Invalid or inactive coupon code', 400);
      } else if (coupon.valid_until && coupon.valid_until < nowTime) {
        return errorResponse('BAD_REQUEST', 'Coupon has expired', 400);
      } else if (coupon.usage_limit && coupon.current_usage >= coupon.usage_limit) {
        return errorResponse('BAD_REQUEST', 'Coupon usage limit reached', 400);
      } else {
        couponDiscount = coupon.discount_amount;
        appliedCoupon = normalizedCode;
      }
    } else {
      // Evaluate offer if no coupon
      let offer = null;
      if (offerCode && typeof offerCode === 'string' && offerCode.trim().length > 0 && offerCode.trim().toUpperCase() !== 'NONE') {
        offer = await env.DB.prepare(`SELECT * FROM offers WHERE code = ? AND is_active = 1`).bind(offerCode.trim().toUpperCase()).first();
        if (!offer) {
          return errorResponse('BAD_REQUEST', 'Invalid or inactive offer code', 400);
        }
      }

      if (offer) {
        const isTimeValid = (!offer.start_time || offer.start_time <= nowTime) && (!offer.end_time || offer.end_time >= nowTime);
        const subtotalSum = itemSubtotals.reduce((a, b) => a + b, 0);
        const isMinOrderMet = !offer.min_order_amount || subtotalSum >= offer.min_order_amount;

        if (!isTimeValid) {
          return errorResponse('BAD_REQUEST', 'Offer has expired or is not yet active', 400);
        } else if (!isMinOrderMet) {
          return errorResponse('BAD_REQUEST', `Minimum order amount of ₹${offer.min_order_amount} required for offer`, 400);
        } else {
          offerDiscount = calculateOfferDiscount(items.map((it, idx) => ({ ...it, ...validatedItems[idx] })), offer);
          if (offerDiscount > 0) {
            appliedOffer = offer.code;
            appliedOfferId = offer.id;
          }
        }
      }
    }

    // 4. Final Calculations
    const deliveryMethod = fulfilmentMode === 'next_day_block' ? 'delivery' : (fulfilmentMode ? 'pickup' : 'delivery');
    const orderTotal = calculateOrderTotal(itemSubtotals, deliveryMethod, pricingSettings, couponDiscount, offerDiscount);
    
    // 5. Generate ETA
    const now = new Date();
    const etaMs = calculateEstimatedDelivery(now, deliverySettings, deliveryCalendar, studentData);

    // 6. Generate Payment Attempt ID
    const paymentAttemptId = `pa_${crypto.randomUUID().replace(/-/g, '')}`;
    const nowMs = Date.now();
    
    const pricingSnapshot = {
      fulfilmentMode: fulfilmentMode || null,
      source: pricingSettings?.source || 'fallback',
      printRates: pricingSettings?.printRates || null,
      bindingFees: pricingSettings?.bindingFees || null,
      orderTotal
    };

    const checkoutPayload = {
      items: validatedItems,
      deliveryDetails,
      couponCode: appliedCoupon,
      offerCode: appliedOffer,
      offerId: appliedOfferId,
      orderTotal,
      etaMs,
      branchCode,
      studentId,
      fulfilmentMode: fulfilmentMode || null,
      vendorId: routedVendorId,
      deliveryBlock: normalizedBlock,
      pickupLocation,
      pricingSnapshot
    };

    // 7. Insert into payment_attempts
    await env.DB.prepare(`
      INSERT INTO payment_attempts (
        id, user_id, checkout_payload, calculated_amount, currency, status,
        fulfilment_mode, delivery_block, pickup_location, pricing_snapshot, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'INR', 'created', ?, ?, ?, ?, ?, ?)
    `).bind(
      paymentAttemptId, studentId, JSON.stringify(checkoutPayload), orderTotal.grandTotal,
      fulfilmentMode || null, normalizedBlock, pickupLocation, JSON.stringify(pricingSnapshot), nowMs, nowMs
    ).run();

    return successResponse({
      orderId: paymentAttemptId, // We return this so frontend can call /api/payments/create with it
      grandTotal: orderTotal.grandTotal,
      status: 'payment_pending'
    });

  } catch (err) {
    console.error('Create Payment Attempt Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to initialize checkout session', 500);
  }
}

export async function handleGetOrders(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    let orders;
    try {
      orders = await env.DB.prepare(`
        SELECT public_id, status, grand_total, created_at, estimated_delivery, delivery_type, fulfilment_mode, delivery_block, pickup_location
        FROM orders
        WHERE student_id = ? AND status != 'payment_pending'
        ORDER BY created_at DESC
      `).bind(studentId).all();
    } catch (colErr) {
      // Database without the three-mode printing migration (0014): still show the student's orders
      if (!/no such column/i.test(String(colErr?.message || colErr))) throw colErr;
      orders = await env.DB.prepare(`
        SELECT public_id, status, grand_total, created_at, estimated_delivery, delivery_type
        FROM orders
        WHERE student_id = ? AND status != 'payment_pending'
        ORDER BY created_at DESC
      `).bind(studentId).all();
    }

    return successResponse({ orders: orders.results });
  } catch (err) {
    console.error('Get Orders Error:', err?.message || err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch orders', 500);
  }
}

export async function handleGetOrder(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/orders\/([^/]+)$/);
    if (!match) return errorResponse('NOT_FOUND', 'Not found', 404);
    
    const publicId = match[1];

    const order = await env.DB.prepare(`
      SELECT o.*, 
             s.name as student_name, 
             s.roll_number, 
             s.phone as student_phone,
             b.name as branch_name,
             s.study_year_id as study_year,
             s.section,
             c.name as college,
             bl.name as block_name
      FROM orders o
      LEFT JOIN students s ON o.student_id = s.id
      LEFT JOIN branches b ON s.branch_id = b.id
      LEFT JOIN colleges c ON s.college_id = c.id
      LEFT JOIN blocks bl ON cl.block_id = bl.id
      WHERE o.public_id = ? AND o.student_id = ?
    `).bind(publicId, studentId).first();

    if (!order) return errorResponse('NOT_FOUND', 'Order not found', 404);

    const items = await env.DB.prepare(`
      SELECT oi.*, m.title as manual_title, d.original_filename as document_filename
      FROM order_items oi
      LEFT JOIN manuals m ON oi.manual_id = m.id
      LEFT JOIN documents d ON oi.document_id = d.id
      WHERE oi.order_id = ?
    `).bind(order.internal_id).all();

    const customFiles = await env.DB.prepare(`
      SELECT id, original_filename, stored_filename, file_size, upload_status, is_deleted
      FROM custom_files
      WHERE order_id = ?
    `).bind(order.internal_id).all();

    return successResponse({
      order,
      items: items.results,
      customFiles: customFiles.results
    });
  } catch (err) {
    return errorResponse('SERVER_ERROR', 'Failed to fetch order', 500);
  }
}

/**
 * POST /api/orders/:id/confirm-document
 * Called when the student taps "I've Sent the Document" after WhatsApp submission.
 * Updates internal_status to 'document_submitted'. Idempotent.
 */
export async function handleConfirmDocument(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/orders\/([^/]+)\/confirm-document$/);
    if (!match) return errorResponse('NOT_FOUND', 'Not found', 404);

    const publicId = match[1];

    const order = await env.DB.prepare(
      'SELECT internal_id, status, internal_status FROM orders WHERE public_id = ? AND student_id = ?'
    ).bind(publicId, studentId).first();

    if (!order) return errorResponse('NOT_FOUND', 'Order not found', 404);

    if (order.internal_status === 'document_submitted') {
      return successResponse({ status: 'already_confirmed', message: 'Document submission already confirmed.' });
    }

    const nowMs = Date.now();
    await env.DB.prepare(
      'UPDATE orders SET internal_status = ?, updated_at = ? WHERE public_id = ? AND student_id = ?'
    ).bind('document_submitted', nowMs, publicId, studentId).run();

    try {
      await env.DB.prepare(
        `UPDATE documents SET scan_status = 'submitted_via_whatsapp' WHERE id IN (SELECT document_id FROM order_items WHERE order_id = ? AND document_id IS NOT NULL)`
      ).bind(order.internal_id).run();
    } catch (docErr) {
      console.warn('Could not update documents scan_status:', docErr);
    }

    return successResponse({
      status: 'confirmed',
      message: 'Document submission confirmed. Your order will be processed once we receive your document on WhatsApp.'
    });

  } catch (err) {
    console.error('Confirm Document Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to confirm document submission', 500);
  }
}

/**
 * POST /api/orders/:id/final-confirm
 * Called when the student taps "I've Sent All Confirmation Details ✓" after final WhatsApp order confirmation.
 * Validates ownership, payment confirmation, and records final customer confirmation idempotently.
 */
export async function handleFinalOrderConfirm(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const url = new URL(request.url);
    const match = url.pathname.match(/^\/api\/orders\/([^/]+)\/final-confirm$/);
    if (!match) return errorResponse('NOT_FOUND', 'Not found', 404);

    const publicId = match[1];

    const order = await env.DB.prepare(
      'SELECT internal_id, status, payment_status, internal_status FROM orders WHERE public_id = ? AND student_id = ?'
    ).bind(publicId, studentId).first();

    if (!order) return errorResponse('NOT_FOUND', 'Order not found', 404);

    if (order.payment_status !== 'paid') {
      return errorResponse('BAD_REQUEST', 'Cannot confirm an unpaid order', 400);
    }

    if (order.internal_status === 'final_confirmed') {
      return successResponse({ status: 'already_confirmed', message: 'Final order confirmation already recorded.' });
    }

    const nowMs = Date.now();
    await env.DB.prepare(
      'UPDATE orders SET internal_status = ?, updated_at = ? WHERE public_id = ? AND student_id = ?'
    ).bind('final_confirmed', nowMs, publicId, studentId).run();

    return successResponse({
      status: 'confirmed',
      message: 'Final order confirmation recorded successfully.'
    });

  } catch (err) {
    console.error('Final Order Confirm Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to record final order confirmation', 500);
  }
}


export async function handleGetOrderTicket(request, env, context, orderId) {
  try {
    const studentId = context.userId;
    const order = await env.DB.prepare(`
      SELECT internal_id, public_id, student_id, vendor_id, status, payment_status,
             fulfilment_mode, delivery_block, pickup_location, grand_total, created_at
      FROM orders
      WHERE (internal_id = ? OR public_id = ?) AND student_id = ?
      LIMIT 1
    `).bind(orderId, orderId, studentId).first();

    if (!order) {
      return errorResponse('NOT_FOUND', 'Order not found', 404);
    }

    const ticket = await env.DB.prepare(`
      SELECT id, order_id, order_public_id, business_type, vendor_id, manual_code, status, redeemed_at, created_at
      FROM collection_tickets
      WHERE order_id = ? AND student_id = ?
      LIMIT 1
    `).bind(order.internal_id, studentId).first().catch(() => null);

    return successResponse({
      order,
      ticket
    });
  } catch (err) {
    console.error('Get Order Ticket Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch order ticket', 500);
  }
}
