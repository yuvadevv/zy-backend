import { successResponse, errorResponse } from '../../utils/response.js';
import { PaymentProvider, encryptSecret, getPaymentAccountRow, ensurePaymentAccountsTable, foodPaymentEnv } from '../../services/paymentProvider.js';

const mask = (id) => (id ? `${id.slice(0, 9)}••••${id.slice(-3)}` : null);

function view(row, env) {
  const own = !!(row && row.key_id && row.key_secret_enc);
  return {
    usingSeparateAccount: own && !!row.enabled,
    keyIdMasked: row?.key_id ? mask(row.key_id) : null,
    mode: row?.key_id ? (row.key_id.startsWith('rzp_live_') ? 'live' : 'test') : null,
    secretSaved: !!row?.key_secret_enc,
    webhookSecretSaved: !!row?.webhook_secret_enc,
    enabled: !!row?.enabled,
    updatedAt: row?.updated_at || null,
    fallbackConfigured: !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
    webhookUrlPath: '/api/payments/webhook',
  };
}

export async function handleGetFoodPaymentAccount(request, env) {
  return successResponse(view(await getPaymentAccountRow(env.DB, 'food'), env));
}

export async function handlePutFoodPaymentAccount(request, env, context) {
  try {
    const b = await request.json().catch(() => ({}));
    await ensurePaymentAccountsTable(env.DB);
    const cur = await getPaymentAccountRow(env.DB, 'food');
    const keyId = String(b.keyId ?? cur?.key_id ?? '').trim();
    if (!/^rzp_(test|live)_[A-Za-z0-9]{8,}$/.test(keyId)) return errorResponse('BAD_REQUEST', 'Key ID must look like rzp_test_xxxx or rzp_live_xxxx', 400);
    const secretIn = String(b.keySecret || '').trim();
    if (!secretIn && !cur?.key_secret_enc) return errorResponse('BAD_REQUEST', 'Enter the Key Secret', 400);
    if (secretIn && secretIn.length < 12) return errorResponse('BAD_REQUEST', 'Key Secret looks too short', 400);
    const webIn = String(b.webhookSecret || '').trim();
    let secretEnc, webEnc;
    try {
      secretEnc = secretIn ? await encryptSecret(env, secretIn) : cur.key_secret_enc;
      webEnc = webIn ? await encryptSecret(env, webIn) : (cur?.webhook_secret_enc || null);
    } catch (e) { return errorResponse('SERVER_ERROR', 'Server cannot protect keys right now (missing server secret)', 500); }
    const enabled = b.enabled === false ? 0 : 1;
    await env.DB.prepare(`INSERT INTO payment_accounts (account, key_id, key_secret_enc, webhook_secret_enc, enabled, updated_by, updated_at)
      VALUES ('food', ?, ?, ?, ?, ?, ?) ON CONFLICT(account) DO UPDATE SET key_id=excluded.key_id, key_secret_enc=excluded.key_secret_enc,
      webhook_secret_enc=excluded.webhook_secret_enc, enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .bind(keyId, secretEnc, webEnc, enabled, context.admin?.id || 'admin', Date.now()).run();
    try {
      await env.DB.prepare(`INSERT INTO audit_logs (id, actor_id, actor_role, action, entity_type, entity_id, before_value, after_value, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, context.admin?.id || 'admin', 'ADMIN', 'updated', 'food_payment_account', 'food',
          JSON.stringify({ keyId: cur?.key_id ? mask(cur.key_id) : null }), JSON.stringify({ keyId: mask(keyId), enabled: !!enabled }), Date.now()).run();
    } catch { /* audit is best effort */ }
    return successResponse(view(await getPaymentAccountRow(env.DB, 'food'), env));
  } catch (err) {
    console.error('food payment account save error:', err);
    return errorResponse('SERVER_ERROR', 'Could not save the keys', 500);
  }
}

export async function handleTestFoodPaymentAccount(request, env) {
  const r = await new PaymentProvider(await foodPaymentEnv(env)).testConnection();
  return successResponse(r);
}

export async function handleDeleteFoodPaymentAccount(request, env) {
  await ensurePaymentAccountsTable(env.DB);
  await env.DB.prepare("DELETE FROM payment_accounts WHERE account = 'food'").run();
  return successResponse(view(null, env));
}
