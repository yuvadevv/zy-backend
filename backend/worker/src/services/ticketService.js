// Unified Secure Collection Ticket Service (Printing, Food, Mess)
// Uses CSPRNG tokens, SHA-256 token hashing, atomic one-time redemption, and audit logging.

async function sha256Hex(input) {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateCsprngToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return 'btk_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function generateManualCode() {
  // Unambiguous 6-char uppercase alphanumeric CSPRNG code (excludes 0/O, 1/I/L)
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

async function ensureTicketTables(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS collection_tickets (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      order_public_id TEXT,
      business_type TEXT NOT NULL,
      vendor_id TEXT NOT NULL,
      student_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      manual_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      redeemed_at INTEGER,
      redeemed_by_vendor_id TEXT,
      redeemed_by_staff_id TEXT,
      verification_method TEXT,
      expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run().catch(() => {});

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS collection_audit_logs (
      id TEXT PRIMARY KEY,
      ticket_id TEXT,
      order_id TEXT,
      business_type TEXT NOT NULL,
      vendor_id TEXT NOT NULL,
      staff_id TEXT,
      result TEXT NOT NULL,
      reason TEXT,
      verification_method TEXT,
      metadata TEXT,
      created_at INTEGER NOT NULL
    )
  `).run().catch(() => {});
}

export async function logCollectionAttempt(db, {
  ticketId = null,
  orderId = null,
  businessType,
  vendorId,
  staffId = null,
  result,
  reason = null,
  verificationMethod = null,
  metadata = null
}) {
  try {
    await db.prepare(`
      INSERT INTO collection_audit_logs (
        id, ticket_id, order_id, business_type, vendor_id, staff_id,
        result, reason, verification_method, metadata, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      `cal_${crypto.randomUUID().replace(/-/g, '')}`,
      ticketId,
      orderId,
      businessType || 'printing',
      vendorId || 'unknown',
      staffId,
      result,
      reason,
      verificationMethod,
      metadata ? JSON.stringify(metadata) : null,
      Date.now()
    ).run();
  } catch (err) {
    console.warn('logCollectionAttempt failed:', err?.message);
  }
}

/**
 * Issue a collection ticket for a verified/paid order. Idempotent per (order_id, business_type).
 * Returns { ticket, qrToken, manualCode }.
 */
export async function issueCollectionTicket(db, {
  orderId,
  orderPublicId = null,
  businessType,
  vendorId,
  studentId,
  expiresAt = null
}) {
  await ensureTicketTables(db);
  const now = Date.now();

  const existing = await db.prepare(`
    SELECT id, order_id, order_public_id, business_type, vendor_id, student_id, manual_code, status, redeemed_at
    FROM collection_tickets
    WHERE order_id = ? AND business_type = ?
    LIMIT 1
  `).bind(orderId, businessType).first().catch(() => null);

  if (existing) {
    return { ticket: existing, qrToken: null, manualCode: existing.manual_code };
  }

  const qrToken = generateCsprngToken();
  const tokenHash = await sha256Hex(qrToken);
  const manualCode = generateManualCode();
  const id = `tkt_${crypto.randomUUID().replace(/-/g, '')}`;

  await db.prepare(`
    INSERT INTO collection_tickets (
      id, order_id, order_public_id, business_type, vendor_id, student_id,
      token_hash, manual_code, status, expires_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
  `).bind(
    id, orderId, orderPublicId, businessType, vendorId, studentId,
    tokenHash, manualCode, expiresAt, now, now
  ).run();

  return {
    ticket: {
      id,
      order_id: orderId,
      order_public_id: orderPublicId,
      business_type: businessType,
      vendor_id: vendorId,
      student_id: studentId,
      manual_code: manualCode,
      status: 'active',
      redeemed_at: null
    },
    qrToken,
    manualCode
  };
}

/**
 * Atomically verify and redeem a collection ticket by QR token or manual code.
 * Enforces: rate limiting on failed manual attempts, vendor ownership, payment status, and one-time redemption.
 */
export async function verifyAndRedeemTicket(db, {
  credential,
  vendorId,
  staffId = null,
  businessType = 'printing',
  isOrderPaidFn = null
}) {
  await ensureTicketTables(db);
  const clean = String(credential || '').trim();
  const isQr = clean.startsWith('btk_');
  const method = isQr ? 'qr' : 'manual';

  if (!clean) {
    return { ok: false, code: 'INVALID_TICKET', message: 'INVALID OR UNRECOGNISED TICKET', status: 400 };
  }

  // Rate limit failed manual attempts: max 10 failures per vendor in last 5 minutes
  if (!isQr) {
    const fiveMinAgo = Date.now() - 5 * 60 * 1000;
    const recentFails = await db.prepare(`
      SELECT COUNT(*) as cnt FROM collection_audit_logs
      WHERE vendor_id = ? AND verification_method = 'manual' AND result != 'COLLECTION_SUCCESSFUL' AND created_at > ?
    `).bind(vendorId, fiveMinAgo).first().catch(() => ({ cnt: 0 }));

    if ((recentFails?.cnt || 0) >= 10) {
      await logCollectionAttempt(db, {
        businessType, vendorId, staffId, result: 'RATE_LIMITED',
        reason: 'Too many failed manual verification attempts', verificationMethod: method
      });
      return { ok: false, code: 'RATE_LIMITED', message: 'Too many failed attempts. Please wait 5 minutes.', status: 429 };
    }
  }

  let ticket = null;
  if (isQr) {
    const tokenHash = await sha256Hex(clean);
    ticket = await db.prepare(`SELECT * FROM collection_tickets WHERE token_hash = ? LIMIT 1`).bind(tokenHash).first();
  } else {
    ticket = await db.prepare(`
      SELECT * FROM collection_tickets
      WHERE manual_code = ? AND vendor_id = ? AND business_type = ?
      ORDER BY created_at DESC LIMIT 1
    `).bind(clean.toUpperCase(), vendorId, businessType).first();
  }

  if (!ticket) {
    await logCollectionAttempt(db, {
      businessType, vendorId, staffId, result: 'INVALID_TICKET',
      reason: 'Ticket not found', verificationMethod: method
    });
    return { ok: false, code: 'INVALID_TICKET', message: 'INVALID OR UNRECOGNISED TICKET', status: 404 };
  }

  if (ticket.vendor_id !== vendorId || ticket.business_type !== businessType) {
    await logCollectionAttempt(db, {
      ticketId: ticket.id, orderId: ticket.order_id, businessType, vendorId, staffId,
      result: 'WRONG_VENDOR', reason: 'Ticket belongs to another vendor/category', verificationMethod: method
    });
    return { ok: false, code: 'WRONG_VENDOR', message: 'WRONG VENDOR — DO NOT RELEASE', status: 403 };
  }

  if (ticket.status === 'redeemed') {
    await logCollectionAttempt(db, {
      ticketId: ticket.id, orderId: ticket.order_id, businessType, vendorId, staffId,
      result: 'ALREADY_COLLECTED', reason: 'Duplicate redemption attempt', verificationMethod: method
    });
    return { ok: false, code: 'ALREADY_COLLECTED', message: 'ALREADY COLLECTED', status: 409, ticket };
  }

  if (ticket.status !== 'active' || (ticket.expires_at && ticket.expires_at < Date.now())) {
    await logCollectionAttempt(db, {
      ticketId: ticket.id, orderId: ticket.order_id, businessType, vendorId, staffId,
      result: 'INVALID_TICKET', reason: `Ticket status is ${ticket.status}`, verificationMethod: method
    });
    return { ok: false, code: 'INVALID_TICKET', message: 'INVALID OR EXPIRED TICKET', status: 400 };
  }

  if (typeof isOrderPaidFn === 'function') {
    const paid = await isOrderPaidFn(ticket.order_id);
    if (!paid) {
      await logCollectionAttempt(db, {
        ticketId: ticket.id, orderId: ticket.order_id, businessType, vendorId, staffId,
        result: 'PAYMENT_NOT_VERIFIED', reason: 'Order payment not verified', verificationMethod: method
      });
      return { ok: false, code: 'PAYMENT_NOT_VERIFIED', message: 'PAYMENT NOT VERIFIED — DO NOT RELEASE', status: 402 };
    }
  }

  // Atomic one-time redemption
  const now = Date.now();
  const updateRes = await db.prepare(`
    UPDATE collection_tickets
    SET status = 'redeemed', redeemed_at = ?, redeemed_by_vendor_id = ?, redeemed_by_staff_id = ?,
        verification_method = ?, updated_at = ?
    WHERE id = ? AND status = 'active'
  `).bind(now, vendorId, staffId, method, now, ticket.id).run();

  if (!updateRes?.meta?.changes) {
    await logCollectionAttempt(db, {
      ticketId: ticket.id, orderId: ticket.order_id, businessType, vendorId, staffId,
      result: 'ALREADY_COLLECTED', reason: 'Concurrent redemption race prevented', verificationMethod: method
    });
    return { ok: false, code: 'ALREADY_COLLECTED', message: 'ALREADY COLLECTED', status: 409 };
  }

  await logCollectionAttempt(db, {
    ticketId: ticket.id, orderId: ticket.order_id, businessType, vendorId, staffId,
    result: 'COLLECTION_SUCCESSFUL', reason: 'Ticket redeemed atomically', verificationMethod: method
  });

  return {
    ok: true,
    code: 'COLLECTION_SUCCESSFUL',
    message: 'COLLECTION SUCCESSFUL',
    ticket: { ...ticket, status: 'redeemed', redeemed_at: now }
  };
}
