import { errorResponse, successResponse } from '../utils/response.js';
import { PaymentProvider } from '../services/paymentProvider.js';
import { issueCollectionTicket } from '../services/ticketService.js';

async function recordMessHistory(db, bookingId, fromStatus, toStatus, actorType, actorId, reason) {
  try {
    await db.prepare(`
      INSERT INTO mess_booking_history (id, booking_id, from_status, to_status, actor_type, actor_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(`mbh_${crypto.randomUUID().replace(/-/g, '')}`, bookingId, fromStatus, toStatus, actorType, actorId, reason, Date.now()).run();
  } catch {}
}

export async function expireStaleMessReservations(db, now = Date.now()) {
  try {
    const stale = await db.prepare(`
      SELECT id, schedule_id, quantity, booking_status FROM mess_bookings
      WHERE booking_status = 'payment_pending' AND payment_status = 'pending' AND reservation_expires_at IS NOT NULL AND reservation_expires_at < ?
    `).bind(now).all();
    for (const b of (stale.results || [])) {
      const upd = await db.prepare(`
        UPDATE mess_bookings SET booking_status = 'expired', updated_at = ?
        WHERE id = ? AND booking_status = 'payment_pending' AND payment_status = 'pending'
      `).bind(now, b.id).run();
      if (upd?.meta?.changes) {
        await db.prepare(`UPDATE food_mess_schedules SET booked_count = MAX(0, booked_count - ?) WHERE id = ?`)
          .bind(b.quantity, b.schedule_id).run().catch(() => {});
        await recordMessHistory(db, b.id, 'payment_pending', 'expired', 'system', 'expiry', 'Reservation expired unpaid');
      }
    }
  } catch {}
}

export async function handleGetPublicMessSchedules(request, env) {
  try {
    await expireStaleMessReservations(env.DB);
    const url = new URL(request.url);
    const mealDate = url.searchParams.get('date') || new Date().toISOString().split('T')[0];
    const rows = await env.DB.prepare(`
      SELECT id, vendor_id, date AS meal_date, meal_type, menu_items, price, capacity_limit, booked_count,
             start_time, end_time, is_active, cancellation_enabled, cancellation_cutoff_mins
      FROM food_mess_schedules
      WHERE date >= ? AND is_active = 1
      ORDER BY date ASC, start_time ASC
    `).bind(mealDate).all();
    return successResponse({ schedules: rows.results || [] });
  } catch (err) {
    return errorResponse('SERVER_ERROR', 'Failed to fetch mess schedules', 500);
  }
}

export async function handleCreateMessBooking(request, env, context) {
  try {
    const studentId = context.userId;
    const body = await request.json().catch(() => ({}));
    const { scheduleId, quantity = 1, paymentMethod = 'ONLINE_UPI', idempotencyKey = null } = body;

    const qty = parseInt(quantity, 10);
    if (!scheduleId || !Number.isInteger(qty) || qty < 1 || qty > 10) {
      return errorResponse('BAD_REQUEST', 'Valid scheduleId and quantity (1-10) are required.', 400);
    }
    if (!['ONLINE_UPI', 'CASH_AT_COUNTER'].includes(paymentMethod)) {
      return errorResponse('BAD_REQUEST', 'Unsupported payment method.', 400);
    }

    if (idempotencyKey) {
      const existing = await env.DB.prepare(`SELECT * FROM mess_bookings WHERE idempotency_key = ? AND student_id = ? LIMIT 1`)
        .bind(idempotencyKey, studentId).first().catch(() => null);
      if (existing) {
        return successResponse({ booking: existing, idempotent: true });
      }
    }

    await expireStaleMessReservations(env.DB);
    const schedule = await env.DB.prepare(`SELECT * FROM food_mess_schedules WHERE id = ? AND is_active = 1 LIMIT 1`)
      .bind(scheduleId).first();
    if (!schedule) {
      return errorResponse('NOT_FOUND', 'Meal schedule not found or inactive.', 404);
    }

    // Check duplicate logical booking
    const dup = await env.DB.prepare(`
      SELECT id FROM mess_bookings
      WHERE student_id = ? AND schedule_id = ? AND meal_date = ? AND booking_status NOT IN ('cancelled', 'expired')
      LIMIT 1
    `).bind(studentId, scheduleId, schedule.meal_date).first().catch(() => null);
    if (dup) {
      return errorResponse('CONFLICT', 'You already have an active booking for this meal session.', 409);
    }

    // Atomic capacity reservation
    const capRes = await env.DB.prepare(`
      UPDATE food_mess_schedules
      SET booked_count = booked_count + ?
      WHERE id = ? AND (capacity_limit - booked_count) >= ? AND is_active = 1
    `).bind(qty, scheduleId, qty).run();

    if (!capRes?.meta?.changes) {
      return errorResponse('CONFLICT', 'Insufficient meal capacity remaining.', 409);
    }

    const now = Date.now();
    const unitPrice = Number(schedule.price || 0);
    const totalAmount = Number((unitPrice * qty).toFixed(2));
    const bookingId = `mb_${crypto.randomUUID().replace(/-/g, '')}`;
    const bookingNumber = `BLZ-M-${now.toString().slice(-6)}`;
    const bookingStatus = paymentMethod === 'CASH_AT_COUNTER' ? 'confirmed' : 'payment_pending';
    const reservationExpiresAt = paymentMethod === 'ONLINE_UPI' ? now + 15 * 60 * 1000 : null;

    await env.DB.prepare(`
      INSERT INTO mess_bookings (
        id, booking_number, student_id, vendor_id, schedule_id, meal_date, meal_type,
        quantity, unit_price, total_amount, payment_method, payment_status, booking_status,
        idempotency_key, reservation_expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
    `).bind(
      bookingId, bookingNumber, studentId, schedule.vendor_id, scheduleId, schedule.meal_date, schedule.meal_type,
      qty, unitPrice, totalAmount, paymentMethod, bookingStatus,
      idempotencyKey, reservationExpiresAt, now, now
    ).run();

    await recordMessHistory(env.DB, bookingId, null, bookingStatus, 'student', studentId, `Booking created (${paymentMethod})`);

    let paymentInfo = null;
    if (paymentMethod === 'ONLINE_UPI') {
      const amountPaise = Math.round(totalAmount * 100);
      let razorpayOrderId = `order_mock_${bookingId.slice(0, 12)}`;
      if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && !String(env.RAZORPAY_KEY_ID).includes('mock')) {
        try {
          const rzpOrder = await PaymentProvider.createOrder(
            { amountPaise, currency: 'INR', receipt: bookingNumber },
            { keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET }
          );
          if (rzpOrder?.id) razorpayOrderId = rzpOrder.id;
        } catch {}
      }
      paymentInfo = {
        requiresPayment: true,
        keyId: env.RAZORPAY_KEY_ID || 'mock_key',
        razorpayOrderId,
        amount: totalAmount,
        currency: 'INR'
      };
    }

    return successResponse({
      booking: {
        id: bookingId,
        booking_number: bookingNumber,
        schedule_id: scheduleId,
        meal_date: schedule.meal_date,
        meal_type: schedule.meal_type,
        quantity: qty,
        unit_price: unitPrice,
        total_amount: totalAmount,
        payment_method: paymentMethod,
        payment_status: 'pending',
        booking_status: bookingStatus
      },
      paymentInfo
    });
  } catch (err) {
    console.error('Create Mess Booking Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create mess booking', 500);
  }
}

export async function handleVerifyMessPayment(request, env, context) {
  try {
    const studentId = context.userId;
    const body = await request.json().catch(() => ({}));
    const { bookingId, providerOrderId, providerPaymentId, providerSignature } = body;

    const booking = await env.DB.prepare(`SELECT * FROM mess_bookings WHERE id = ? AND student_id = ? LIMIT 1`)
      .bind(bookingId, studentId).first();
    if (!booking) return errorResponse('NOT_FOUND', 'Mess booking not found.', 404);

    if (booking.payment_status === 'paid') {
      const tkt = await issueCollectionTicket(env.DB, {
        orderId: booking.id, orderPublicId: booking.booking_number,
        businessType: 'mess', vendorId: booking.vendor_id, studentId
      });
      return successResponse({ status: 'paid', booking, ticket: tkt.ticket });
    }

    if (providerSignature && env.RAZORPAY_KEY_SECRET) {
      const valid = await PaymentProvider.verifySignature(
        { orderId: providerOrderId, paymentId: providerPaymentId, signature: providerSignature },
        env.RAZORPAY_KEY_SECRET
      );
      if (!valid) return errorResponse('INVALID_SIGNATURE', 'Payment signature verification failed.', 400);
    }

    const now = Date.now();
    await env.DB.prepare(`
      UPDATE mess_bookings
      SET payment_status = 'paid', booking_status = 'confirmed', razorpay_order_id = ?, razorpay_payment_id = ?, updated_at = ?
      WHERE id = ? AND payment_status = 'pending'
    `).bind(providerOrderId || null, providerPaymentId || null, now, booking.id).run();

    await recordMessHistory(env.DB, booking.id, booking.booking_status, 'confirmed', 'system', studentId, 'Online payment verified');

    const tkt = await issueCollectionTicket(env.DB, {
      orderId: booking.id, orderPublicId: booking.booking_number,
      businessType: 'mess', vendorId: booking.vendor_id, studentId
    });

    return successResponse({ status: 'paid', bookingId: booking.id, ticket: tkt.ticket, qrToken: tkt.qrToken, manualCode: tkt.manualCode });
  } catch (err) {
    console.error('Verify Mess Payment Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify mess payment', 500);
  }
}

export async function handleGetStudentMessBookings(request, env, context) {
  try {
    const rows = await env.DB.prepare(`
      SELECT * FROM mess_bookings WHERE student_id = ? ORDER BY created_at DESC LIMIT 50
    `).bind(context.userId).all();
    return successResponse({ bookings: rows.results || [] });
  } catch {
    return errorResponse('SERVER_ERROR', 'Failed to fetch mess bookings', 500);
  }
}

export async function handleCancelMessBooking(request, env, context, bookingId) {
  try {
    const studentId = context.userId;
    const booking = await env.DB.prepare(`SELECT * FROM mess_bookings WHERE id = ? AND student_id = ? LIMIT 1`)
      .bind(bookingId, studentId).first();
    if (!booking) return errorResponse('NOT_FOUND', 'Mess booking not found.', 404);

    if (['collected', 'cancelled', 'expired'].includes(booking.booking_status)) {
      return errorResponse('BAD_REQUEST', `Cannot cancel booking in status ${booking.booking_status}.`, 400);
    }

    const schedule = await env.DB.prepare(`SELECT * FROM food_mess_schedules WHERE id = ? LIMIT 1`)
      .bind(booking.schedule_id).first().catch(() => null);
    if (schedule && schedule.cancellation_enabled === 0) {
      return errorResponse('FORBIDDEN', 'Cancellation is disabled for this meal schedule.', 403);
    }
    if (schedule && schedule.meal_date && schedule.start_time) {
      const cutoffMins = Number(schedule.cancellation_cutoff_mins ?? 60);
      const mealStartMs = new Date(`${schedule.meal_date}T${schedule.start_time}`).getTime();
      if (!Number.isNaN(mealStartMs) && Date.now() > mealStartMs - cutoffMins * 60 * 1000) {
        return errorResponse('FORBIDDEN', 'Cancellation cutoff has passed.', 403);
      }
    }

    const now = Date.now();
    const cancelRes = await env.DB.prepare(`
      UPDATE mess_bookings SET booking_status = 'cancelled', updated_at = ?
      WHERE id = ? AND booking_status NOT IN ('collected', 'cancelled', 'expired')
    `).bind(now, booking.id).run();

    if (cancelRes?.meta?.changes) {
      await env.DB.prepare(`
        UPDATE food_mess_schedules SET booked_count = MAX(0, booked_count - ?) WHERE id = ?
      `).bind(booking.quantity, booking.schedule_id).run().catch(() => {});
      await recordMessHistory(env.DB, booking.id, booking.booking_status, 'cancelled', 'student', studentId, 'Cancelled by student');
    }

    return successResponse({ success: true, bookingId: booking.id, status: 'cancelled' });
  } catch {
    return errorResponse('SERVER_ERROR', 'Failed to cancel mess booking', 500);
  }
}

export async function handleVendorGetMessBookings(request, env, context) {
  try {
    const vendorId = context.vendorId;
    const rows = await env.DB.prepare(`
      SELECT * FROM mess_bookings WHERE vendor_id = ? ORDER BY created_at DESC LIMIT 100
    `).bind(vendorId).all();
    return successResponse({ bookings: rows.results || [] });
  } catch {
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor mess bookings', 500);
  }
}

export async function handleVendorConfirmMessCash(request, env, context, bookingId) {
  try {
    const vendorId = context.vendorId;
    const booking = await env.DB.prepare(`SELECT * FROM mess_bookings WHERE id = ? AND vendor_id = ? LIMIT 1`)
      .bind(bookingId, vendorId).first();
    if (!booking) return errorResponse('NOT_FOUND', 'Mess booking not found for this vendor.', 404);
    if (booking.payment_method !== 'CASH_AT_COUNTER') {
      return errorResponse('BAD_REQUEST', 'Only CASH_AT_COUNTER bookings can be cash-confirmed.', 400);
    }
    if (booking.payment_status === 'paid') {
      return errorResponse('CONFLICT', 'Cash payment already confirmed.', 409);
    }

    const now = Date.now();
    await env.DB.prepare(`
      UPDATE mess_bookings
      SET payment_status = 'paid', booking_status = 'confirmed', cash_confirmed_by = ?, cash_confirmed_at = ?, updated_at = ?
      WHERE id = ? AND payment_status = 'pending'
    `).bind(vendorId, now, now, booking.id).run();

    await recordMessHistory(env.DB, booking.id, booking.booking_status, 'confirmed', 'vendor', vendorId, 'Cash payment confirmed at counter');

    const tkt = await issueCollectionTicket(env.DB, {
      orderId: booking.id, orderPublicId: booking.booking_number,
      businessType: 'mess', vendorId, studentId: booking.student_id
    });

    return successResponse({ success: true, bookingId: booking.id, ticket: tkt.ticket, qrToken: tkt.qrToken, manualCode: tkt.manualCode });
  } catch {
    return errorResponse('SERVER_ERROR', 'Failed to confirm cash payment', 500);
  }
}
