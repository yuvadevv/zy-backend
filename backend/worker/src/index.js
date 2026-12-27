import { Router } from './core/Router.js';
import { handleSwaggerHtml, handleOpenApiJson } from './docs/swagger.js';
import { authRouter } from './routes/auth.routes.js';
import { publicRouter } from './routes/public.routes.js';
import { studentsRouter } from './routes/students.routes.js';
import { ordersRouter } from './routes/orders.routes.js';
import { documentsRouter } from './routes/documents.routes.js';
import { manualsRouter } from './routes/manuals.routes.js';
import { paymentsRouter } from './routes/payments.routes.js';
import { kreyaRouter, kreyaAdminRouter } from './routes/kreya.routes.js';
import { kreya27Router } from './routes/kreya27.routes.js';
import { adminRouter } from './routes/admin.routes.js';
import { vendorRouter } from './routes/vendor.routes.js';
import { refundsRouter } from './routes/refunds.routes.js';
import { notificationsRouter } from './routes/notifications.routes.js';
import { customFilesRouter } from './routes/custom_files.routes.js';
import { referralsRouter } from './routes/referrals.routes.js';
import { coinsRouter } from './routes/coins.routes.js';
import { foodRouter } from './routes/food.routes.js';
import { ensureFoodTables } from './routes/food.js';
import { errorResponse } from './utils/response.js';

// Initialize Root Application Router
const app = new Router();

// Documentation (OpenAPI 3.0 & Swagger UI)
app.get('/', (req) => Response.redirect(new URL('/docs', req.url).toString(), 302));
app.get('/docs', handleSwaggerHtml);
app.get('/api/docs', handleSwaggerHtml);
app.get('/api/docs/openapi.json', handleOpenApiJson);

// Vercel Cron entry point (Vercel sends "Authorization: Bearer $CRON_SECRET"). Fails closed if CRON_SECRET is unset.
app.get('/api/internal/cron', async (request, env) => {
  const secret = env.CRON_SECRET;
  if (!secret || request.headers.get('Authorization') !== `Bearer ${secret}`) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }
  const { expireStalePendingFoodOrders } = await import('./services/foodPaymentService.js');
  const r = await expireStalePendingFoodOrders(env.DB, { limit: 200 });
  let campaigns = { due: 0, sent: 0 };
  try { campaigns = await (await import('./routes/pushNotifications.js')).dispatchDueCampaigns(env); } catch (e) { console.error('campaign cron failed:', e?.message); }
  return new Response(JSON.stringify({ success: true, ...r, campaigns }), { headers: { 'Content-Type': 'application/json' } });
});

// Sub-router mount points
app.use('/api/auth', authRouter);
app.use('/api', publicRouter);
app.use('/api/students', studentsRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/manuals', manualsRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/kreya', kreyaRouter);
app.use('/api/kreya27', kreya27Router);
app.use('/api/admin/kreya', kreyaAdminRouter);
app.use('/api/admin', adminRouter);
app.use('/api/vendor', vendorRouter);
app.use('/api/refunds', refundsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/custom-files', customFilesRouter);
app.use('/api/referrals', referralsRouter);
app.use('/api/coins', coinsRouter);
app.use('/api/food', foodRouter);

let isInitialized = false;
let initPromise = null;

const ensureDefaultBanners = async (env) => {
  if (isInitialized) return;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const check = await env.DB.prepare("SELECT setting_value FROM platform_settings WHERE setting_key = 'default_banners_created'").first();
        if (!check) {
          const now = Date.now();
          const banners = [
            { id: 'default_banner_1', title: 'Hall Tickets Released', msg: 'Download & Print Today.', cta: 'Get Tickets', url: '/app/services/hall-tickets', icon: 'ticket', theme: 'purple', p: 1 },
            { id: 'default_banner_2', title: 'Semester Manuals Updated', msg: 'All branches available.', cta: 'Browse Manuals', url: '/app/services/manuals', icon: 'book', theme: 'green', p: 2 },
            { id: 'default_banner_3', title: 'Assignments Ready', msg: 'Upload in seconds.', cta: 'Upload Now', url: '/app/services/upload', icon: 'document', theme: 'blue', p: 3 },
            { id: 'default_banner_4', title: 'Print Before 8 PM', msg: 'Get delivery tomorrow.', cta: 'Print Now', url: '/app/services/upload', icon: 'clock', theme: 'orange', p: 4 }
          ];

          const statements = banners.map(b => {
            const meta = JSON.stringify({ message: b.msg, cta_label: b.cta, theme: b.theme, icon: b.icon, cta_url: b.url, image_url: '' });
            return env.DB.prepare("INSERT OR IGNORE INTO website_content (id, content_type, title, metadata, priority, status, created_at, updated_at) VALUES (?, 'banner', ?, ?, ?, 'active', ?, ?)")
              .bind(b.id, b.title, meta, b.p, now, now);
          });
          
          statements.push(env.DB.prepare("INSERT OR IGNORE INTO platform_settings (setting_key, setting_value, updated_at) VALUES ('default_banners_created', 'true', ?)").bind(now));

          await env.DB.batch(statements);
        }
        isInitialized = true;
      } catch (e) {
        console.error("Failed to initialize default banners:", e);
        initPromise = null;
      }

      try {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS student_referral_codes (
            student_id TEXT PRIMARY KEY,
            referral_code TEXT UNIQUE NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_student_ref_code ON student_referral_codes(referral_code)`).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS referrals (
            id TEXT PRIMARY KEY,
            referrer_id TEXT NOT NULL,
            referred_id TEXT UNIQUE NOT NULL,
            referral_code TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('pending', 'qualified', 'reversed')) DEFAULT 'pending',
            qualifying_order_id TEXT,
            qualified_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            FOREIGN KEY (referrer_id) REFERENCES students(id),
            FOREIGN KEY (referred_id) REFERENCES students(id),
            FOREIGN KEY (qualifying_order_id) REFERENCES orders(internal_id),
            CHECK(referrer_id != referred_id)
          )
        `).run();
        await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_referrals_referrer_status ON referrals(referrer_id, status)`).run();
        await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_referrals_referred ON referrals(referred_id)`).run();
        await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_referrals_qualifying_order ON referrals(qualifying_order_id)`).run();
      } catch (err) {
        console.error("Failed to initialize referral tables:", err);
      }

      try {
        await ensureFoodTables(env.DB);
      } catch (err) {
        console.error("Failed to initialize food tables:", err);
      }
    })();
  }
  await initPromise;
};

import { applyCors } from './config/cors.js';
import { hit, limitFor } from './utils/rateLimit.js';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin');
    if (request.method === 'OPTIONS') {
      const preflight = new Headers({
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Cookie, X-Vendor-ID, X-Device-Id',
        'Access-Control-Max-Age': '86400',
      });
      applyCors(preflight, origin, env);
      return new Response(null, { headers: preflight });
    }

    // Flood / brute-force guard (per account when signed in, per IP otherwise)
    const pathname = new URL(request.url).pathname;
    const lim = limitFor(request, pathname);
    if (lim) {
      const r = hit(lim.key, lim.limit, lim.windowMs);
      if (!r.ok) {
        const h = new Headers({ 'Content-Type': 'application/json', 'Retry-After': String(r.retryAfter) });
        applyCors(h, origin, env);
        return new Response(JSON.stringify({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down and try again in a moment.' } }), { status: 429, headers: h });
      }
    }

    // API docs reveal every route: only on a developer machine
    if (env.ENVIRONMENT !== 'development' && (pathname === '/' || pathname === '/docs' || pathname.startsWith('/api/docs'))) {
      return new Response(JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'Not found' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }

    // 2. Ensure initial defaults (skipped in pre-migrated staging to avoid ~100 cold-start D1 REST queries)
    if (env.BLINTZY_ENV === 'staging') {
      if (!initPromise) {
        initPromise = Promise.resolve();
        console.log('[STAGING] Skipping ensureDefaultBanners on cold start (database pre-migrated).');
      }
    } else {
      // One-time DB bootstrap (tables / default banners) is idempotent and the tables already exist in a migrated DB, so it must
      // never hold up the first request of a cold start (it cost ~7s of white splash screen after idle).
      ensureDefaultBanners(env).catch((e) => console.error('Background init failed:', e));
    }

    // 3. Route dispatch
    let response;
    try {
      response = await app.handle(request, env, ctx);
      if (!response) {
        response = errorResponse('NOT_FOUND', `Route not found: ${request.method} ${new URL(request.url).pathname}`, 404);
      }
    } catch (err) {
      console.error('Unhandled Worker Error:', err);
      response = errorResponse('INTERNAL_ERROR', env.ENVIRONMENT === 'development' ? (err.message || 'Internal server error') : 'Internal server error', 500);
    }

    // 4. Inject CORS headers on final response
    const corsHeaders = new Headers(response.headers);
    corsHeaders.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    corsHeaders.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Cookie, X-Vendor-ID, X-Device-Id');
    applyCors(corsHeaders, origin, env);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!corsHeaders.has(k)) corsHeaders.set(k, v);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: corsHeaders,
    });
  },

  async scheduled(event, env, ctx) {
    console.log('Cron trigger executed at', new Date().toISOString());
    const now = Date.now();

    // Free stock held by food orders whose online payment was never completed
    try {
      const { expireStalePendingFoodOrders } = await import('./services/foodPaymentService.js');
      const r = await expireStalePendingFoodOrders(env.DB, { limit: 200 });
      if (r.expired) console.log(`Expired ${r.expired} unpaid food orders.`);
    } catch (e) {
      console.error('Food order expiry sweep failed:', e?.message);
    }

    // Send scheduled broadcast campaigns whose time has arrived
    try {
      const { dispatchDueCampaigns } = await import('./routes/pushNotifications.js');
      const r = await dispatchDueCampaigns(env);
      if (r.sent) console.log(`Sent ${r.sent} scheduled campaigns.`);
    } catch (e) {
      console.error('Scheduled campaign dispatch failed:', e?.message);
    }

    try {
      const { results } = await env.DB.prepare(
        `SELECT id, r2_object_key FROM documents 
         WHERE expires_at <= ? AND deleted_at IS NULL
         LIMIT 100`
      )
        .bind(now)
        .all();

      console.log(`Found ${results?.length || 0} expired documents to clean up.`);

      for (const doc of results || []) {
        try {
          await env.DOCUMENTS.delete(doc.r2_object_key);
          await env.DB.prepare(`UPDATE documents SET deleted_at = ? WHERE id = ?`)
            .bind(now, doc.id)
            .run();
          console.log(`Successfully cleaned up document ${doc.id}`);
        } catch (e) {
          console.error(`Failed to clean up document ${doc.id}`, e);
        }
      }

      // Clean up temporary custom files (e.g. older than 24 hours)
      const twentyFourHoursAgo = now - 24 * 60 * 60 * 1000;
      const { results: customFilesResults } = await env.DB.prepare(
        `SELECT id, r2_bucket, r2_object_key FROM custom_files 
         WHERE is_temporary = 1 AND created_at <= ? AND is_deleted = 0
         LIMIT 100`
      ).bind(twentyFourHoursAgo).all();

      for (const cf of customFilesResults || []) {
        try {
          if (env.CUSTOM_UPLOADS && cf.r2_object_key) {
            await env.CUSTOM_UPLOADS.delete(cf.r2_object_key).catch(() => {});
          }
          await env.DB.prepare(`UPDATE custom_files SET is_deleted = 1, upload_status = 'DELETED', deleted_at = ? WHERE id = ?`)
            .bind(now, cf.id)
            .run();
          console.log(`Successfully cleaned up custom_file ${cf.id}`);
        } catch (e) {
          console.error(`Failed to clean up custom_file ${cf.id}`, e);
        }
      }

    } catch (e) {
      console.error('Failed to query expired documents:', e);
    }
  }
};
