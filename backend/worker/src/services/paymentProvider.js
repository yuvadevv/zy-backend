// paymentProvider.js

/**
 * Constant-time string comparison to prevent timing attacks on cryptographic signatures
 */
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

// ---- Separate Razorpay account for FOOD (keys saved by the owner in the admin panel) ----
async function cryptoKey(env) {
  const secret = env.SETTINGS_ENCRYPTION_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.JWT_SECRET || '';
  if (!secret) throw new Error('No server secret available to protect payment keys');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`blintzy-pay-accounts:${secret}`));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function encryptSecret(env, text) {
  if (!text) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(env), new TextEncoder().encode(text)));
  return `${b64(iv)}.${b64(ct)}`;
}
export async function decryptSecret(env, blob) {
  if (!blob) return '';
  const [iv, ct] = String(blob).split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await cryptoKey(env), unb64(ct));
  return new TextDecoder().decode(pt);
}
export async function ensurePaymentAccountsTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS payment_accounts (
    account TEXT PRIMARY KEY, key_id TEXT, key_secret_enc TEXT, webhook_secret_enc TEXT,
    enabled INTEGER DEFAULT 1, updated_by TEXT, updated_at INTEGER)`).run();
}
export async function getPaymentAccountRow(db, account = 'food') {
  try { await ensurePaymentAccountsTable(db); return await db.prepare('SELECT * FROM payment_accounts WHERE account = ?').bind(account).first(); }
  catch { return null; }
}
/** Env copy whose Razorpay keys are the food account's, when the owner has saved and enabled them. Falls back to the main keys. */
export async function foodPaymentEnv(env) {
  const row = await getPaymentAccountRow(env.DB, 'food');
  if (!row || !row.enabled || !row.key_id || !row.key_secret_enc) return env;
  try {
    return { ...env, RAZORPAY_KEY_ID: row.key_id, RAZORPAY_KEY_SECRET: await decryptSecret(env, row.key_secret_enc),
      RAZORPAY_WEBHOOK_SECRET: row.webhook_secret_enc ? await decryptSecret(env, row.webhook_secret_enc) : env.RAZORPAY_WEBHOOK_SECRET };
  } catch (e) { console.error('Food payment keys could not be read, using main keys:', e.message); return env; }
}
export async function foodPaymentProvider(env) { return new PaymentProvider(await foodPaymentEnv(env)); }

export class PaymentProvider {
  constructor(env) {
    this.env = env;
  }
  
  async getGatewaySettings() {
    const raw = await this.env.DB.prepare(
      `SELECT setting_value FROM platform_settings WHERE setting_key = 'payment_gateway'`
    ).first();
    let config = { provider: 'razorpay', environment: 'test', enabled: false };
    if (raw && raw.setting_value) {
      try {
        config = { ...config, ...JSON.parse(raw.setting_value) };
      } catch(e) {}
    }
    return config;
  }

  async getStatus() {
    const config = await this.getGatewaySettings();
    const keyId = this.env.RAZORPAY_KEY_ID;
    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    const webhookSecret = this.env.RAZORPAY_WEBHOOK_SECRET;

    return {
      provider: config.provider,
      environment: config.environment,
      enabled: config.enabled,
      configured: !!(keyId && keySecret),
      keyIdConfigured: !!keyId,
      keySecretConfigured: !!keySecret,
      webhookConfigured: !!webhookSecret,
      lastVerifiedAt: null // We could store this in platform_settings if needed
    };
  }
  
  async testConnection() {
    const keyId = this.env.RAZORPAY_KEY_ID;
    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      return { success: false, code: 'NOT_CONFIGURED' };
    }
    
    try {
      const basicAuth = btoa(`${keyId}:${keySecret}`);
      const res = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'GET',
        headers: {
          'Authorization': `Basic ${basicAuth}`
        }
      });
      
      if (res.ok) {
        return { success: true, code: 'CONNECTED' };
      } else {
        return { success: false, code: 'CONNECTION_FAILED' };
      }
    } catch(err) {
      return { success: false, code: 'CONNECTION_FAILED', message: err.message };
    }
  }

  async createOrder(amount, currency, receiptId) {
    const keyId = this.env.RAZORPAY_KEY_ID;
    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    
    if (!keyId || !keySecret) {
      throw new Error("Razorpay credentials not configured");
    }

    const basicAuth = btoa(`${keyId}:${keySecret}`);
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${basicAuth}`
      },
      body: JSON.stringify({
        amount: Math.round(amount * 100), // Razorpay expects paise
        currency: currency,
        receipt: receiptId,
        payment_capture: 1
      })
    });
    
    if (!res.ok) {
      const errorText = await res.text();
      console.error("Razorpay order creation failed:", errorText);
      throw new Error("Failed to create provider order");
    }
    
    const data = await res.json();
    return {
      id: data.id,
      amount: amount,
      currency: currency
    };
  }

  /** Payments Razorpay holds for one gateway order (used to settle orders whose browser never reported the payment). */
  async fetchOrderPayments(orderId) {
    const keyId = this.env.RAZORPAY_KEY_ID;
    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) throw new Error('Razorpay credentials not configured');
    const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, { headers: { Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}` } });
    if (!res.ok) throw new Error(`Razorpay lookup failed (${res.status})`);
    const data = await res.json();
    return Array.isArray(data?.items) ? data.items : [];
  }

  async verifySignature(orderId, paymentId, signature) {
    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) {
      throw new Error("Razorpay credentials not configured");
    }
    
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(keySecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    
    const data = encoder.encode(orderId + "|" + paymentId);
    const signatureBuffer = await crypto.subtle.sign('HMAC', key, data);
    
    const hashArray = Array.from(new Uint8Array(signatureBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    
    return timingSafeEqual(hashHex, signature);
  }
  
  async verifyWebhookSignature(rawBody, signature) {
    const webhookSecret = this.env.RAZORPAY_WEBHOOK_SECRET;
    if (!webhookSecret) {
      throw new Error("Webhook secret not configured");
    }
    
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(webhookSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    
    const signatureBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
    
    const hashArray = Array.from(new Uint8Array(signatureBuffer));
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    
    return timingSafeEqual(hashHex, signature);
  }
  
  async refundPayment(paymentId, amount, receipt) {
    const keyId = this.env.RAZORPAY_KEY_ID;
    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    
    if (!keyId || !keySecret) {
      throw new Error("Razorpay credentials not configured");
    }

    const basicAuth = btoa(`${keyId}:${keySecret}`);
    const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${basicAuth}`
      },
      body: JSON.stringify({
        amount: Math.round(amount * 100), // Razorpay expects paise
        receipt: receipt
      })
    });
    
    if (!res.ok) {
      const errorText = await res.text();
      console.error("Razorpay refund creation failed:", errorText);
      throw new Error("Failed to process refund with provider");
    }
    
    const data = await res.json();
    return data;
  }
}
