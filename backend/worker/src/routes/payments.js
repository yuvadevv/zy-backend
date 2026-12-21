import { errorResponse, successResponse } from '../utils/response.js';
import { createPayment, getPaymentByOrderId, verifyDevelopmentPayment, markPaymentPaid } from '../services/paymentService.js';
import { PaymentProvider } from '../services/paymentProvider.js';
import { sendTransactionalPushToStudent } from './pushNotifications.js';
import { sendUnifiedNotification } from '../services/notificationService.js';
import { getDeliveryScheduleConfig, createOrderDeliverySnapshot } from '../services/deliveryScheduleService.js';
import { issueCollectionTicket } from '../services/ticketService.js';

export async function handleCreatePayment(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const body = await request.json();
    const { orderId } = body; // This is now the payment_attempt_id

    if (!orderId || !orderId.startsWith('pa_')) {
      return errorResponse('BAD_REQUEST', 'Invalid payment session ID', 400);
    }

    // 1. Verify payment attempt ownership
    const attempt = await env.DB.prepare(`
      SELECT * 
      FROM payment_attempts 
      WHERE id = ? AND user_id = ?
    `).bind(orderId, studentId).first();

    if (!attempt) {
      return errorResponse('NOT_FOUND', 'Payment session not found', 404);
    }

    if (attempt.status === 'paid') {
      return errorResponse('CONFLICT', 'Session is already paid', 409);
    }

    if (attempt.calculated_amount < 1) {
      return errorResponse('BAD_REQUEST', 'Invalid order total', 400);
    }

    // 2. Check Gateway Configuration
    const provider = new PaymentProvider(env);
    const config = await provider.getGatewaySettings();

    const isDevMock = env.PAYMENT_MODE === 'mock' && env.ENVIRONMENT !== 'production';

    if (!config.enabled && !isDevMock) {
      return errorResponse('FORBIDDEN', 'Payment gateway is currently disabled', 403);
    }

    // 3. Return existing if pending
    if (attempt.status === 'pending' && attempt.razorpay_order_id) {
        return successResponse({
          providerOrderId: attempt.razorpay_order_id,
          amount: attempt.calculated_amount,
          currency: attempt.currency,
          keyId: isDevMock ? 'mock_key' : env.RAZORPAY_KEY_ID
        });
    }

    let providerOrderId;
    let paymentCurrency = 'INR';

    // 4. Development Mock Mode Fallback Check

    if (isDevMock) {
      providerOrderId = `mock_order_${attempt.id.substring(0, 10)}_${Date.now()}`;
    } else {
      // 5. Create real Razorpay order
      const receiptId = `rcpt_${attempt.id.substring(3, 13)}`;
      try {
        const gwOrder = await provider.createOrder(attempt.calculated_amount, paymentCurrency, receiptId);
        providerOrderId = gwOrder.id;
      } catch (err) {
        return errorResponse('SERVER_ERROR', 'Failed to initialize payment gateway', 500);
      }
    }

    // 6. Record payment intent
    await env.DB.prepare(`
      UPDATE payment_attempts 
      SET razorpay_order_id = ?, status = 'pending', updated_at = ?
      WHERE id = ?
    `).bind(providerOrderId, Date.now(), attempt.id).run();

    return successResponse({
      providerOrderId: providerOrderId,
      amount: attempt.calculated_amount,
      currency: paymentCurrency,
      keyId: isDevMock ? 'mock_key' : env.RAZORPAY_KEY_ID
    });

  } catch (err) {
    console.error('Create Payment Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create payment', 500);
  }
}

export async function handleVerifyPayment(request, env, context) {
  try {
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const body = await request.json();
    const { providerOrderId, providerPaymentId, providerSignature } = body;

    if (!providerOrderId || !providerPaymentId) {
      return errorResponse('BAD_REQUEST', 'Missing payment credentials', 400);
    }

    // Find the payment attempt
    const attempt = await env.DB.prepare(`
      SELECT * FROM payment_attempts WHERE razorpay_order_id = ? AND user_id = ?
    `).bind(providerOrderId, studentId).first();

    if (!attempt) {
      return errorResponse('NOT_FOUND', 'Payment session not found', 404);
    }

    if (attempt.status === 'paid') {
      return successResponse({ status: 'paid' });
    }

    // FIX #1: Atomic Claim to prevent Duplicate Orders
    const claimResult = await env.DB.prepare(`
      UPDATE payment_attempts 
      SET status = 'processing_verification', updated_at = ?
      WHERE id = ? AND status = 'pending'
    `).bind(Date.now(), attempt.id).run();

    if (claimResult.meta.changes === 0) {
      return errorResponse('CONFLICT', 'Payment verification already in progress or completed', 409);
    }

    // Signature Verification
    const isDevMock = env.PAYMENT_MODE === 'mock' && env.ENVIRONMENT !== 'production';
    if (!isDevMock) {
      if (!providerSignature) {
        return errorResponse('BAD_REQUEST', 'Missing signature', 400);
      }
      const provider = new PaymentProvider(env);
      const isValid = await provider.verifySignature(providerOrderId, providerPaymentId, providerSignature);
      if (!isValid) {
        // Mark attempt as verification_failed
        await env.DB.prepare(`UPDATE payment_attempts SET status = 'verification_failed', updated_at = ? WHERE id = ?`).bind(Date.now(), attempt.id).run();
        return errorResponse('BAD_REQUEST', 'Invalid payment signature', 400);
      }
    }

    // 1. Process Checkout Payload
    const payload = JSON.parse(attempt.checkout_payload);
    const { items, orderTotal, etaMs, branchCode } = payload;
    
    // Fetch active vendor pricing rules
    const vendorRules = await env.DB.prepare(`SELECT * FROM vendor_blintzy_pricing WHERE is_active = 1`).all();
    const rules = vendorRules.results || [];
    
    let totalVendorPayable = 0;
    let totalBlintzyGross = 0;
    const finalItems = [];
    const nowMs = Date.now();

    // FIX #4: TOCTOU Coupon and Offer Validation
    let isAnomaly = false;
    if (payload.couponCode) {
      const coupon = await env.DB.prepare(`SELECT * FROM coupons WHERE code = ?`).bind(payload.couponCode.trim().toUpperCase()).first();
      if (!coupon || coupon.is_active !== 1 || (coupon.valid_until && coupon.valid_until < nowMs) || (coupon.usage_limit && coupon.current_usage >= coupon.usage_limit)) {
        isAnomaly = true; // Coupon expired or limit reached after checkout generation but before payment
      }
    } else if (payload.offerCode) {
      const offer = await env.DB.prepare(`SELECT * FROM offers WHERE code = ?`).bind(payload.offerCode.trim().toUpperCase()).first();
      if (!offer || offer.is_active !== 1 || (offer.end_time && offer.end_time < nowMs)) {
        isAnomaly = true; // Offer expired after checkout session generation but before payment
      }
    }

    // 2. Compute Vendor Cost for Each Item
    for (const item of items) {
      // Find matching vendor rule for this service
      let matchedRule = null;
      if (item.binding_type === 'spiral') {
         matchedRule = rules.find(r => r.service_type === 'spiral_binding' && item.page_count >= r.min_pages && item.page_count <= r.max_pages);
      } else {
         const sType = item.print_type === 'color' ? (item.print_side === 'single' ? 'color_single' : 'color_double') : (item.print_side === 'single' ? 'bw_single' : 'bw_double');
         matchedRule = rules.find(r => r.service_type === sType);
      }
      
      let vendorUnit = matchedRule ? matchedRule.vendor_unit_price : 0;
      let blintzyUnit = matchedRule ? matchedRule.blintzy_unit_earning : item.base_price;
      
      const vTotal = vendorUnit * item.copies * (item.binding_type === 'spiral' ? 1 : item.page_count);
      const bTotal = item.item_total - vTotal;
      
      totalVendorPayable += vTotal;
      totalBlintzyGross += bTotal;
      
      finalItems.push({
         ...item,
         vendor_unit_price: vendorUnit,
         vendor_total: vTotal,
         blintzy_unit_earning: blintzyUnit,
         blintzy_total_earning: bTotal,
         pricing_rule_id: matchedRule ? matchedRule.id : null,
         pricing_rule_snapshot: matchedRule ? JSON.stringify(matchedRule) : null
      });
    }

    // Add Delivery Rule 
    const deliveryRule = rules.find(r => r.service_type === 'delivery');
    if (deliveryRule && orderTotal.deliveryFee > 0) {
       totalVendorPayable += deliveryRule.vendor_unit_price;
       totalBlintzyGross += deliveryRule.blintzy_unit_earning;
    } else {
       totalBlintzyGross += orderTotal.deliveryFee;
    }

    // Generate Order ID
    const { generateOrderId } = await import('./orders.js');
    const publicOrderId = await generateOrderId(env.DB, branchCode);
    const internalOrderId = crypto.randomUUID();

    // 3. Database Transaction
    const stmts = [];
    const orderType = finalItems[0].item_type;
    let deliveryBuilding = payload.deliveryDetails?.building || null;
    let deliveryRoom = payload.deliveryDetails?.roomNumber || payload.deliveryDetails?.room || null;
    const finalDiscount = orderTotal.discount || orderTotal.couponDiscount || orderTotal.offerDiscount || 0;

    // Capture delivery snapshot from admin configuration or student checkout payload
    const deliveryScheduleConfig = await getDeliveryScheduleConfig(env.DB);
    const orderSnapshot = createOrderDeliverySnapshot(deliveryScheduleConfig, new Date(), payload.deliverySnapshot || null);
    const orderSnapshotStr = JSON.stringify(orderSnapshot);
    const finalEtaMs = orderSnapshot.etaMs || etaMs;

    stmts.push(env.DB.prepare(`
      INSERT INTO orders (
        internal_id, public_id, student_id, status, internal_status,
        order_type, delivery_type, delivery_building, delivery_room,
        platform_fee, gst, delivery_fee, discount, grand_total,
        estimated_delivery, created_at, updated_at, coupon_code,
        offer_code, offer_id,
        payment_attempt_id, razorpay_order_id, razorpay_payment_id, payment_status,
        payment_verified_at, vendor_payable_total, blintzy_gross_earning,
        payment_gateway_fee, refunds_total, adjustments_total, blintzy_net_earning, revenue_status,
        delivery_snapshot, vendor_id, fulfilment_mode, delivery_block, pickup_location, pricing_snapshot
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      internalOrderId, publicOrderId, studentId, 'received', isAnomaly ? 'anomaly' : 'processing',
      orderType, 'classroom', deliveryBuilding, deliveryRoom,
      orderTotal.platformFee, 0, orderTotal.deliveryFee, finalDiscount, orderTotal.grandTotal,
      finalEtaMs, nowMs, nowMs, payload.couponCode || null,
      payload.offerCode || null, payload.offerId || null,
      attempt.id, providerOrderId, providerPaymentId, 'paid',
      nowMs, totalVendorPayable, totalBlintzyGross,
      // Accounting: Subtract final discount from blintzy_net_earning
      0, 0, 0, totalBlintzyGross - finalDiscount, 'unsettled',
      orderSnapshotStr,
      payload.vendorId || null,
      payload.fulfilmentMode || null,
      payload.deliveryBlock || null,
      payload.pickupLocation || null,
      payload.pricingSnapshot ? JSON.stringify(payload.pricingSnapshot) : null
    ));

    for (const item of finalItems) {
      const itemId = crypto.randomUUID();
      const calculationDetails = JSON.stringify({
        requires_page_verification: item.requires_page_verification || false,
        declared_pages: item.page_count,
        is_launch_active: item.is_launch_active || false,
        original_printing_rate: item.original_printing_rate,
        original_binding_rate: item.original_binding_rate,
        original_printing_cost: item.original_printing_cost,
        original_binding_cost: item.original_binding_cost,
        launch_savings: item.launch_savings || 0
      });

      stmts.push(env.DB.prepare(`
        INSERT INTO order_items (
          id, order_id, item_type, manual_id, document_id, custom_file_id, copies, page_count,
          paper_size, print_type, color_mode, binding_type, pricing_mode,
          printing_rate, binding_rate, binding_rule_id, base_price, printing_cost, binding_cost,
          item_total, created_at,
          customer_unit_price, customer_total, vendor_unit_price, vendor_total,
          blintzy_unit_earning, blintzy_total_earning, pricing_rule_id, pricing_rule_snapshot, calculation_details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        itemId, internalOrderId, item.item_type, item.manual_id, item.document_id, item.custom_file_id,
        item.copies, item.page_count, item.paper_size, item.print_type, item.color_mode, 
        item.binding_type, item.pricing_mode, item.printing_rate, item.binding_rate, item.binding_rule_id,
        item.base_price, item.printing_cost, item.binding_cost, item.item_total, nowMs,
        item.base_price, item.item_total, item.vendor_unit_price, item.vendor_total,
        item.blintzy_unit_earning, item.blintzy_total_earning, item.pricing_rule_id, item.pricing_rule_snapshot, calculationDetails
      ));
      
      if (item.document_id) {
          stmts.push(env.DB.prepare(`UPDATE documents SET order_id = ? WHERE id = ?`).bind(internalOrderId, item.document_id));
      }
      if (item.custom_file_id) {
          stmts.push(env.DB.prepare(`UPDATE custom_files SET order_id = ? WHERE id = ?`).bind(internalOrderId, item.custom_file_id));
      }
      if (item.item_type === 'manual') {
          stmts.push(env.DB.prepare(`UPDATE manuals SET stock = stock - ? WHERE id = ?`).bind(item.copies, item.manual_id));
      }
    }

    // Finalize custom files
    stmts.push(env.DB.prepare(`
      UPDATE custom_files 
      SET upload_status = 'READY', is_temporary = 0, updated_at = ? 
      WHERE order_id = ? AND is_deleted = 0
    `).bind(nowMs, internalOrderId));

    // Update payment attempt
    stmts.push(env.DB.prepare(`
      UPDATE payment_attempts SET status = 'paid', razorpay_payment_id = ?, razorpay_signature = ?, paid_at = ?, updated_at = ?
      WHERE id = ?
    `).bind(providerPaymentId, providerSignature || null, nowMs, nowMs, attempt.id));

    // Increment coupon usage if a coupon was used
    if (payload.couponCode) {
      stmts.push(env.DB.prepare(`
        UPDATE coupons SET current_usage = current_usage + 1
        WHERE code = ?
      `).bind(payload.couponCode.trim().toUpperCase()));
    }

    await env.DB.batch(stmts);

    // Issue unified collection ticket (idempotent)
    let issuedTicket = null;
    try {
      const tktRes = await issueCollectionTicket(env.DB, {
        orderId: internalOrderId,
        orderPublicId: publicOrderId,
        businessType: 'printing',
        vendorId: payload.vendorId || 'vendor_printing',
        studentId
      });
      issuedTicket = tktRes?.ticket ? {
        id: tktRes.ticket.id,
        manualCode: tktRes.manualCode || tktRes.ticket.manual_code,
        qrToken: tktRes.qrToken || null,
        status: tktRes.ticket.status
      } : null;
    } catch (tktErr) {
      console.warn('Ticket issuance error (non-fatal):', tktErr?.message);
    }

    // Authoritative Referral Qualification: Process if final paid grand_total >= 1.0
    try {
      const { processOrderReferralQualification } = await import('../services/referralService.js');
      await processOrderReferralQualification(env.DB, studentId, internalOrderId, orderTotal.grandTotal);
    } catch (refErr) {
      console.error('Referral qualification hook error (non-fatal):', refErr);
    }

    return successResponse({
      status: 'paid',
      orderId: publicOrderId,
      ticket: issuedTicket
    });

  } catch (err) {
    console.error('Verify Payment Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify payment', 500);
  }
}

export async function handlePaymentWebhook(request, env) {
  try {
    const signature = request.headers.get('X-Razorpay-Signature');
    if (!signature) {
      return errorResponse('BAD_REQUEST', 'Missing signature', 400);
    }

    const rawBody = await request.text();
    const provider = new PaymentProvider(env);

    try {
      const isValid = await provider.verifyWebhookSignature(rawBody, signature);
      if (!isValid) {
        return errorResponse('BAD_REQUEST', 'Invalid webhook signature', 400);
      }
    } catch(err) {
      return errorResponse('SERVER_ERROR', 'Webhook verification failed', 500);
    }

    const event = JSON.parse(rawBody);
    const eventType = event.event;
    
    // Hash payload for audit
    const payloadHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody)))
    ).map(b => b.toString(16).padStart(2, '0')).join('');

    // Safe event ID fallback
    const providerEventId = request.headers.get('x-razorpay-event-id') 
      || `rzp_evt_${payloadHash.substring(0, 16)}`;

    // Check idempotency
    const existingEvent = await env.DB.prepare(`
      SELECT * FROM webhook_events WHERE provider = 'razorpay' AND provider_event_id = ?
    `).bind(providerEventId).first();

    if (existingEvent) {
      return successResponse({ status: 'ok', message: 'Already processed' });
    }

    // Insert into webhook_events as received
    await env.DB.prepare(`
      INSERT INTO webhook_events (
        id, provider, provider_event_id, event_type, payload_hash, processing_status, received_at, created_at
      ) VALUES (?, 'razorpay', ?, ?, ?, 'received', ?, ?)
    `).bind(
      crypto.randomUUID(), providerEventId, eventType, payloadHash, Date.now(), Date.now()
    ).run();

    let processingStatus = 'processed';
    let errorMessage = null;

    try {
      if (eventType === 'payment.captured' || eventType === 'order.paid') {
        const paymentEntity = event.payload.payment.entity;
        const orderId = paymentEntity.order_id;
        
        const attempt = await env.DB.prepare(`SELECT * FROM payment_attempts WHERE razorpay_order_id = ? LIMIT 1`).bind(orderId).first().catch(() => null);
        if (attempt && attempt.status === 'pending') {
          const amountMatches = !paymentEntity.amount || !attempt.amount_paise || Number(paymentEntity.amount) === Number(attempt.amount_paise);
          const currencyMatches = !paymentEntity.currency || String(paymentEntity.currency).toUpperCase() === String(attempt.currency || 'INR').toUpperCase();
          if (amountMatches && currencyMatches) {
            const now = Date.now();
            await env.DB.prepare(`
              UPDATE payment_attempts
              SET status = 'paid', razorpay_payment_id = ?, paid_at = ?, updated_at = ?
              WHERE id = ? AND status = 'pending'
            `).bind(paymentEntity.id, now, now, attempt.id).run();

            // Materialize printing order + collection ticket if not already created by browser verification
            const existingOrder = await env.DB.prepare(
              `SELECT internal_id, public_id, student_id, vendor_id FROM orders WHERE payment_attempt_id = ? LIMIT 1`
            ).bind(attempt.id).first().catch(() => null);

            if (!existingOrder && attempt.checkout_payload) {
              try {
                const cp = JSON.parse(attempt.checkout_payload);
                const internalOrderId = `ord_${crypto.randomUUID().replace(/-/g, '')}`;
                const publicOrderId = cp.publicOrderId || `BLZ-${Date.now().toString().slice(-6)}`;
                await env.DB.prepare(`
                  INSERT INTO orders (
                    internal_id, public_id, student_id, order_type, status,
                    payment_attempt_id, razorpay_order_id, razorpay_payment_id, payment_status,
                    paid_at, grand_total, vendor_id, fulfilment_mode, delivery_block, pickup_location,
                    created_at, updated_at
                  ) VALUES (?, ?, ?, ?, 'received', ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)
                `).bind(
                  internalOrderId, publicOrderId, attempt.user_id, cp.orderType || 'custom_upload',
                  attempt.id, orderId, paymentEntity.id, now,
                  Number(attempt.amount_paise || 0) / 100,
                  cp.vendorId || null, cp.fulfilmentMode || null, cp.deliveryBlock || null, cp.pickupLocation || null,
                  now, now
                ).run();

                await issueCollectionTicket(env.DB, {
                  orderId: internalOrderId,
                  orderPublicId: publicOrderId,
                  businessType: 'printing',
                  vendorId: cp.vendorId || 'vendor_printing',
                  studentId: attempt.user_id
                });
              } catch (matErr) {
                console.error('Webhook order materialization error:', matErr?.message);
              }
            } else if (existingOrder) {
              await issueCollectionTicket(env.DB, {
                orderId: existingOrder.internal_id,
                orderPublicId: existingOrder.public_id,
                businessType: 'printing',
                vendorId: existingOrder.vendor_id || 'vendor_printing',
                studentId: existingOrder.student_id || attempt.user_id
              }).catch(() => {});
            }
          }
        }

        const payment = await env.DB.prepare(`SELECT * FROM payments WHERE provider_order_id = ?`).bind(orderId).first();
        if (payment && payment.status === 'pending') {
          await env.DB.prepare(`
            UPDATE payments SET status = 'paid', provider_payment_id = ?, paid_at = ?, updated_at = ?
            WHERE id = ?
          `).bind(paymentEntity.id, Date.now(), Date.now(), payment.id).run();
          
          const order = await env.DB.prepare(`SELECT * FROM orders WHERE internal_id = ?`).bind(payment.order_id).first();
          if (order && (order.status === 'payment_pending' || order.status === 'received' || order.status === 'pending')) {
            const nextStatus = order.status === 'payment_pending' ? 'received' : 'printing';
            await env.DB.prepare(`UPDATE orders SET status = ?, internal_status = ?, updated_at = ? WHERE internal_id = ?`).bind(nextStatus, 'processing', Date.now(), order.internal_id).run();
            
            if (order.status === 'payment_pending') {
              const items = await env.DB.prepare(`SELECT manual_id, copies FROM order_items WHERE order_id = ? AND item_type = 'manual'`).bind(order.internal_id).all();
              if (items.results && items.results.length > 0) {
                const stockStmts = items.results.map(item => env.DB.prepare(`UPDATE manuals SET stock = stock - ? WHERE id = ?`).bind(item.copies, item.manual_id));
                await env.DB.batch(stockStmts);
              }
            }
          }
          // Finalize custom files
          await env.DB.prepare(`
            UPDATE custom_files 
            SET upload_status = 'READY', is_temporary = 0, updated_at = ? 
            WHERE order_id = ? AND is_deleted = 0
          `).bind(Date.now(), payment.order_id).run();

          // Push notification for printing order
          if (order && order.student_id) {
            sendUnifiedNotification(env, {
              studentId: order.student_id,
              title: 'Print Order Confirmed 📄',
              body: `Payment received! Order #${order.public_id} is queued for printing.`,
              category: 'printing',
              icon: 'Printer',
              actionLabel: 'View Order',
              actionUrl: `/app/orders/${order.public_id}`,
              dedupeKey: `print_paid_${order.public_id}`,
              relatedOrderId: order.public_id,
              data: { orderId: order.public_id, type: 'printing' }
            }).catch(() => {});
          }
        }

        // Reconcile Food Checkouts & Child Orders if applicable
        const foodCheckout = await env.DB.prepare(`
          SELECT id, checkout_number, student_id, payment_status FROM food_checkouts WHERE razorpay_order_id = ?
        `).bind(orderId).first();

        if (foodCheckout && foodCheckout.payment_status !== 'paid') {
          const now = Date.now();
          await env.DB.prepare(`
            UPDATE food_checkouts SET payment_status = 'paid', razorpay_payment_id = ?, updated_at = ? WHERE id = ?
          `).bind(paymentEntity.id, now, foodCheckout.id).run();

          await env.DB.prepare(`
            UPDATE food_orders 
            SET payment_status = 'paid', order_status = 'confirmed', razorpay_payment_id = ?, updated_at = ?
            WHERE checkout_id = ?
          `).bind(paymentEntity.id, now, foodCheckout.id).run();

          const linkedFoodOrders = await env.DB.prepare(`SELECT id, order_status FROM food_orders WHERE checkout_id = ?`).bind(foodCheckout.id).all();
          for (const ford of linkedFoodOrders.results || []) {
            const fshId = `fsh_${crypto.randomUUID().replace(/-/g, '')}`;
            await env.DB.prepare(`
              INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
              VALUES (?, ?, ?, 'confirmed', 'webhook', 'razorpay', 'Payment captured via Razorpay webhook', ?)
            `).bind(fshId, ford.id, ford.order_status, now).run();
          }

          if (foodCheckout.student_id) {
            sendUnifiedNotification(env, {
              studentId: foodCheckout.student_id,
              title: 'Payment Successful 🎉',
              body: `Payment received! Order #${foodCheckout.checkout_number} is confirmed and sent to the counter.`,
              category: 'food',
              icon: 'Utensils',
              actionLabel: 'View Order',
              actionUrl: `/app/campus-food/orders/${foodCheckout.id}`,
              dedupeKey: `food_paid_${foodCheckout.id}`,
              relatedOrderId: foodCheckout.id,
              data: { checkoutId: foodCheckout.id, checkoutNumber: foodCheckout.checkout_number }
            }).catch(() => {});
          }
        }

        // Direct Food Order reconciliation fallback
        const foodOrder = await env.DB.prepare(`
          SELECT id, order_status, payment_status, checkout_id
          FROM food_orders 
          WHERE razorpay_order_id = ?
        `).bind(orderId).first();

        if (foodOrder && foodOrder.payment_status !== 'paid') {
          const now = Date.now();
          await env.DB.prepare(`
            UPDATE food_orders 
            SET payment_status = 'paid',
                order_status = 'confirmed',
                razorpay_payment_id = ?,
                updated_at = ?
            WHERE id = ?
          `).bind(paymentEntity.id, now, foodOrder.id).run();

          if (foodOrder.checkout_id) {
            await env.DB.prepare(`
              UPDATE food_checkouts SET payment_status = 'paid', razorpay_payment_id = ?, updated_at = ? WHERE id = ?
            `).bind(paymentEntity.id, now, foodOrder.checkout_id).run();
          }

          const fshId = `fsh_${crypto.randomUUID().replace(/-/g, '')}`;
          await env.DB.prepare(`
            INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
            VALUES (?, ?, ?, 'confirmed', 'webhook', 'razorpay', 'Payment captured via Razorpay webhook', ?)
          `).bind(fshId, foodOrder.id, foodOrder.order_status, now).run();
        }
      } else if (eventType === 'payment.failed') {
        const paymentEntity = event.payload.payment.entity;
        const orderId = paymentEntity.order_id;
        const attempt = await env.DB.prepare(`SELECT * FROM payment_attempts WHERE razorpay_order_id = ? LIMIT 1`).bind(orderId).first().catch(() => null);
        if (attempt && attempt.status === 'pending') {
          const amountMatches = !paymentEntity.amount || !attempt.amount_paise || Number(paymentEntity.amount) === Number(attempt.amount_paise);
          const currencyMatches = !paymentEntity.currency || String(paymentEntity.currency).toUpperCase() === String(attempt.currency || 'INR').toUpperCase();
          if (amountMatches && currencyMatches) {
            const now = Date.now();
            await env.DB.prepare(`
              UPDATE payment_attempts
              SET status = 'paid', razorpay_payment_id = ?, paid_at = ?, updated_at = ?
              WHERE id = ? AND status = 'pending'
            `).bind(paymentEntity.id, now, now, attempt.id).run();

            // Materialize printing order + collection ticket if not already created by browser verification
            const existingOrder = await env.DB.prepare(
              `SELECT internal_id, public_id, student_id, vendor_id FROM orders WHERE payment_attempt_id = ? LIMIT 1`
            ).bind(attempt.id).first().catch(() => null);

            if (!existingOrder && attempt.checkout_payload) {
              try {
                const cp = JSON.parse(attempt.checkout_payload);
                const internalOrderId = `ord_${crypto.randomUUID().replace(/-/g, '')}`;
                const publicOrderId = cp.publicOrderId || `BLZ-${Date.now().toString().slice(-6)}`;
                await env.DB.prepare(`
                  INSERT INTO orders (
                    internal_id, public_id, student_id, order_type, status,
                    payment_attempt_id, razorpay_order_id, razorpay_payment_id, payment_status,
                    paid_at, grand_total, vendor_id, fulfilment_mode, delivery_block, pickup_location,
                    created_at, updated_at
                  ) VALUES (?, ?, ?, ?, 'received', ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)
                `).bind(
                  internalOrderId, publicOrderId, attempt.user_id, cp.orderType || 'custom_upload',
                  attempt.id, orderId, paymentEntity.id, now,
                  Number(attempt.amount_paise || 0) / 100,
                  cp.vendorId || null, cp.fulfilmentMode || null, cp.deliveryBlock || null, cp.pickupLocation || null,
                  now, now
                ).run();

                await issueCollectionTicket(env.DB, {
                  orderId: internalOrderId,
                  orderPublicId: publicOrderId,
                  businessType: 'printing',
                  vendorId: cp.vendorId || 'vendor_printing',
                  studentId: attempt.user_id
                });
              } catch (matErr) {
                console.error('Webhook order materialization error:', matErr?.message);
              }
            } else if (existingOrder) {
              await issueCollectionTicket(env.DB, {
                orderId: existingOrder.internal_id,
                orderPublicId: existingOrder.public_id,
                businessType: 'printing',
                vendorId: existingOrder.vendor_id || 'vendor_printing',
                studentId: existingOrder.student_id || attempt.user_id
              }).catch(() => {});
            }
          }
        }

        const payment = await env.DB.prepare(`SELECT * FROM payments WHERE provider_order_id = ?`).bind(orderId).first();
        if (payment && payment.status === 'pending') {
          await env.DB.prepare(`UPDATE payments SET status = 'failed', updated_at = ? WHERE id = ?`).bind(Date.now(), payment.id).run();
        }

        const failedAttempt = await env.DB.prepare(`SELECT * FROM payment_attempts WHERE razorpay_order_id = ? LIMIT 1`).bind(orderId).first().catch(() => null);
        if (failedAttempt && failedAttempt.status === 'pending') {
          await env.DB.prepare(`UPDATE payment_attempts SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'`).bind(Date.now(), failedAttempt.id).run();
        }

        const foodOrder = await env.DB.prepare(`
          SELECT id, order_status, payment_status 
          FROM food_orders 
          WHERE razorpay_order_id = ?
        `).bind(orderId).first();

        if (foodOrder && foodOrder.payment_status === 'pending') {
          const now = Date.now();
          await env.DB.prepare(`
            UPDATE food_orders 
            SET payment_status = 'failed', updated_at = ? 
            WHERE id = ?
          `).bind(now, foodOrder.id).run();

          const fshId = `fsh_${crypto.randomUUID().replace(/-/g, '')}`;
          await env.DB.prepare(`
            INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
            VALUES (?, ?, ?, ?, 'webhook', 'razorpay', 'Payment failed via Razorpay webhook', ?)
          `).bind(fshId, foodOrder.id, foodOrder.order_status, foodOrder.order_status, now).run();
        }
      } else if (eventType === 'refund.created' || eventType === 'refund.processed' || eventType === 'refund.failed') {
        const refundEntity = event.payload.refund.entity;
        const refundId = refundEntity.id;
        const paymentId = refundEntity.payment_id;
        
        let refund = await env.DB.prepare(`SELECT * FROM refunds WHERE provider_refund_id = ?`).bind(refundId).first();
        
        if (!refund) {
          // Sometimes refund.processed arrives first, if we didn't initiate it, we just skip or we could reconcile.
          // Since Admin initiates refunds, it should exist by provider_refund_id, or at least we skip.
          processingStatus = 'ignored';
          errorMessage = 'Refund record not found in system';
        } else {
          // Update status
          if (eventType === 'refund.processed' && refund.status !== 'processed') {
            await env.DB.prepare(`UPDATE refunds SET status = 'processed', processed_at = ?, updated_at = ? WHERE id = ?`).bind(Date.now(), Date.now(), refund.id).run();
            await env.DB.prepare(`
              INSERT INTO notifications (id, student_id, type, title, message, related_order_id, related_refund_id, dedupe_key, created_at)
              VALUES (?, ?, 'refund_processed', 'Refund Completed', 'Your refund for order has been completed successfully.', ?, ?, ?, ?)
              ON CONFLICT(dedupe_key) DO NOTHING
            `).bind(crypto.randomUUID(), refund.student_id, refund.order_id, refund.id, `refund_processed_${refund.id}`, Date.now()).run();

            // Revert referral qualification if this order was the qualifying order
            try {
              const { revertOrderReferralQualification } = await import('../services/referralService.js');
              await revertOrderReferralQualification(env.DB, refund.order_id);
            } catch (refRevErr) {
              console.warn('Referral reversal on webhook refund non-fatal error:', refRevErr);
            }
          } else if (eventType === 'refund.failed' && refund.status !== 'processed') {
            await env.DB.prepare(`UPDATE refunds SET status = 'failed', failed_at = ?, failure_reason = ?, updated_at = ? WHERE id = ?`).bind(Date.now(), 'Webhook reported failure', Date.now(), refund.id).run();
            // Create Notification
            await env.DB.prepare(`
              INSERT INTO notifications (id, student_id, type, title, message, related_order_id, related_refund_id, dedupe_key, created_at)
              VALUES (?, ?, 'refund_failed', 'Refund Failed', 'Your refund could not be processed.', ?, ?, ?, ?)
              ON CONFLICT(dedupe_key) DO NOTHING
            `).bind(crypto.randomUUID(), refund.student_id, refund.order_id, refund.id, `refund_failed_${refund.id}`, Date.now()).run();
          }
        }
      } else {
        processingStatus = 'ignored';
      }
    } catch (processErr) {
      processingStatus = 'failed';
      errorMessage = processErr.message;
    }

    // Update webhook event status
    await env.DB.prepare(`
      UPDATE webhook_events SET processing_status = ?, processed_at = ?, error_message = ? WHERE provider_event_id = ?
    `).bind(processingStatus, Date.now(), errorMessage, providerEventId).run();

    return successResponse({ status: 'ok' });
  } catch (err) {
    console.error('Webhook Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to process webhook', 500);
  }
}
