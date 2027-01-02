import { errorResponse, successResponse } from '../utils/response.js';
import { invalidateCachePrefix } from '../utils/cache.js';
import { 
  validateAndPriceFoodOrder, 
  validateAndPriceFoodMultiOrder,
  FOOD_VENDORS, 
  seedInitialMenuItems, 
  getFoodImageFallback, 
  ITEM_IMAGE_MAP 
} from '../config/foodMenu.js';
import { getStudentByUserId, verifyStudentAcademicProfile } from '../services/studentService.js';
import { ensureMoneySchema, getPlatformFee } from '../services/foodMoneyService.js';
import { PaymentProvider, foodPaymentEnv } from '../services/paymentProvider.js';
import { sendTransactionalPushToStudent } from './pushNotifications.js';
import { sendUnifiedNotification } from '../services/notificationService.js';
import { notifyStaffOfNewOrders } from '../services/staffPushService.js';
import { evaluateCoupon, redeemCoupon, releaseCoupon, listPublicCoupons } from '../services/foodCouponService.js';
import { resolvePickupSelection, listSlotOptions } from '../services/foodPickupSlots.js';
import { issueCollectionTicket } from '../services/ticketService.js';
import { isOpenNow } from '../config/foodHours.js';
import { getCoinSettings, getCoinBalance, computeCoinRedemption, debitCoins, creditCoins, ensureCoinSchema, refundCoinsForOrder } from '../services/coinService.js';
import { settleFoodPayment, cancelFailedPaymentForStudent, FOOD_PAYMENT_EXPIRY_MS, expireStalePendingFoodOrders, cancelFoodOrderByStudent, reconcileFoodPayments } from '../services/foodPaymentService.js';

let foodTablesInitialized = false;
let foodTablesInitPromise = null;

// High-performance in-memory catalogue cache for peak lunch/dinner traffic bursts
const productsCache = new Map();
const PRODUCTS_CACHE_TTL = 2000; // 2 seconds per server instance (admin changes also clear it instantly)
let productsCacheGeneration = 0; // bumped on every invalidate so a reader that started before an edit can never re-cache old data

/** product_id -> { avg, count } built from student ratings of orders that contained the item */
/** Which counters a request is about: campus counters (default), fest stalls ('kreya27') or both ('all'). */
export function parseFoodScope(url) {
  const raw = (url.searchParams.get('scope') || '').toLowerCase();
  return raw === 'kreya27' || raw === 'all' ? raw : 'campus';
}
export function foodScopeSql(scope, alias = 'v') {
  if (scope === 'kreya27') return `${alias}.event_scope = 'kreya27'`;
  if (scope === 'all') return '1=1';
  return `(${alias}.event_scope IS NULL OR ${alias}.event_scope = '')`;
}

export async function getItemRatingMap(db) {
  const map = {};
  try {
    const rr = await db.prepare(`
      SELECT oi.product_id AS pid, ROUND(AVG(r.rating), 1) AS avg, COUNT(DISTINCT r.id) AS n
      FROM food_order_ratings r JOIN food_order_items oi ON oi.order_id = r.order_id
      GROUP BY oi.product_id
    `).all();
    for (const x of rr.results || []) map[x.pid] = { avg: x.avg, count: x.n };
  } catch { /* ratings table not created yet */ }
  return map;
}

let menuSortColumnReady = false;
/** food_menu_items.sort_order = the owner's chosen display position (1 = first). NULL = not pinned. */
import { isKreyaLocked } from '../services/kreya27Service.js';
import { ensurePreorderColumn, getPricingWindow, priceInfo, priceNow, pricePhase, parsePreorderPrice } from '../services/foodPricingService.js';
import { ensureComboColumn, attachComboInfo, findUnservableCombo, parseComboItems } from '../services/foodComboService.js';
export async function ensureMenuSortColumn(db) {
  if (menuSortColumnReady) return;
  const cols = await db.prepare('PRAGMA table_info(food_menu_items)').all();
  if (!(cols.results || []).some((c) => c.name === 'sort_order')) {
    await db.prepare('ALTER TABLE food_menu_items ADD COLUMN sort_order INTEGER').run().catch(() => {});
  }
  menuSortColumnReady = true;
}

/** Units sold per dish over the last 30 days (paid, not cancelled). */
export async function getDishSalesMap(db, days = 30) {
  const since = Date.now() - days * 86400000;
  const rows = await db.prepare(`
    SELECT i.product_id AS id, SUM(i.quantity) AS sold
    FROM food_order_items i JOIN food_orders o ON o.id = i.order_id
    WHERE o.created_at >= ? AND o.order_status NOT IN ('cancelled','rejected','expired','payment_pending')
    GROUP BY i.product_id
  `).bind(since).all();
  const map = {};
  for (const r of rows.results || []) map[r.id] = Number(r.sold) || 0;
  return map;
}

export function invalidateFoodProductsCache() {
  productsCacheGeneration++;
  productsCache.clear();
  invalidateCachePrefix('food:'); // route-level response caches (menu, shops, categories)
}

export async function ensureFoodTables(db) {
  if (foodTablesInitialized) return;
  if (foodTablesInitPromise) return foodTablesInitPromise;

  foodTablesInitPromise = (async () => {
    try {
      const probe = await db.prepare("SELECT COUNT(*) as count FROM food_menu_items").first();
      if (probe !== undefined && probe !== null) {
        await ensureVendorPlatformTables(db);
        await ensurePreorderColumn(db);
        foodTablesInitialized = true;
        await seedInitialMenuItems(db);
        return;
      }
    } catch {
      // Tables don't exist yet, proceed with creation below
    }
  try {
    // 1. Food Orders Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_orders (
        id TEXT PRIMARY KEY,
        order_number TEXT UNIQUE NOT NULL,
        token_number TEXT NOT NULL,
        student_id TEXT NOT NULL,
        student_name TEXT,
        student_phone TEXT,
        vendor_id TEXT NOT NULL,
        vendor_name TEXT NOT NULL,
        counter_location TEXT NOT NULL,
        payment_method TEXT NOT NULL,
        payment_status TEXT NOT NULL,
        order_status TEXT NOT NULL,
        subtotal REAL NOT NULL,
        discount REAL NOT NULL DEFAULT 0,
        grand_total REAL NOT NULL,
        pickup_otp TEXT NOT NULL,
        pickup_qr_secret TEXT UNIQUE NOT NULL,
        idempotency_key TEXT UNIQUE,
        razorpay_order_id TEXT,
        razorpay_payment_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        collected_at INTEGER
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_orders_student ON food_orders(student_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_orders_number ON food_orders(order_number)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_orders_vendor ON food_orders(vendor_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_orders_qr ON food_orders(pickup_qr_secret)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_orders_otp ON food_orders(pickup_otp)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_orders_idemp ON food_orders(idempotency_key)`).run();

    // 1b. Food Parent Checkouts Table (Unified Multi-Counter Sessions)
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_checkouts (
        id TEXT PRIMARY KEY,
        checkout_number TEXT UNIQUE NOT NULL,
        student_id TEXT NOT NULL,
        student_name TEXT,
        student_phone TEXT,
        payment_method TEXT NOT NULL,
        payment_status TEXT NOT NULL,
        subtotal REAL NOT NULL,
        grand_total REAL NOT NULL,
        idempotency_key TEXT UNIQUE,
        razorpay_order_id TEXT,
        razorpay_payment_id TEXT,
        order_count INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_checkouts_student ON food_checkouts(student_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_checkouts_number ON food_checkouts(checkout_number)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_checkouts_idemp ON food_checkouts(idempotency_key)`).run();

    // Migration columns for multi-counter orders
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN checkout_id TEXT").run(); } catch {}
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN checkout_number TEXT").run(); } catch {}
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN cancelled_reason TEXT").run(); } catch {}
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN cancelled_at INTEGER").run(); } catch {}
    try { await db.prepare("CREATE INDEX IF NOT EXISTS idx_food_orders_checkout ON food_orders(checkout_id)").run(); } catch {}

    // 2. Food Order Items Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        category_id TEXT,
        dietary TEXT,
        unit_price REAL NOT NULL,
        quantity INTEGER NOT NULL,
        item_total REAL NOT NULL,
        cooking_notes TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (order_id) REFERENCES food_orders(id) ON DELETE CASCADE
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_order_items_order ON food_order_items(order_id)`).run();

    // 3. Vendor Menu Items Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_menu_items (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        price REAL NOT NULL,
        category_id TEXT NOT NULL,
        dietary TEXT NOT NULL,
        image TEXT,
        is_available INTEGER NOT NULL DEFAULT 1,
        stock INTEGER NOT NULL DEFAULT 50,
        meal_type TEXT DEFAULT 'all_day',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_menu_vendor ON food_menu_items(vendor_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_menu_category ON food_menu_items(category_id)`).run();

    // 4. Inventory Change Logs Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_inventory_logs (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        change_amount INTEGER NOT NULL,
        new_stock INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_inv_vendor ON food_inventory_logs(vendor_id)`).run();

    // 5. Vendor Audit Logs Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_vendor_audit_logs (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        details TEXT,
        created_at INTEGER NOT NULL
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_audit_vendor ON food_vendor_audit_logs(vendor_id)`).run();

    // 6. Food Vendors Master Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_vendors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        counter_location TEXT NOT NULL,
        contact TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        opening_hours TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();

    // No automatic vendor seeding: counters (Chopsticks, PizzaHub, ...) are created by the admin in the Food Hub.
    const now = Date.now();

    // Ensure all onboarding and enterprise columns exist on food_vendors
    const vendorColumns = [
      "ALTER TABLE food_vendors ADD COLUMN vendor_type TEXT DEFAULT 'canteen'",
      "ALTER TABLE food_vendors ADD COLUMN owner_name TEXT",
      "ALTER TABLE food_vendors ADD COLUMN owner_email TEXT",
      "ALTER TABLE food_vendors ADD COLUMN owner_phone TEXT",
      "ALTER TABLE food_vendors ADD COLUMN logo_url TEXT",
      "ALTER TABLE food_vendors ADD COLUMN banner_url TEXT",
      "ALTER TABLE food_vendors ADD COLUMN onboarding_status TEXT DEFAULT 'approved'",
      "ALTER TABLE food_vendors ADD COLUMN onboarding_step INTEGER DEFAULT 10",
      "ALTER TABLE food_vendors ADD COLUMN payment_config TEXT",
      "ALTER TABLE food_vendors ADD COLUMN rejection_reason TEXT",
      "ALTER TABLE food_vendors ADD COLUMN approved_by TEXT",
      "ALTER TABLE food_vendors ADD COLUMN approved_at INTEGER",
      "ALTER TABLE food_vendors ADD COLUMN is_accepting_orders INTEGER DEFAULT 1",
      "ALTER TABLE food_vendors ADD COLUMN announcement TEXT",
      "ALTER TABLE food_vendors ADD COLUMN temporary_closure_reason TEXT",
      "ALTER TABLE food_vendors ADD COLUMN auto_accept_orders INTEGER DEFAULT 0",
      "ALTER TABLE food_vendors ADD COLUMN pickup_tested INTEGER DEFAULT 1",
      "ALTER TABLE food_vendors ADD COLUMN event_scope TEXT",
      "ALTER TABLE food_vendors ADD COLUMN stall_tagline TEXT",
      "ALTER TABLE food_vendors ADD COLUMN stall_cuisine TEXT",
      "ALTER TABLE food_vendors ADD COLUMN stall_sort INTEGER DEFAULT 0",
      "ALTER TABLE food_vendors ADD COLUMN stall_code TEXT"
    ];
    for (const sql of vendorColumns) {
      try { await db.prepare(sql).run(); } catch {}
    }

    // Ensure default vendors have valid types & approved onboarding
    try {
      await db.prepare(`
        UPDATE food_vendors 
        SET vendor_type = 'canteen', onboarding_status = 'approved', onboarding_step = 10,
            owner_name = COALESCE(owner_name, 'Ramesh Kumar'),
            owner_email = COALESCE(owner_email, 'ramesh.canteen@campus.blintzy.com'),
            owner_phone = COALESCE(owner_phone, '+91 98765 43210'),
            pickup_tested = 1,
            payment_config = COALESCE(payment_config, '{"upi_id":"canteen@upi","bank_account":"•••• 4821","ifsc":"HDFC0001248","accepted_methods":["ONLINE_UPI","PAY_AT_COUNTER"]}')
        WHERE id = 'vendor_canteen_stall'
      `).run();
    } catch {}

    // 7. Food Settlements Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_settlements (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        amount REAL NOT NULL,
        order_count INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'settled',
        reference_id TEXT,
        notes TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_settle_vendor ON food_settlements(vendor_id)`).run();

    // 8. Admin Food Audit Logs Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_admin_audit_logs (
        id TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        admin_email TEXT,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        details TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_admin_audit_action ON food_admin_audit_logs(action)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_admin_audit_created ON food_admin_audit_logs(created_at)`).run();

    // 9. Food Order Status History Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_order_status_history (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT NOT NULL,
        actor_type TEXT NOT NULL,
        actor_id TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_status_history_order ON food_order_status_history(order_id)`).run();

    // 10. Food Parent Checkouts Table (Unified Multi-Counter Sessions)
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_checkouts (
        id TEXT PRIMARY KEY,
        checkout_number TEXT UNIQUE NOT NULL,
        student_id TEXT NOT NULL,
        student_name TEXT,
        student_phone TEXT,
        payment_method TEXT NOT NULL,
        payment_status TEXT NOT NULL,
        subtotal REAL NOT NULL,
        grand_total REAL NOT NULL,
        idempotency_key TEXT UNIQUE,
        razorpay_order_id TEXT,
        razorpay_payment_id TEXT,
        order_count INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();

    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_checkouts_student ON food_checkouts(student_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_checkouts_number ON food_checkouts(checkout_number)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_checkouts_idemp ON food_checkouts(idempotency_key)`).run();

    // 11. Food Order Issues Table (Student Help & Support)
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_order_issues (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        order_number TEXT,
        student_id TEXT NOT NULL,
        issue_type TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        resolution_notes TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_issues_order ON food_order_issues(order_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_issues_student ON food_order_issues(student_id)`).run();

    // Migration columns for multi-counter orders
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN checkout_id TEXT").run(); } catch {}
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN checkout_number TEXT").run(); } catch {}
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN cancelled_reason TEXT").run(); } catch {}
    try { await db.prepare("ALTER TABLE food_orders ADD COLUMN cancelled_at INTEGER").run(); } catch {}
    try { await db.prepare("CREATE INDEX IF NOT EXISTS idx_food_orders_checkout ON food_orders(checkout_id)").run(); } catch {}

    // Seed initial menu items if table is empty
    await seedInitialMenuItems(db);

    foodTablesInitialized = true;
  } catch (err) {
    console.error('Failed to initialize food order & vendor tables:', err);
  } finally {
    foodTablesInitPromise = null;
  }
})();

return foodTablesInitPromise;
}

// Helper: Resolve & Validate Vendor Identity (Security Enforced: Context Authoritative)
function resolveVendorId(request, url, body = null, context = null) {
  // 1. Authenticated Vendor Context is strictly authoritative (Prevents BOLA/IDOR header forgery)
  if (context?.vendorId) return context.vendorId;
  if (context?.vendor?.id) return context.vendor.id;

  // 2. Authenticated Admin acting on behalf of a specific vendor
  if (context?.admin) {
    return (
      request.headers.get('X-Vendor-ID') ||
      url?.searchParams?.get('vendorId') ||
      body?.vendorId ||
      FOOD_VENDORS.CANTEEN_STALL.id
    );
  }

  // 3. Unauthenticated/Public Fallback
  return (
    request.headers.get('X-Vendor-ID') ||
    url?.searchParams?.get('vendorId') ||
    body?.vendorId ||
    FOOD_VENDORS.CANTEEN_STALL.id
  );
}

// Generate formatted Food Checkout Number e.g. BLZ-CHK-26-1001
async function generateFoodCheckoutNumber(db) {
  const yearStr = new Date().getFullYear().toString().slice(-2);
  const prefix = `BLZ-CHK-${yearStr}`;

  try {
    const seqResult = await db.prepare(`
      INSERT INTO sequences (prefix_key, last_sequence)
      VALUES (?, 1001)
      ON CONFLICT(prefix_key) DO UPDATE SET last_sequence = last_sequence + 1
      RETURNING last_sequence
    `).bind(prefix).first();

    const seqNum = seqResult?.last_sequence || Math.floor(1001 + Math.random() * 8999);
    return `${prefix}-${seqNum.toString().padStart(4, '0')}`;
  } catch (e) {
    const rand = Math.floor(1001 + Math.random() * 8999);
    return `${prefix}-${rand}`;
  }
}

// Generate formatted Food Order Number e.g. BLZ-FD-26-001
async function generateFoodOrderNumber(db) {
  const yearStr = new Date().getFullYear().toString().slice(-2);
  const prefix = `BLZ-FD-${yearStr}`;

  try {
    const seqResult = await db.prepare(`
      INSERT INTO sequences (prefix_key, last_sequence)
      VALUES (?, 1)
      ON CONFLICT(prefix_key) DO UPDATE SET last_sequence = last_sequence + 1
      RETURNING last_sequence
    `).bind(prefix).first();

    const seqNum = seqResult?.last_sequence || Math.floor(100 + Math.random() * 900);
    return `${prefix}-${seqNum.toString().padStart(3, '0')}`;
  } catch (e) {
    // Collision-safe fallback (never reuse a small random range: order_number is UNIQUE)
    return `${prefix}-${Date.now().toString(36).toUpperCase()}${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  }
}

// Generate short 3-digit counter token e.g. F-108
/**
 * A simple 6-digit pickup code that is unique for ever. It comes from a counter spread over 100000-999999
 * (so codes look random but can never repeat), and any code already used by an older order is skipped.
 */
async function allocatePickupCode(db) {
  for (let i = 0; i < 30; i++) {
    const seed = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 899999);
    const r = await db.prepare(`INSERT INTO sequences (prefix_key, last_sequence) VALUES ('PICKUP-CODE', ?)
      ON CONFLICT(prefix_key) DO UPDATE SET last_sequence = last_sequence + 1 RETURNING last_sequence`).bind(seed).first();
    const n = Number(r?.last_sequence) || seed;
    const code = String(100000 + ((n * 7919) % 900000)); // 7919 shares no factor with 900000, so every counter value gives a different code
    const used = await db.prepare('SELECT 1 AS x FROM food_orders WHERE pickup_otp = ? LIMIT 1').bind(code).first().catch(() => null);
    if (!used) return code;
  }
  return String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
}

async function generateCounterToken(db, vendorId) {
  // Stalls with a stall code (e.g. F-07) get tokens like F07-012, counted per stall per day. Others keep F-103.
  try {
    const day = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    let code = '';
    if (vendorId) {
      const v = await db.prepare('SELECT stall_code FROM food_vendors WHERE id = ?').bind(vendorId).first().catch(() => null);
      code = String(v?.stall_code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 8);
    }
    if (code) {
      const r = await db.prepare(`INSERT INTO sequences (prefix_key, last_sequence) VALUES (?, 1)
        ON CONFLICT(prefix_key) DO UPDATE SET last_sequence = last_sequence + 1 RETURNING last_sequence`).bind(`TOKEN-ST-${day}-${vendorId}`).first();
      return `${code}-${String(r?.last_sequence || 1).padStart(3, '0')}`;
    }
    // Token counter resets at midnight IST (campus local time), not midnight UTC
    const todayPrefix = `TOKEN-FD-${day}`;
    const seqResult = await db.prepare(`
      INSERT INTO sequences (prefix_key, last_sequence)
      VALUES (?, 101)
      ON CONFLICT(prefix_key) DO UPDATE SET last_sequence = last_sequence + 1
      RETURNING last_sequence
    `).bind(todayPrefix).first();

    const num = seqResult?.last_sequence || Math.floor(101 + Math.random() * 899);
    return `F-${num}`;
  } catch (e) {
    return `F-${Math.floor(101 + Math.random() * 899)}`;
  }
}

// Record an action in the vendor audit log
async function logVendorAudit(db, vendorId, action, details) {
  try {
    const logId = `fal_${crypto.randomUUID().replace(/-/g, '')}`;
    await db.prepare(`
      INSERT INTO food_vendor_audit_logs (id, vendor_id, action, details, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).bind(logId, vendorId, action, JSON.stringify(details), Date.now()).run();
  } catch (err) {
    console.error('Audit log write error:', err);
  }
}

// Helper: Record Order Status History
export async function recordFoodOrderStatusHistory(db, orderId, fromStatus, toStatus, actorType, actorId, reason = null) {
  try {
    const id = `fsh_${crypto.randomUUID().replace(/-/g, '')}`;
    await db.prepare(`
      INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, orderId, fromStatus || null, toStatus, actorType, actorId || null, reason || null, Date.now()).run();
  } catch (e) {
    console.error('Failed to log order status history:', e);
  }
}

// ============================================================================
// STUDENT CATALOGUE & ORDER ENDPOINTS
// ============================================================================

/**
 * Public Food Catalogue Products
 * GET /api/food/products
 */
let lastExpirySweep = 0;
export async function handleGetFoodProducts(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = url.searchParams.get('vendorId');
    const categoryId = url.searchParams.get('categoryId');
    const dietary = url.searchParams.get('dietary');
    const search = url.searchParams.get('search');
    const isDefaultQuery = !search && !url.searchParams.get('includeUnavailable');
    const scope = parseFoodScope(url);
    if (scope === 'kreya27' && await isKreyaLocked(env.DB, env).catch(() => false)) return successResponse({ products: [], total: 0, locked: true }, 200, { 'Cache-Control': 'no-store' });
    const cacheKey = `${scope}_${vendorId || 'all'}_${categoryId || 'all'}_${dietary || 'all'}`;
    const cacheGeneration = productsCacheGeneration;

    if (isDefaultQuery) {
      const cached = productsCache.get(cacheKey);
      if (cached && (Date.now() - cached.timestamp < PRODUCTS_CACHE_TTL)) {
        return successResponse(cached.data, 200, { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=20' });
      }
    }

    // Unpaid orders hold stock; release expired ones (throttled to once a minute per worker) so students never see
    // a dish as sold out because of someone's abandoned payment. The daily cron alone is not frequent enough.
    if (Date.now() - lastExpirySweep > 60000) {
      lastExpirySweep = Date.now();
      try { await reconcileFoodPayments(env, { limit: 4, minGapMs: 60000 }); await expireStalePendingFoodOrders(env.DB, { limit: 50 }); invalidateFoodProductsCache(); } catch (e) { console.warn('Expiry sweep skipped:', e?.message); }
    }

    let conditions = ['1=1'];
    let params = [];

    if (vendorId && vendorId !== 'all') {
      conditions.push('m.vendor_id = ?');
      params.push(vendorId);
    }

    if (categoryId && categoryId !== 'all') {
      if (categoryId === 'meals') {
        conditions.push('(m.category_id = ? OR m.category_id = ?)');
        params.push('meals', 'veg-meals');
      } else if (categoryId === 'fast-food') {
        conditions.push('(m.category_id = ? OR m.category_id = ?)');
        params.push('fast-food', 'chicken-fast-food');
      } else if (categoryId === 'snacks') {
        conditions.push('(m.category_id = ? OR m.category_id = ?)');
        params.push('snacks', 'snacks-beverages');
      } else {
        conditions.push('m.category_id = ?');
        params.push(categoryId);
      }
    }

    if (dietary && dietary !== 'all') {
      conditions.push('m.dietary = ?');
      params.push(dietary);
    }

    if (search && search.trim().length > 0) {
      const term = `%${search.trim().toLowerCase()}%`;
      conditions.push('(LOWER(m.name) LIKE ? OR LOWER(m.description) LIKE ?)');
      params.push(term, term);
    }

    // Sold-out / switched-off dishes are still listed (greyed out, not orderable) so students see the truth
    // instead of a dish silently vanishing. Clients must respect isAvailable / stock.

    // Only active and approved vendors
    // (an item with no vendor row is NOT orderable, so it must not be shown either)
    conditions.push("v.id IS NOT NULL AND v.status = 'active'");
    conditions.push(foodScopeSql(scope, 'v'));
    conditions.push("(v.onboarding_status = 'approved' OR v.onboarding_status IS NULL)");
    conditions.push("COALESCE(v.is_accepting_orders, 1) = 1");

    const sql = `
      SELECT m.*, v.name as vendor_name, v.counter_location, v.status as vendor_status
      FROM food_menu_items m
      LEFT JOIN food_vendors v ON m.vendor_id = v.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY m.vendor_id, m.category_id, m.name
    `;

    await ensureMenuSortColumn(env.DB);
    await ensureComboColumn(env.DB);
    await ensurePreorderColumn(env.DB);
    const priceWin = await getPricingWindow(env.DB);
    const rows = await env.DB.prepare(sql).bind(...params).all();
    const itemRatings = await getItemRatingMap(env.DB);
    const salesMap = await getDishSalesMap(env.DB).catch(() => ({}));
    // Owner-pinned dishes first (1, 2, 3...), then best sellers, then the rest A-Z
    const ranked = [...(rows.results || [])].sort((x, y) => {
      const px = x.sort_order ?? null, py = y.sort_order ?? null;
      if (px !== null && py !== null) return px - py || String(x.name).localeCompare(String(y.name));
      if (px !== null) return -1;
      if (py !== null) return 1;
      return (salesMap[y.id] || 0) - (salesMap[x.id] || 0) || String(x.name).localeCompare(String(y.name));
    });
    const topSellerIds = new Set(
      ranked.filter((r) => (salesMap[r.id] || 0) > 0 && r.sort_order == null).slice(0, 6).map((r) => r.id)
    );
    const products = ranked.map(r => {
      const fallbackImg = getFoodImageFallback(r.id, r.category_id);
      const fallbackDesc = ITEM_IMAGE_MAP[r.id]?.description || 'Freshly prepared at campus counter.';
      return {
        id: r.id,
        name: r.name,
        description: (r.description && r.description.trim()) ? r.description.trim() : fallbackDesc,
        ...priceInfo(r, priceWin),
        categoryId: r.category_id,
        dietary: r.dietary,
        image: (r.image && r.image.trim()) ? r.image.trim() : fallbackImg,
        isAvailable: r.is_available === 1 && r.stock > 0,
        stock: r.stock,
        rating: itemRatings[r.id]?.avg ?? null,
        ratingCount: itemRatings[r.id]?.count ?? 0,
        vendorId: r.vendor_id,
        vendorName: r.vendor_name || FOOD_VENDORS.CHOPSTICKS.name,
        counterLocation: r.counter_location || FOOD_VENDORS.CHOPSTICKS.counterLocation,
        mealType: r.meal_type || 'all_day',
        sortOrder: r.sort_order ?? null,
        soldRecently: salesMap[r.id] || 0,
        isPopular: r.sort_order != null || topSellerIds.has(r.id)
      };
    });

    await attachComboInfo(env.DB, products, new Map((rows.results || []).map((r) => [r.id, r])));
    const responsePayload = { products, total: products.length };
    if (isDefaultQuery && cacheGeneration === productsCacheGeneration) {
      productsCache.set(cacheKey, { timestamp: Date.now(), data: responsePayload });
    }

    return successResponse(responsePayload, 200, isDefaultQuery ? { 'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=20' } : { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('Get Food Products Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food products', 500);
  }
}

/**
 * Public Single Food Product Detail
 * GET /api/food/products/:id
 */
export async function handleGetFoodProductById(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    await ensurePreorderColumn(env.DB);
    const priceWin = await getPricingWindow(env.DB);
    const row = await env.DB.prepare(`
      SELECT m.*, v.name as vendor_name, v.counter_location, v.status as vendor_status, v.opening_hours
      FROM food_menu_items m
      LEFT JOIN food_vendors v ON m.vendor_id = v.id
      WHERE m.id = ?
    `).bind(id).first();

    if (!row) {
      return errorResponse('NOT_FOUND', 'Food product not found', 404);
    }

    const fallbackImg = getFoodImageFallback(row.id, row.category_id);
    const fallbackDesc = ITEM_IMAGE_MAP[row.id]?.description || 'Freshly prepared at campus counter.';
    await ensureComboColumn(env.DB);

    const product = {
      id: row.id,
      name: row.name,
      description: (row.description && row.description.trim()) ? row.description.trim() : fallbackDesc,
      ...priceInfo(row, priceWin),
      categoryId: row.category_id,
      dietary: row.dietary,
      image: (row.image && row.image.trim()) ? row.image.trim() : fallbackImg,
      isAvailable: row.is_available === 1 && row.stock > 0 && (row.vendor_status === 'active' || !row.vendor_status),
      stock: row.stock,
      vendorId: row.vendor_id,
      vendorName: row.vendor_name,
      counterLocation: row.counter_location,
      vendorStatus: row.vendor_status || 'active',
      openingHours: row.opening_hours || '8:00 AM - 10:00 PM',
      mealType: row.meal_type || 'all_day'
    };
    const withCombo = (await env.DB.prepare('SELECT * FROM food_menu_items WHERE id = ?').bind(id).first()) || row;
    await attachComboInfo(env.DB, [product], new Map([[id, withCombo]]));

    return successResponse({ product });
  } catch (err) {
    console.error('Get Food Product By ID Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food product', 500);
  }
}

/**
 * Public Food Categories List
 * GET /api/food/categories
 */
export async function handleGetFoodCategories(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const rows = await env.DB.prepare(`
      SELECT m.category_id AS category_id, COUNT(*) as count 
      FROM food_menu_items m
      JOIN food_vendors v ON v.id = m.vendor_id
      WHERE m.is_available = 1 AND ${foodScopeSql(parseFoodScope(new URL(request.url)), 'v')}
      GROUP BY m.category_id
    `).all();

    const categories = (rows.results || []).map(r => ({
      id: r.category_id,
      label: r.category_id.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
      count: r.count
    }));

    return successResponse({ categories });
  } catch (err) {
    console.error('Get Food Categories Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food categories', 500);
  }
}

/**
 * Public Food Counters/Vendors List
 * GET /api/food/vendors
 */
export async function handleGetFoodVendors(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const rows = await env.DB.prepare(`
      SELECT id, name, counter_location, contact, status, opening_hours, vendor_type,
             logo_url, banner_url, onboarding_status, is_accepting_orders, announcement,
             event_scope, stall_tagline, stall_cuisine, stall_sort, stall_code
      FROM food_vendors
      WHERE status = 'active' AND (onboarding_status = 'approved' OR onboarding_status IS NULL)
        AND ${foodScopeSql(parseFoodScope(new URL(request.url)), 'food_vendors')}
      ORDER BY COALESCE(stall_sort, 0), name
    `).all();

    let ratingMap = {};
    try {
      const rr = await env.DB.prepare(`SELECT vendor_id, ROUND(AVG(rating), 1) AS avg, COUNT(*) AS n FROM food_order_ratings GROUP BY vendor_id`).all();
      for (const x of rr.results || []) ratingMap[x.vendor_id] = { avg: x.avg, count: x.n };
    } catch { /* ratings table not created yet */ }

    const vendors = (rows.results || []).map(r => ({
      rating: ratingMap[r.id]?.avg ?? null,
      ratingCount: ratingMap[r.id]?.count ?? 0,
      id: r.id,
      name: r.name,
      counterLocation: r.counter_location,
      contact: r.contact,
      status: r.status,
      openingHours: r.opening_hours || '8:00 AM - 10:00 PM',
      vendorType: 'canteen',
      image: (r.event_scope && r.banner_url) ? r.banner_url : '/images/food/chopsticks_cover.webp',
      logoUrl: r.logo_url || null,
      bannerUrl: r.banner_url || null,
      eventScope: r.event_scope || null,
      stallCode: r.stall_code || null,
      tagline: r.stall_tagline || null,
      cuisine: r.stall_cuisine || null,
      isAcceptingOrders: r.is_accepting_orders !== 0,
      isOpenNow: r.is_accepting_orders !== 0 && isOpenNow(r.opening_hours),
      announcement: r.announcement
    }));

    const festLocked = await isKreyaLocked(env.DB, env).catch(() => false);
    return successResponse({ vendors: festLocked ? vendors.filter((v) => v.eventScope !== 'kreya27') : vendors }, 200, { 'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=60' });
  } catch (err) {
    console.error('Get Food Vendors Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food vendors', 500);
  }
}

// ============================================================================
// STUDENT ORDER ENDPOINTS
// ============================================================================

/**
 * 1. Order Preview & Authoritative Price Calculation
 * POST /api/food/orders/preview
 */
export async function handlePreviewFoodOrder(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { items, vendorId } = body;

    const validation = await validateAndPriceFoodMultiOrder(env.DB, items, { eventDayPrices: body.paymentMethod === 'CASH_AT_COUNTER' });
    if (!validation.success) {
      return errorResponse('BAD_REQUEST', validation.error, 400);
    }

    const feePerOrder = await getPlatformFee(env.DB);
    const platformFee = Math.round(feePerOrder * validation.vendorGroups.length * 100) / 100;
    return successResponse({
      ...validation,
      subtotal: validation.checkoutSubtotal,
      grandTotal: validation.checkoutGrandTotal,
      platformFeePerOrder: feePerOrder,
      platformFee,
      payableWithFee: Math.round((validation.checkoutGrandTotal + platformFee) * 100) / 100,
    });
  } catch (err) {
    console.error('Food Order Preview Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to calculate food order pricing', 500);
  }
}

// A cash order nobody has accepted yet has no token or code
const hideUnpaidCash = (o) => (o && o.payment_method === 'CASH_AT_COUNTER' && o.payment_status !== 'paid' && o.order_status === 'payment_pending')
  ? { ...o, pickup_otp: null, pickup_qr_secret: null, token_number: null }
  : o;

/** Check a coupon code against a cart: POST /api/food/coupons/validate { code, items } */
export async function handleValidateFoodCoupon(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const { code, items, paymentMethod: couponPayMethod } = await request.json();
    const validation = await validateAndPriceFoodMultiOrder(env.DB, items, { eventDayPrices: couponPayMethod === 'CASH_AT_COUNTER' });
    if (!validation.success) return errorResponse('BAD_REQUEST', validation.error, 400);
    const ev = await evaluateCoupon(env.DB, { code, studentId: context.user?.id, phone: context.user?.isGuest ? context.user?.phone : undefined, groups: validation.vendorGroups });
    if (!ev.ok) return errorResponse('BAD_REQUEST', ev.error, 400);
    return successResponse({ code: ev.coupon.code, label: ev.label, discount: ev.discount, newTotal: Math.round((validation.checkoutGrandTotal - ev.discount) * 100) / 100, description: ev.coupon.description || null });
  } catch (err) {
    console.error('Coupon validate error:', err);
    return errorResponse('SERVER_ERROR', 'Could not check the coupon', 500);
  }
}

/** Public coupon codes shown on the cart: GET /api/food/coupons?vendorIds=a,b */
export async function handleListFoodCoupons(request, env) {
  try {
    const ids = (new URL(request.url).searchParams.get('vendorIds') || '').split(',').map((x) => x.trim()).filter(Boolean);
    return successResponse({ coupons: await listPublicCoupons(env.DB, ids) });
  } catch (err) {
    return successResponse({ coupons: [] });
  }
}

/**
 * 2. Secure Order Creation (Unified Checkout + Separate Vendor Child Orders)
 * POST /api/food/orders/create
 */
/**
 * The answer for a repeated order request (same key). An unpaid ONLINE order must come back with its payment details and
 * requiresPayment = true, otherwise the app believes nothing is left to pay and skips the payment.
 */
async function duplicateCheckoutResponse(env, checkout, orders) {
  const unpaidOnline = checkout.payment_method === 'ONLINE_UPI' && checkout.payment_status !== 'paid' && (orders || []).some((o) => o.order_status === 'payment_pending');
  let payment = null;
  if (unpaidOnline && checkout.razorpay_order_id) {
    const isDevMock = env.PAYMENT_MODE === 'mock' && env.ENVIRONMENT === 'development';
    payment = {
      providerOrderId: checkout.razorpay_order_id,
      amount: Number(checkout.grand_total),
      currency: 'INR',
      keyId: isDevMock ? 'mock_key' : (await foodPaymentEnv(env)).RAZORPAY_KEY_ID,
    };
  }
  const safe = (orders || []).map((o) => ({ ...hideUnpaidCash(o), items: o.items })); // no token/code for a cash order the stall has not accepted
  return successResponse({
    checkout,
    order: safe[0] || null,
    orders: safe,
    isDuplicate: true,
    requiresPayment: !!payment,
    payment,
    message: 'Order already exists for this idempotency session.',
  });
}

export async function handleCreateFoodOrder(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    // Lazy cleanup: cancel expired payment-pending orders (also done by the cron job) and restore stock
    try {
      await expireStalePendingFoodOrders(env.DB);
    } catch (cleanupErr) {
      console.warn('Expired order cleanup skipped:', cleanupErr?.message);
    }

    // Anti-hoarding: one student cannot lock stock with many unpaid online orders at once
    try {
      const open = await env.DB.prepare(
        `SELECT COUNT(*) AS c FROM food_orders WHERE student_id = ? AND order_status = 'payment_pending'`
      ).bind(studentId).first();
      if ((open?.c || 0) >= 4) {
        return errorResponse('TOO_MANY_PENDING', 'You have several unpaid orders waiting. Please complete or cancel them before placing a new one.', 429);
      }
    } catch (e) { console.warn('Pending-order limit check skipped:', e?.message); }

    // Burst limit (works on serverless because it is counted in the database): stops scripts/double-tap storms
    try {
      const recent = await env.DB.prepare(
        `SELECT COUNT(*) AS c FROM food_checkouts WHERE student_id = ? AND created_at > ?`
      ).bind(studentId, Date.now() - 5 * 60 * 1000).first();
      if ((recent?.c || 0) >= 10) {
        return errorResponse('RATE_LIMITED', 'Too many orders in a short time. Please wait a few minutes and try again.', 429);
      }
    } catch (e) { console.warn('Order burst check skipped:', e?.message); }

    // Strict Server-side Academic Profile Verification
    // Guests (QR visitors from other colleges) have no academic profile; they are limited to fest stalls below.
    const isGuest = !!context.user.isGuest;
    if (!isGuest) {
      const academicVerification = await verifyStudentAcademicProfile(env.DB, studentId);
      if (!academicVerification.valid) {
        return errorResponse('PROFILE_COMPLETION_REQUIRED', academicVerification.message, 403);
      }
    }

    // Fest (KREYA'27) stalls run on their own switch (per-stall accepting + master switch), so the campus-food launch lock
    // does not apply when EVERY dish in the cart belongs to a fest stall. The app-wide "stop all orders" still applies.
    let festOnlyCart = false;
    let hasFestItem = false;
    let hasCampusItem = true;
    try {
      const peek = await request.clone().json().catch(() => null);
      const ids = [...new Set((Array.isArray(peek?.items) ? peek.items : []).map((i) => i?.productId || i?.id).filter(Boolean))].slice(0, 40);
      if (ids.length) {
        const r = await env.DB.prepare(
          `SELECT COUNT(*) AS total, SUM(CASE WHEN v.event_scope = 'kreya27' THEN 1 ELSE 0 END) AS fest
           FROM food_menu_items m LEFT JOIN food_vendors v ON v.id = m.vendor_id WHERE m.id IN (${ids.map(() => '?').join(',')})`
        ).bind(...ids).first();
        festOnlyCart = !!r && r.total === ids.length && Number(r.fest) === ids.length;
        hasFestItem = !!r && Number(r.fest) > 0;
        hasCampusItem = !r || Number(r.total) > Number(r.fest || 0);
      }
    } catch { festOnlyCart = false; }
    if (isGuest && !(festOnlyCart && !hasCampusItem)) {
      return errorResponse('GUEST_FEST_ONLY', 'Guest ordering works for KREYA fest stalls only. Please install the app to order campus food.', 403);
    }
    // The owner can lock the whole fest (or schedule its opening): fest dishes cannot be ordered while it is closed
    if (hasFestItem && await isKreyaLocked(env.DB, env).catch(() => false)) {
      return errorResponse('KREYA_LOCKED', "KREYA'27 ordering is not open yet. Please check back when the fest opens.", 403);
    }

    // Check if food service or orders are locked/stopped by administration
    try {
      const { results: settingRows } = await env.DB.prepare(
        "SELECT setting_key, setting_value FROM platform_settings WHERE setting_key IN ('food_service_status', 'food_service_enabled', 'food_service_main_locked', 'food_service_lock_message', 'orders_enabled', 'food_orders_enabled', 'kreya_orders_enabled', 'kreya_orders_paused_message', 'orders_paused_message')"
      ).all();
      const fSettings = {};
      for (const r of settingRows || []) {
        try { fSettings[r.setting_key] = JSON.parse(r.setting_value); } catch { fSettings[r.setting_key] = r.setting_value; }
      }

      // 1. Check Stop Orders setting (App-wide order pause)
      const ordersEnabled = fSettings.orders_enabled === undefined || fSettings.orders_enabled === true || fSettings.orders_enabled === 'true';
      const foodOrdersEnabled = fSettings.food_orders_enabled === undefined || fSettings.food_orders_enabled === true || fSettings.food_orders_enabled === 'true';
      const kreyaOrdersEnabled = fSettings.kreya_orders_enabled === undefined || fSettings.kreya_orders_enabled === true || fSettings.kreya_orders_enabled === 'true';
      // Campus food and KREYA'27 each have their own pause switch (plus the app-wide one)
      if (!ordersEnabled || (hasCampusItem && !foodOrdersEnabled)) {
        const msg = fSettings.orders_paused_message || 'We are temporarily not accepting new orders right now. Please check back soon!';
        return errorResponse('ORDERS_STOPPED', msg, 403);
      }
      if (hasFestItem && !kreyaOrdersEnabled) {
        const msg = fSettings.kreya_orders_paused_message || fSettings.orders_paused_message || "KREYA'27 ordering is paused for a short while. You can still browse the stalls. Please check back soon!";
        return errorResponse('ORDERS_STOPPED', msg, 403);
      }

      const isEnabled = fSettings.food_service_enabled === undefined || fSettings.food_service_enabled === true || fSettings.food_service_enabled === 'true';
      const isMainLocked = fSettings.food_service_main_locked === undefined || fSettings.food_service_main_locked === true || fSettings.food_service_main_locked === 'true';

      if (!isEnabled && !festOnlyCart) {
        const msg = fSettings.food_service_lock_message || 'Campus Food ordering is currently locked by administration.';
        return errorResponse('SERVICE_LOCKED', msg, 403);
      }

      // Check if client is coming from main branch
      // Server-side environment only (client headers like Origin/Referer are spoofable and must never grant a bypass)
      const isTestingClient = env.ENVIRONMENT === 'development' || env.BLINTZY_ENV === 'staging';
      
      if (isMainLocked && !isTestingClient && !festOnlyCart) {
        const msg = fSettings.food_service_lock_message || 'Campus Food ordering is launching soon! Please check back later.';
        return errorResponse('SERVICE_LOCKED', msg, 403);
      }
    } catch (checkErr) {
      console.warn('Food service lock check skipped on error:', checkErr);
    }

    const body = await request.json();
    let { 
      items, 
      paymentMethod, 
      idempotencyKey,
    } = body;

    // Campus food is prepaid online. Fest (KREYA'27) stalls also take cash: the order is only a reservation until the stall accepts the cash.
    const festCashOk = paymentMethod === 'CASH_AT_COUNTER' && festOnlyCart && hasFestItem && !hasCampusItem;
    if (paymentMethod !== 'ONLINE_UPI' && !festCashOk) {
      return errorResponse('BAD_REQUEST', 'Pay online (UPI) to place a food order. Cash is available for KREYA fest stalls only.', 400);
    }

    // 1. Authoritative Student Details strictly read-only from database
    const dbStudent = isGuest ? null : await getStudentByUserId(env.DB, studentId);
    // Stall staff see "Name (College)" for guests so they know who is collecting
    const verifiedStudentName = isGuest ? `${context.user.name} (${String(context.user.college || '').slice(0, 40)})` : (dbStudent?.name || context.user.name || 'Student');
    const verifiedStudentPhone = isGuest ? context.user.phone : (dbStudent?.phone || '');

    // 2. Idempotency Check (Parent Checkouts & Child Orders)
    if (idempotencyKey && typeof idempotencyKey === 'string' && idempotencyKey.trim().length > 0) {
      const cleanKey = idempotencyKey.trim();
      const existingCheckout = await env.DB.prepare(`
        SELECT * FROM food_checkouts WHERE idempotency_key = ? AND student_id = ?
      `).bind(cleanKey, studentId).first();

      if (existingCheckout) {
        const childOrders = await env.DB.prepare(`
          SELECT * FROM food_orders WHERE checkout_id = ? ORDER BY created_at ASC
        `).bind(existingCheckout.id).all();

        const ordersWithItems = [];
        for (const ord of childOrders.results || []) {
          const itms = await env.DB.prepare(`SELECT * FROM food_order_items WHERE order_id = ?`).bind(ord.id).all();
          ordersWithItems.push({ ...ord, items: itms.results || [] });
        }

        // Every order of that earlier attempt was cancelled (expired / never paid): do not hand back a dead order, place a fresh one
        if (ordersWithItems.length && ordersWithItems.every((o) => o.order_status === 'cancelled')) {
          idempotencyKey = `${cleanKey}_r${Date.now()}`;
        } else {
          return await duplicateCheckoutResponse(env, existingCheckout, ordersWithItems);
        }
      }
    }

    // 3. Multi-Counter Pricing & Validation (cash at the stall = event-day prices)
    const validation = await validateAndPriceFoodMultiOrder(env.DB, items, { eventDayPrices: paymentMethod === 'CASH_AT_COUNTER' });
    if (!validation.success) {
      return errorResponse('BAD_REQUEST', validation.error, 400);
    }

    const { vendorGroups, checkoutSubtotal, checkoutGrandTotal } = validation;
    const now = Date.now();

    // 3a. A combo cannot be sold while one of the dishes inside it is sold out
    await ensureComboColumn(env.DB);
    const brokenCombo = await findUnservableCombo(env.DB, vendorGroups.flatMap((g) => g.items));
    if (brokenCombo) return errorResponse('CONFLICT', `"${brokenCombo}" is not available right now because one of its dishes is sold out.`, 409);

    // 3b. Pickup time (quick 5/15/30 min or a counter slot). Checked before any stock is reserved.
    const pickup = await resolvePickupSelection(env.DB, body.pickupSlot, { vendorIds: vendorGroups.map((g) => g.vendorId), now });
    if (pickup.error) {
      return errorResponse(pickup.code === 'SLOT_FULL' ? 'SLOT_FULL' : (pickup.status === 409 ? 'SLOT_UNAVAILABLE' : 'BAD_REQUEST'), pickup.error, pickup.status || 400);
    }

    // 3c. Coupon code (checked on the server; the app only sends the code), then BLINTZY Coins on what is left
    let couponEval = null;
    let couponDiscountTotal = 0;
    if (body.couponCode) {
      couponEval = await evaluateCoupon(env.DB, { code: body.couponCode, studentId, phone: isGuest ? context.user.phone : undefined, groups: vendorGroups });
      if (!couponEval.ok) return errorResponse('BAD_REQUEST', couponEval.error, 400);
      couponDiscountTotal = couponEval.discount;
    }
    const afterCoupon = Math.round((checkoutGrandTotal - couponDiscountTotal) * 100) / 100;

    await ensureCoinSchema(env.DB);
    let coinsToUse = 0;
    let coinDiscountTotal = 0;
    if (body.useCoins && !isGuest && !hasFestItem) { // coins cannot be used on KREYA fest stalls
      const coinSettings = await getCoinSettings(env.DB);
      const balance = await getCoinBalance(env.DB, studentId);
      const red = computeCoinRedemption(coinSettings, balance, afterCoupon, body.coinsToUse === undefined ? Infinity : body.coinsToUse);
      coinsToUse = red.coins;
      coinDiscountTotal = red.discount;
    }
    await ensureMoneySchema(env.DB);
    const feePerOrder = await getPlatformFee(env.DB);
    const platformFeeTotal = Math.round(feePerOrder * vendorGroups.length * 100) / 100;
    const payableTotal = Math.round((afterCoupon - coinDiscountTotal + platformFeeTotal) * 100) / 100;
    // spread the discounts over the counters in proportion to each counter's bill (last counter takes the rounding)
    let discountLeft = coinDiscountTotal;
    let coinsLeft = coinsToUse;
    vendorGroups.forEach((g, idx) => {
      const last = idx === vendorGroups.length - 1;
      const couponShare = couponEval?.shares?.[g.vendorId] || 0;
      const afterC = Math.round((g.grandTotal - couponShare) * 100) / 100;
      const share = last ? discountLeft : Math.min(discountLeft, Math.round(coinDiscountTotal * (afterC / afterCoupon) * 100) / 100);
      const coinShare = last ? coinsLeft : Math.min(coinsLeft, Math.round(coinsToUse * (afterC / afterCoupon)));
      g.couponDiscount = couponShare;
      g.coinDiscount = share; g.coinsUsed = coinShare;
      g.discountTotal = Math.round((couponShare + share) * 100) / 100;
      g.platformFee = feePerOrder;
      // a coupon made by the stall itself is paid by the stall; coins and BLINTZY coupons are paid by BLINTZY
      g.stallCouponCost = couponEval?.coupon?.vendor_id ? couponShare : 0;
      g.payableTotal = Math.round((afterC - share + feePerOrder) * 100) / 100;
      discountLeft = Math.round((discountLeft - share) * 100) / 100;
      coinsLeft -= coinShare;
    });

    // 4. Create Parent Checkout Identity
    const internalCheckoutId = `chk_${crypto.randomUUID().replace(/-/g, '')}`;
    const publicCheckoutNumber = await generateFoodCheckoutNumber(env.DB);

    let razorpayOrderId = null;
    let paymentData = null;
    let initialPaymentStatus = 'pending';
    let initialOrderStatus = 'confirmed';

    // 5. Online Payment Gateway Integration (Single combined transaction for parent checkout)
    if (paymentMethod === 'ONLINE_UPI') {
      initialPaymentStatus = 'pending';
      initialOrderStatus = 'payment_pending';

      const foodEnv = await foodPaymentEnv(env);
      const provider = new PaymentProvider(foodEnv);
      const isDevMock = env.PAYMENT_MODE === 'mock' && env.ENVIRONMENT === 'development';

      if (isDevMock) {
        razorpayOrderId = `mock_food_order_${internalCheckoutId.slice(4, 14)}_${Date.now()}`;
        paymentData = {
          providerOrderId: razorpayOrderId,
          amount: payableTotal,
          currency: 'INR',
          keyId: 'mock_key',
        };
      } else {
        const receiptId = `chk_${internalCheckoutId.slice(4, 14)}`;
        try {
          const gwOrder = await provider.createOrder(payableTotal, 'INR', receiptId);
          razorpayOrderId = gwOrder.id;
          paymentData = {
            providerOrderId: gwOrder.id,
            amount: payableTotal,
            currency: 'INR',
            keyId: foodEnv.RAZORPAY_KEY_ID,
          };
        } catch (gwErr) {
          console.error('Razorpay Order Creation Failed:', gwErr);
          return errorResponse('SERVER_ERROR', 'Failed to initialize payment gateway order.', 500);
        }
      }
    } else {
      initialPaymentStatus = 'pending';
      // A visitor's cash order is only a reservation: the stall sees it, takes the cash, and accepts it. Until then there is no
      // token/code and the kitchen does not cook it (it is cancelled automatically after 90 minutes if never accepted).
      initialOrderStatus = (paymentMethod === 'CASH_AT_COUNTER') ? 'payment_pending' : 'confirmed';
    }

    // 5b. Take the coins now (so they cannot be spent twice); they are returned if the order fails or is never paid
    if (coinsToUse > 0) {
      const taken = await debitCoins(env.DB, studentId, coinsToUse, 'order_redeem', `redeem:${internalCheckoutId}`, { note: `Used on food order ${publicCheckoutNumber}` });
      if (!taken.ok) {
        return errorResponse('COINS_CHANGED', 'Your coin balance changed. Please review the cart and try again.', 409);
      }
    }
    if (couponEval) {
      const used = await redeemCoupon(env.DB, { coupon: couponEval.coupon, studentId, checkoutId: internalCheckoutId, amount: couponDiscountTotal });
      if (!used) {
        if (coinsToUse > 0) await creditCoins(env.DB, studentId, coinsToUse, 'order_refund', `redeem_refund_checkout:${internalCheckoutId}`, 'Coins returned: coupon no longer available').catch(() => {});
        return errorResponse('CONFLICT', 'This coupon was just fully claimed. Remove it and try again.', 409);
      }
    }
    const giveCoinsBack = async () => {
      if (couponEval) await releaseCoupon(env.DB, internalCheckoutId);
      if (coinsToUse > 0) await creditCoins(env.DB, studentId, coinsToUse, 'order_refund', `redeem_refund_checkout:${internalCheckoutId}`, 'Coins returned: order could not be placed').catch(() => {});
    };

    // 6. Concurrency & Stock Reservation across all vendor groups
    const reservedItems = [];
    let outOfStockItem = null;

    for (const group of vendorGroups) {
      for (const item of group.items) {
        const updateResult = await env.DB.prepare(`
          UPDATE food_menu_items 
          SET stock = stock - ?,
              is_available = CASE WHEN (stock - ?) <= 0 THEN 0 ELSE is_available END,
              updated_at = ?
          WHERE id = ? AND stock >= ? AND is_available = 1
        `).bind(item.quantity, item.quantity, now, item.productId, item.quantity).run();

        if (updateResult.meta.changes === 0) {
          outOfStockItem = item;
          break;
        }
        reservedItems.push(item);
      }
      if (outOfStockItem) break;
    }

    if (outOfStockItem) {
      // Rollback any successfully reserved portions
      for (const resItem of reservedItems) {
        await env.DB.prepare(`
          UPDATE food_menu_items 
          SET stock = stock + ?, is_available = CASE WHEN stock <= 0 THEN 1 ELSE is_available END, updated_at = ?
          WHERE id = ?
        `).bind(resItem.quantity, now, resItem.productId).run();
      }
      await giveCoinsBack();
      return errorResponse('CONFLICT', `Item "${outOfStockItem.name}" is out of stock or does not have enough remaining portions.`, 409);
    }

    // 7. Atomic Database Batch: Parent Checkout + Isolated Child Vendor Orders
    const statements = [];

    // Insert Parent Checkout
    statements.push(env.DB.prepare(`
      INSERT INTO food_checkouts (
        id, checkout_number, student_id, student_name, student_phone,
        payment_method, payment_status, subtotal, grand_total,
        idempotency_key, razorpay_order_id, order_count, created_at, updated_at,
        coins_used, coin_discount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      internalCheckoutId, publicCheckoutNumber, studentId, verifiedStudentName, verifiedStudentPhone,
      paymentMethod, initialPaymentStatus, checkoutSubtotal, payableTotal,
      idempotencyKey || null, razorpayOrderId, vendorGroups.length, now, now,
      coinsToUse, coinDiscountTotal
    ));

    const createdOrders = [];

    // For each vendor group, generate separate vendor order record
    for (const group of vendorGroups) {
      const internalOrderId = `fo_${crypto.randomUUID().replace(/-/g, '')}`;
      const publicOrderNumber = await generateFoodOrderNumber(env.DB);
      // One simple 6-digit code per order: unique forever (never issued twice, even after it was used)
      const pickupOtp = await allocatePickupCode(env.DB);
      const tokenNumber = await generateCounterToken(env.DB, group.vendorId); // order reference for the stall's list; the student's secret is the 6-digit code
      const pickupQrSecret = `pkr_${crypto.randomUUID().replace(/-/g, '')}`;

      statements.push(env.DB.prepare(`
        INSERT INTO food_orders (
          id, order_number, token_number, student_id, student_name, student_phone,
          vendor_id, vendor_name, counter_location, payment_method,
          payment_status, order_status, subtotal, discount, grand_total,
          pickup_otp, pickup_qr_secret, idempotency_key, razorpay_order_id,
          checkout_id, checkout_number, created_at, updated_at,
          pickup_slot_id, pickup_slot_label, pickup_at, coins_used, coin_discount, platform_fee, stall_coupon_cost, coupon_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        internalOrderId, publicOrderNumber, tokenNumber, studentId, verifiedStudentName, verifiedStudentPhone,
        group.vendorId, group.vendorName, group.counterLocation, paymentMethod,
        initialPaymentStatus, initialOrderStatus, group.subtotal, group.discountTotal || 0, group.payableTotal,
        pickupOtp, pickupQrSecret, idempotencyKey ? `${idempotencyKey}_${group.vendorId}` : null, razorpayOrderId,
        internalCheckoutId, publicCheckoutNumber, now, now,
        pickup.slotId, pickup.label, pickup.pickupAt, group.coinsUsed || 0, group.coinDiscount || 0, group.platformFee || 0, group.stallCouponCost || 0,
        (group.couponDiscount > 0 && couponEval?.coupon?.code) ? couponEval.coupon.code : null
      ));

      // Items for this vendor order
      for (const item of group.items) {
        const itemId = `foi_${crypto.randomUUID().replace(/-/g, '')}`;
        statements.push(env.DB.prepare(`
          INSERT INTO food_order_items (
            id, order_id, product_id, product_name, category_id, dietary,
            unit_price, quantity, item_total, cooking_notes, created_at, price_phase
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          itemId, internalOrderId, item.productId, item.name, item.categoryId, item.dietary,
          item.unitPrice, item.quantity, item.itemTotal, item.cookingNotes, now, item.pricePhase || 'event'
        ));

        // Inventory Log
        const logId = `inv_${crypto.randomUUID().replace(/-/g, '')}`;
        statements.push(env.DB.prepare(`
          INSERT INTO food_inventory_logs (id, vendor_id, product_id, change_amount, new_stock, reason, created_at)
          SELECT ?, ?, ?, ?, stock, 'order_placed', ? FROM food_menu_items WHERE id = ?
        `).bind(logId, group.vendorId, item.productId, -item.quantity, now, item.productId));
      }

      // Order status history
      const histId = `fsh_${crypto.randomUUID().replace(/-/g, '')}`;
      statements.push(env.DB.prepare(`
        INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
        VALUES (?, ?, NULL, ?, 'student', ?, 'Order Placed', ?)
      `).bind(histId, internalOrderId, initialOrderStatus, studentId, now));

      createdOrders.push({
        id: internalOrderId,
        orderNumber: publicOrderNumber,
        tokenNumber,
        studentId,
        studentName: verifiedStudentName,
        studentPhone: verifiedStudentPhone,
        vendorId: group.vendorId,
        vendorName: group.vendorName,
        counterLocation: group.counterLocation,
        paymentMethod,
        paymentStatus: initialPaymentStatus,
        orderStatus: initialOrderStatus,
        subtotal: group.subtotal,
        grandTotal: group.payableTotal,
        coinsUsed: group.coinsUsed || 0,
        coinDiscount: group.coinDiscount || 0,
        pickupOtp,
        pickupQrSecret,
        checkoutId: internalCheckoutId,
        checkoutNumber: publicCheckoutNumber,
        createdAt: now,
        items: group.items,
      });
    }

    try {
      await env.DB.batch(statements);
      invalidateFoodProductsCache();
    } catch (batchErr) {
      // Restore reserved stock (and coins) if database batch fails
      await giveCoinsBack();
      for (const resItem of reservedItems) {
        await env.DB.prepare(`
          UPDATE food_menu_items 
          SET stock = stock + ?, is_available = CASE WHEN stock <= 0 THEN 1 ELSE is_available END, updated_at = ?
          WHERE id = ?
        `).bind(resItem.quantity, now, resItem.productId).run();
      }
      // Double tap: two identical requests raced and the other one already created this checkout. Give back that one
      // (our own stock/coupon/coins were released above) instead of an error.
      if (idempotencyKey && /idempotency_key/i.test(String(batchErr?.message))) {
        const existing = await env.DB.prepare('SELECT * FROM food_checkouts WHERE idempotency_key = ? AND student_id = ?').bind(String(idempotencyKey).trim(), studentId).first();
        if (existing) {
          const childOrders = (await env.DB.prepare('SELECT * FROM food_orders WHERE checkout_id = ? ORDER BY created_at ASC').bind(existing.id).all()).results || [];
          return await duplicateCheckoutResponse(env, existing, childOrders);
        }
      }
      throw batchErr;
    }

    const fullCheckout = {
      id: internalCheckoutId,
      checkoutNumber: publicCheckoutNumber,
      studentId,
      studentName: verifiedStudentName,
      studentPhone: verifiedStudentPhone,
      paymentMethod,
      paymentStatus: initialPaymentStatus,
      subtotal: checkoutSubtotal,
      grandTotal: payableTotal,
      coinsUsed: coinsToUse,
      coinDiscount: coinDiscountTotal,
      couponCode: couponEval ? couponEval.coupon.code : null,
      couponDiscount: couponDiscountTotal,
      orderCount: createdOrders.length,
      createdAt: now,
      orders: (paymentMethod === 'CASH_AT_COUNTER') ? createdOrders.map((o) => ({ ...o, pickupOtp: null, tokenNumber: null })) : createdOrders,
    };

    if (paymentMethod === 'CASH_AT_COUNTER' || paymentMethod === 'PAY_AT_COUNTER') {
      notifyStaffOfNewOrders(env, createdOrders);
      sendUnifiedNotification(env, {
        studentId,
        title: 'Order Confirmed 🍔',
        body: `Your food order #${publicCheckoutNumber} (₹${checkoutGrandTotal}) has been received. Head to the counter to pay and collect.`,
        category: 'food',
        icon: 'Utensils',
        actionLabel: 'View Order',
        actionUrl: `/app/campus-food/orders/${internalCheckoutId}`,
        dedupeKey: `food_placed_${internalCheckoutId}`,
        relatedOrderId: internalCheckoutId,
        data: { checkoutId: internalCheckoutId, checkoutNumber: publicCheckoutNumber }
      }).catch((e) => console.warn('[Food Order Placed Notif Error]:', e.message));
    }

    return successResponse({
      checkout: fullCheckout,
      order: fullCheckout.orders[0], // for backwards compatibility with single-counter readers
      orders: fullCheckout.orders,
      requiresPayment: paymentMethod === 'ONLINE_UPI',
      payment: paymentData,
    });
  } catch (err) {
    console.error('Create Food Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create food order.', 500);
  }
}

/**
 * 3. Server-side Payment Verification
 * POST /api/food/orders/verify-payment
 */
/**
 * Pay (or re-try paying) for an order that is still waiting for payment: POST /api/food/orders/:id/pay
 * Online order: reuses its payment-gateway order. Cash reservation: turns it into an online payment.
 * Returns the gateway details so the app can open Razorpay. Only ever touches the caller's own unpaid orders.
 */
export async function handleResumeFoodPayment(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const studentId = context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    const order = await env.DB.prepare('SELECT * FROM food_orders WHERE (id = ? OR order_number = ?) AND student_id = ?').bind(id, id, studentId).first();
    if (!order) return errorResponse('NOT_FOUND', 'Order not found.', 404);
    if (order.payment_status === 'paid') return errorResponse('BAD_REQUEST', 'This order is already paid.', 400);
    if (order.order_status !== 'payment_pending') return errorResponse('BAD_REQUEST', 'This order can no longer be paid. Please place it again.', 400);

    const checkout = order.checkout_id ? await env.DB.prepare('SELECT * FROM food_checkouts WHERE id = ? AND student_id = ?').bind(order.checkout_id, studentId).first() : null;
    let total = Number(checkout ? checkout.grand_total : order.grand_total);
    if (!(total > 0)) return errorResponse('BAD_REQUEST', 'Nothing to pay for this order.', 400);

    const foodEnv = await foodPaymentEnv(env);
    const isDevMock = env.PAYMENT_MODE === 'mock' && env.ENVIRONMENT === 'development';
    const isCash = (checkout ? checkout.payment_method : order.payment_method) === 'CASH_AT_COUNTER';
    // A cash reservation was priced at the event-day price. Paying online instead gets the price of the current phase
    // (the pre-order price until the event-day starts), so the bill is lowered by the difference before the payment starts.
    if (isCash) {
      await ensurePreorderColumn(env.DB);
      const win = await getPricingWindow(env.DB);
      const sibs = checkout
        ? (await env.DB.prepare("SELECT id, subtotal, grand_total FROM food_orders WHERE checkout_id = ? AND payment_status != 'paid' AND order_status = 'payment_pending'").bind(checkout.id).all()).results || []
        : [order];
      let totalDiff = 0;
      const stmts = [];
      for (const o of sibs) {
        const its = (await env.DB.prepare('SELECT id, product_id, quantity, unit_price FROM food_order_items WHERE order_id = ?').bind(o.id).all()).results || [];
        let newSub = 0;
        for (const it of its) {
          const m = await env.DB.prepare('SELECT price, preorder_price FROM food_menu_items WHERE id = ?').bind(it.product_id).first();
          const unit = m ? priceNow(m, win) : Number(it.unit_price);
          const phase = m ? pricePhase(m, win) : 'event';
          newSub += unit * it.quantity;
          stmts.push(env.DB.prepare('UPDATE food_order_items SET unit_price = ?, item_total = ?, price_phase = ? WHERE id = ?').bind(unit, Math.round(unit * it.quantity * 100) / 100, phase, it.id));
        }
        newSub = Math.round(newSub * 100) / 100;
        const diff = Math.round((Number(o.subtotal) - newSub) * 100) / 100;
        if (diff > 0) {
          totalDiff += diff;
          stmts.push(env.DB.prepare('UPDATE food_orders SET subtotal = ?, grand_total = ROUND(MAX(1, grand_total - ?), 2), updated_at = ? WHERE id = ?').bind(newSub, diff, Date.now(), o.id));
        }
      }
      if (totalDiff > 0) {
        if (checkout) stmts.push(env.DB.prepare('UPDATE food_checkouts SET subtotal = ROUND(subtotal - ?, 2), grand_total = ROUND(MAX(1, grand_total - ?), 2), updated_at = ? WHERE id = ?').bind(totalDiff, totalDiff, Date.now(), checkout.id));
        await env.DB.batch(stmts);
        total = Math.round(Math.max(1, total - totalDiff) * 100) / 100;
      }
    }
    let providerOrderId = checkout ? checkout.razorpay_order_id : order.razorpay_order_id;
    let keyId = isDevMock ? 'mock_key' : foodEnv.RAZORPAY_KEY_ID;

    if (isCash || !providerOrderId) {
      if (isDevMock) {
        providerOrderId = `mock_food_order_${String(order.id).slice(4, 14)}_${Date.now()}`;
      } else {
        try {
          const gw = await new PaymentProvider(foodEnv).createOrder(total, 'INR', `rp_${String(order.id).slice(-12)}`);
          providerOrderId = gw.id;
        } catch (gwErr) {
          console.error('Razorpay order (resume) failed:', gwErr);
          return errorResponse('SERVER_ERROR', 'Could not start the payment. Please try again.', 500);
        }
      }
      const now = Date.now();
      const stmts = [];
      if (checkout) stmts.push(env.DB.prepare("UPDATE food_checkouts SET razorpay_order_id = ?, payment_method = 'ONLINE_UPI', updated_at = ? WHERE id = ?").bind(providerOrderId, now, checkout.id));
      stmts.push(checkout
        ? env.DB.prepare("UPDATE food_orders SET razorpay_order_id = ?, payment_method = 'ONLINE_UPI', updated_at = ? WHERE checkout_id = ? AND payment_status != 'paid' AND order_status = 'payment_pending'").bind(providerOrderId, now, checkout.id)
        : env.DB.prepare("UPDATE food_orders SET razorpay_order_id = ?, payment_method = 'ONLINE_UPI', updated_at = ? WHERE id = ?").bind(providerOrderId, now, order.id));
      await env.DB.batch(stmts);
    }
    return successResponse({ checkoutId: checkout?.id || null, orderId: order.id, payment: { providerOrderId, amount: total, currency: 'INR', keyId } });
  } catch (err) {
    console.error('Resume food payment error:', err);
    return errorResponse('SERVER_ERROR', 'Could not start the payment. Please try again.', 500);
  }
}

export async function handleVerifyFoodPayment(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const body = await request.json();
    const { 
      checkoutId, 
      orderId, 
      providerOrderId, 
      providerPaymentId, 
      providerSignature 
    } = body;

    if ((!checkoutId && !orderId) || !providerOrderId) {
      return errorResponse('BAD_REQUEST', 'Missing required order or payment credentials.', 400);
    }

    const now = Date.now();
    const isDevMock = env.PAYMENT_MODE === 'mock' && env.ENVIRONMENT === 'development';

    // Verify signature strictly on server
    if (!isDevMock) {
      if (!providerSignature || !providerPaymentId) {
        return errorResponse('BAD_REQUEST', 'Missing gateway signature or payment ID.', 400);
      }
      const provider = new PaymentProvider(await foodPaymentEnv(env));
      const isValid = await provider.verifySignature(providerOrderId, providerPaymentId, providerSignature);
      if (!isValid) {
        // Only ever touch the caller's OWN still-unpaid orders for this gateway order
        await cancelFailedPaymentForStudent(env.DB, studentId, providerOrderId);
        return errorResponse('BAD_REQUEST', 'Server-side payment signature verification failed.', 400);
      }
    }

    const paymentId = providerPaymentId || `mock_pay_${Date.now()}`;

    // Case 1: Verification for Parent Checkout
    if (checkoutId) {
      const checkout = await env.DB.prepare(`
        SELECT * FROM food_checkouts 
        WHERE (id = ? OR checkout_number = ?) AND student_id = ?
      `).bind(checkoutId, checkoutId, studentId).first();

      if (checkout) {
        // Bind the verified gateway order to THIS checkout (prevents replaying another order's payment proof)
        if (!checkout.razorpay_order_id || checkout.razorpay_order_id !== providerOrderId) {
          return errorResponse('BAD_REQUEST', 'Payment does not belong to this checkout.', 400);
        }

        const settled = await settleFoodPayment(env.DB, { checkoutId: checkout.id }, paymentId, 'payment_verified');
        const childOrders = { results: settled.orders };
        notifyStaffOfNewOrders(env, settled.orders);

        sendUnifiedNotification(env, {
          studentId,
          title: 'Payment Successful 🎉',
          body: `Payment of ₹${checkout.grand_total} received! Order #${checkout.checkout_number} is confirmed and sent to the counter.`,
          category: 'food',
          icon: 'Utensils',
          actionLabel: 'View Order',
          actionUrl: `/app/campus-food/orders/${checkout.id}`,
          dedupeKey: `food_paid_${checkout.id}`,
          relatedOrderId: checkout.id,
          data: { checkoutId: checkout.id, checkoutNumber: checkout.checkout_number }
        }).catch((e) => console.warn('[Food Payment Verified Notif Error]:', e.message));

        return successResponse({
          status: 'paid',
          paymentStatus: 'paid',
          checkoutId: checkout.id,
          checkoutNumber: checkout.checkout_number,
          orders: childOrders.results || [],
          message: 'Checkout payment verified successfully.'
        });
      }
    }

    // Case 2: Verification for Single Child Order (or fallback by orderId)
    const targetId = orderId || checkoutId;
    const order = await env.DB.prepare(`
      SELECT * FROM food_orders 
      WHERE (id = ? OR order_number = ?) AND student_id = ?
    `).bind(targetId, targetId, studentId).first();

    if (!order) {
      return errorResponse('NOT_FOUND', 'Food order not found.', 404);
    }

    if (order.payment_status === 'paid') {
      return successResponse({
        status: 'paid',
        message: 'Order payment already verified.',
        orderId: order.order_number,
      });
    }

    // Bind the verified gateway order to THIS order
    if (!order.razorpay_order_id || order.razorpay_order_id !== providerOrderId) {
      return errorResponse('BAD_REQUEST', 'Payment does not belong to this order.', 400);
    }

    // Settle the whole checkout if the order belongs to one, else just this order
    const settledSingle = await settleFoodPayment(
      env.DB,
      order.checkout_id ? { checkoutId: order.checkout_id } : { orderId: order.id },
      paymentId,
      'payment_verified'
    );
    // Issue unified collection ticket for Food Canteen (idempotent)
    try {
      await issueCollectionTicket(env.DB, {
        orderId: order.id,
        orderPublicId: order.order_number || order.id,
        businessType: 'food',
        vendorId: order.vendor_id,
        studentId
      });
    } catch (tktErr) {
      console.warn('Food ticket issuance error (non-fatal):', tktErr?.message);
    }

    notifyStaffOfNewOrders(env, settledSingle?.orders?.length ? settledSingle.orders : [order]);
    sendUnifiedNotification(env, {
      studentId,
      title: 'Payment Successful 🎉',
      body: `Payment of ₹${order.grand_total} received! Order #${order.order_number} is confirmed and sent to the counter.`,
      category: 'food',
      icon: 'Utensils',
      actionLabel: 'View Order',
      actionUrl: `/app/campus-food/orders/${order.checkout_id || order.id}`,
      dedupeKey: `food_paid_${order.id}`,
      relatedOrderId: order.id,
      data: { orderId: order.id, orderNumber: order.order_number }
    }).catch((e) => console.warn('[Food Payment Verified Notif Error]:', e.message));

    return successResponse({
      status: 'paid',
      paymentStatus: 'paid',
      orderStatus: 'confirmed',
      orderId: order.id,
      orderNumber: order.order_number,
      tokenNumber: order.token_number,
    });
  } catch (err) {
    console.error('Verify Food Payment Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify food payment.', 500);
  }
}

/**
 * 4. List Student's Food Orders (Separated strictly from Printing)
 * GET /api/food/orders
 */
export async function handleGetFoodOrders(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    await reconcileFoodPayments(env, { studentId }); // settle anything Razorpay already took but the phone never reported

    const url = new URL(request.url);
    const statusFilter = url.searchParams.get('status') || 'all';

    let conditions = ['student_id = ?'];
    let params = [studentId];
    // A visitor who got a new pass (re-registered or "Find my orders") still sees orders placed under their earlier passes
    if (context.user.isGuest && context.user.phone) {
      const mine = (await env.DB.prepare('SELECT id FROM kreya_guests WHERE phone = ? LIMIT 30').bind(context.user.phone).all()).results || [];
      const ids = [...new Set([studentId, ...mine.map((g) => g.id)])];
      conditions = [`student_id IN (${ids.map(() => '?').join(',')})`];
      params = ids;
    }

    if (statusFilter === 'active') {
      conditions.push("order_status IN ('confirmed', 'accepted', 'preparing')");
    } else if (statusFilter === 'ready_for_pickup') {
      conditions.push("order_status = 'ready_for_pickup'");
    } else if (statusFilter === 'completed') {
      conditions.push("order_status = 'completed'");
    } else if (statusFilter === 'cancelled') {
      conditions.push("order_status IN ('cancelled', 'rejected')");
    }

    const querySql = `
      SELECT * FROM food_orders 
      WHERE ${conditions.join(' AND ')}
      ORDER BY created_at DESC 
      LIMIT 100
    `;

    const ordersResult = await env.DB.prepare(querySql).bind(...params).all();
    const ordersList = (ordersResult.results || []).map((o) => (o.payment_method === 'CASH_AT_COUNTER' && o.payment_status !== 'paid' && o.order_status === 'payment_pending')
      ? { ...o, pickup_otp: null, pickup_qr_secret: null, token_number: null } // cash not collected yet: no token/code to show
      : o);

    // Batch fetch items for all orders in a single database roundtrip
    let populatedOrders = [];
    if (ordersList.length > 0) {
      const orderIds = ordersList.map((o) => o.id);
      const placeholders = orderIds.map(() => '?').join(',');
      const itemsRes = await env.DB.prepare(`
        SELECT * FROM food_order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC
      `).bind(...orderIds).all();

      const itemsByOrderId = {};
      for (const itm of itemsRes.results || []) {
        if (!itemsByOrderId[itm.order_id]) itemsByOrderId[itm.order_id] = [];
        itemsByOrderId[itm.order_id].push(itm);
      }

      populatedOrders = ordersList.map((ord) => ({
        ...ord,
        items: itemsByOrderId[ord.id] || [],
      }));
    }

    return successResponse({ orders: populatedOrders, total: populatedOrders.length });
  } catch (err) {
    console.error('Get Food Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food orders.', 500);
  }
}

/**
 * 5. Get Detailed Food Order by ID (Includes parent checkout & sibling child orders)
 * GET /api/food/orders/:id
 */
export async function handleGetFoodOrderById(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    if (context.user?.id) await reconcileFoodPayments(env, { studentId: context.user.id, limit: 3 });
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    // 1. Try finding in food_orders
    const order = await env.DB.prepare(`
      SELECT * FROM food_orders 
      WHERE (id = ? OR order_number = ?) AND student_id = ?
    `).bind(id, id, studentId).first();

    if (order) {
      const itemsResult = await env.DB.prepare(`
        SELECT * FROM food_order_items WHERE order_id = ?
      `).bind(order.id).all();

      let childOrders = [{ ...hideUnpaidCash(order), items: itemsResult.results || [] }];
      let parentCheckout = null;

      if (order.checkout_id) {
        parentCheckout = await env.DB.prepare(`
          SELECT * FROM food_checkouts WHERE id = ?
        `).bind(order.checkout_id).first();

        const siblings = await env.DB.prepare(`
          SELECT * FROM food_orders WHERE checkout_id = ? AND student_id = ? ORDER BY created_at ASC
        `).bind(order.checkout_id, studentId).all();

        const sibList = siblings.results || [];
        childOrders = [];
        if (sibList.length > 0) {
          const sibIds = sibList.map((s) => s.id);
          const placeholders = sibIds.map(() => '?').join(',');
          const sibItemsRes = await env.DB.prepare(`
            SELECT * FROM food_order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC
          `).bind(...sibIds).all();

          const sibItemsByOrderId = {};
          for (const item of sibItemsRes.results || []) {
            if (!sibItemsByOrderId[item.order_id]) sibItemsByOrderId[item.order_id] = [];
            sibItemsByOrderId[item.order_id].push(item);
          }

          childOrders = sibList.map((sib) => ({
            ...hideUnpaidCash(sib),
            items: sibItemsByOrderId[sib.id] || [],
          }));
        }
      }

      return successResponse({
        order: {
          ...hideUnpaidCash(order),
          items: itemsResult.results || [],
        },
        checkout: parentCheckout,
        childOrders,
      });
    }

    // 2. Try finding in food_checkouts (if student queried by checkout number)
    const checkout = await env.DB.prepare(`
      SELECT * FROM food_checkouts 
      WHERE (id = ? OR checkout_number = ?) AND student_id = ?
    `).bind(id, id, studentId).first();

    if (checkout) {
      const linkedOrders = await env.DB.prepare(`
        SELECT * FROM food_orders WHERE checkout_id = ? AND student_id = ? ORDER BY created_at ASC
      `).bind(checkout.id, studentId).all();

      const ordList = linkedOrders.results || [];
      let ordersWithItems = [];
      if (ordList.length > 0) {
        const ordIds = ordList.map((o) => o.id);
        const placeholders = ordIds.map(() => '?').join(',');
        const itmsRes = await env.DB.prepare(`
          SELECT * FROM food_order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC
        `).bind(...ordIds).all();

        const itmsByOrderId = {};
        for (const itm of itmsRes.results || []) {
          if (!itmsByOrderId[itm.order_id]) itmsByOrderId[itm.order_id] = [];
          itmsByOrderId[itm.order_id].push(itm);
        }

        ordersWithItems = ordList.map((ord) => ({
          ...hideUnpaidCash(ord),
          items: itmsByOrderId[ord.id] || [],
        }));
      }

      return successResponse({
        checkout,
        order: ordersWithItems[0] || null,
        childOrders: ordersWithItems,
      });
    }

    return errorResponse('NOT_FOUND', 'Food order not found.', 404);
  } catch (err) {
    console.error('Get Food Order Detail Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve food order details.', 500);
  }
}

/**
 * 5b. Get Food Checkout Session Details
 * GET /api/food/checkouts/:id
 */
export async function handleGetFoodCheckoutById(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const checkout = await env.DB.prepare(`
      SELECT * FROM food_checkouts 
      WHERE (id = ? OR checkout_number = ?) AND student_id = ?
    `).bind(id, id, studentId).first();

    if (!checkout) {
      return errorResponse('NOT_FOUND', 'Checkout session not found.', 404);
    }

    const linkedOrders = await env.DB.prepare(`
      SELECT * FROM food_orders WHERE checkout_id = ? ORDER BY created_at ASC
    `).bind(checkout.id).all();

    const ordersWithItems = [];
    for (const ord of linkedOrders.results || []) {
      const itms = await env.DB.prepare(`SELECT * FROM food_order_items WHERE order_id = ?`).bind(ord.id).all();
      ordersWithItems.push({ ...ord, items: itms.results || [] });
    }

    return successResponse({
      checkout: {
        ...checkout,
        orders: ordersWithItems.map((o) => ({ ...hideUnpaidCash(o), items: o.items })),
      }
    });
  } catch (err) {
    console.error('Get Food Checkout Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve checkout details.', 500);
  }
}

/**
 * 5c. Report Issue with Food Order (Part 12 Help & Support)
 * POST /api/food/orders/:id/issue
 */
export async function handleReportFoodOrderIssue(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const studentId = context.user.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);

    const body = await request.json();
    const { issueType, description } = body;

    if (!issueType || !description || !description.trim()) {
      return errorResponse('BAD_REQUEST', 'Please select an issue type and provide a description.', 400);
    }

    const order = await env.DB.prepare(`
      SELECT id, order_number, vendor_name FROM food_orders 
      WHERE (id = ? OR order_number = ?) AND student_id = ?
    `).bind(id, id, studentId).first();

    if (!order) {
      return errorResponse('NOT_FOUND', 'Food order not found.', 404);
    }

    const issueId = `fiss_${crypto.randomUUID().replace(/-/g, '')}`;
    const now = Date.now();

    await env.DB.prepare(`
      INSERT INTO food_order_issues (
        id, order_id, order_number, student_id, issue_type, description, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
    `).bind(issueId, order.id, order.order_number, studentId, issueType, description.trim(), now, now).run();

    return successResponse({
      issueId,
      orderNumber: order.order_number,
      message: `Your issue regarding order ${order.order_number} has been logged. Our campus dining team will resolve it promptly.`
    });
  } catch (err) {
    console.error('Report Food Order Issue Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to submit food support issue.', 500);
  }
}

/**
 * 6. Quick Pickup Verification & Collection Endpoint
 * POST /api/food/orders/:id/verify-pickup
 */
export async function handleVerifyFoodPickup(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const { credential } = body;

    if (!credential || typeof credential !== 'string') {
      return errorResponse('BAD_REQUEST', 'Missing pickup verification credential (OTP or QR secret).', 400);
    }

    const cleanCred = credential.trim();

    const order = await env.DB.prepare(`
      SELECT * FROM food_orders 
      WHERE id = ? OR order_number = ? OR pickup_qr_secret = ? OR (pickup_otp = ? AND (id = ? OR order_number = ?))
    `).bind(id, id, cleanCred, cleanCred, id, id).first();

    if (!order) {
      return errorResponse('NOT_FOUND', 'Food order matching this reference or credential was not found.', 404);
    }

    if (order.order_status === 'collected') {
      const collectedTime = order.collected_at ? new Date(order.collected_at).toLocaleTimeString() : 'earlier';
      return errorResponse('CONFLICT', `Order #${order.token_number} has ALREADY been collected at ${collectedTime}. Credentials cannot be reused.`, 409);
    }

    if (order.order_status === 'cancelled' || order.payment_status === 'refunded') {
      return errorResponse('BAD_REQUEST', `Order #${order.token_number} was cancelled. Cannot verify pickup.`, 400);
    }

    if (order.payment_method === 'ONLINE_UPI' && order.payment_status !== 'paid') {
      return errorResponse('PAYMENT_NOT_VERIFIED', 'Online payment not verified. Do not release order.', 402);
    }

    const matchesOtp = order.pickup_otp === cleanCred;
    const matchesQr = order.pickup_qr_secret === cleanCred;

    if (!matchesOtp && !matchesQr) {
      return errorResponse('FORBIDDEN', 'Invalid pickup credential. Credential does not match this order.', 403);
    }

    const now = Date.now();
    const isCashPayment = order.payment_method === 'CASH_AT_COUNTER';
    const newPaymentStatus = isCashPayment ? 'paid' : order.payment_status;

    await env.DB.prepare(`
      UPDATE food_orders 
      SET order_status = 'collected',
          payment_status = ?,
          collected_at = ?,
          updated_at = ?
      WHERE id = ?
    `).bind(newPaymentStatus, now, now, order.id).run();

    await recordFoodOrderStatusHistory(
      env.DB,
      order.id,
      order.order_status,
      'collected',
      'vendor_staff',
      context?.vendorId || 'vendor_staff',
      `Counter verification via ${cleanCred.length === 6 ? 'OTP' : 'QR_SECRET'}`
    );

    return successResponse({
      verified: true,
      orderStatus: 'collected',
      orderNumber: order.order_number,
      tokenNumber: order.token_number,
      collectedAt: now,
      paymentStatus: newPaymentStatus,
      message: `Pickup verified successfully for Token #${order.token_number}!`,
    });
  } catch (err) {
    console.error('Verify Food Pickup Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify food pickup.', 500);
  }
}

// ============================================================================
// VENDOR DASHBOARD & KITCHEN MANAGEMENT ENDPOINTS
// ============================================================================

/**
 * 7. Vendor Dashboard Aggregated Analytics
 * GET /api/food/vendor/dashboard
 */
export async function handleVendorGetDashboard(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);

    if (!vendorId) {
      return errorResponse('BAD_REQUEST', 'Invalid or missing vendor ID. ', 400);
    }

    // Today's start timestamp (00:00:00 local time)
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startTodayMs = startOfToday.getTime();

    // Query orders for this vendor
    const ordersResult = await env.DB.prepare(`
      SELECT * FROM food_orders 
      WHERE vendor_id = ? AND created_at >= ?
      ORDER BY created_at DESC
    `).bind(vendorId, startTodayMs).all();

    const orders = ordersResult.results || [];

    // Aggregations
    let todayOrdersCount = orders.length;
    let pendingCount = 0;
    let preparingCount = 0;
    let readyCount = 0;
    let completedCount = 0;
    let todaySales = 0;
    let onlinePaid = 0;
    let cashCollected = 0;
    let cashPending = 0;

    for (const ord of orders) {
      const status = (ord.order_status || '').toLowerCase();
      const pStatus = (ord.payment_status || '').toLowerCase();
      const pMethod = ord.payment_method;
      const amt = Number(ord.grand_total) || 0;

      if (status === 'confirmed' || status === 'payment_pending') pendingCount++;
      else if (status === 'preparing') preparingCount++;
      else if (status === 'ready' || status === 'ready_for_pickup') readyCount++;
      else if (status === 'collected') completedCount++;

      if (status === 'collected' || pStatus === 'paid') {
        todaySales += amt;
      }

      if (pMethod === 'ONLINE_UPI' && pStatus === 'paid') {
        onlinePaid += amt;
      } else if (pMethod === 'CASH_AT_COUNTER') {
        if (status === 'collected' || pStatus === 'paid') {
          cashCollected += amt;
        } else {
          cashPending += amt;
        }
      }
    }

    // Active menu items count
    const menuStats = await env.DB.prepare(`
      SELECT 
        COUNT(*) as totalItems,
        SUM(CASE WHEN is_available = 1 THEN 1 ELSE 0 END) as availableItems,
        SUM(CASE WHEN is_available = 0 OR stock = 0 THEN 1 ELSE 0 END) as soldOutItems
      FROM food_menu_items 
      WHERE vendor_id = ?
    `).bind(vendorId).first();

    const vendorInfo = Object.values(FOOD_VENDORS).find((v) => v.id === vendorId) || {
      id: vendorId,
      name: 'Campus Vendor',
      counterLocation: 'Campus Counter',
    };

    return successResponse({
      vendor: vendorInfo,
      stats: {
        todayOrders: todayOrdersCount,
        pendingOrders: pendingCount,
        preparingOrders: preparingCount,
        readyOrders: readyCount,
        completedOrders: completedCount,
        todaySales,
      },
      paymentSummary: {
        onlinePaid,
        cashCollected,
        cashPending,
        totalReconciled: onlinePaid + cashCollected,
      },
      menuSummary: {
        totalItems: menuStats?.totalItems || 0,
        availableItems: menuStats?.availableItems || 0,
        soldOutItems: menuStats?.soldOutItems || 0,
      },
    });
  } catch (err) {
    console.error('Vendor Dashboard Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor dashboard stats.', 500);
  }
}

/**
 * 8. Live Kitchen Order Queue
 * GET /api/food/vendor/orders
 */
export async function handleVendorGetOrders(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);

    if (!vendorId) {
      return errorResponse('BAD_REQUEST', 'Invalid or missing vendor ID.', 400);
    }

    const filterStatus = url.searchParams.get('status') || 'all';
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10), 100);

    let query = `SELECT * FROM food_orders WHERE vendor_id = ?`;
    const params = [vendorId];

    if (filterStatus !== 'all') {
      query += ` AND order_status = ?`;
      params.push(filterStatus);
    }

    query += ` ORDER BY created_at DESC LIMIT ?`;
    params.push(limit);

    const ordersResult = await env.DB.prepare(query).bind(...params).all();
    const orders = ordersResult.results || [];

    // Batch fetch items for all vendor orders in a single database roundtrip
    let enrichedOrders = [];
    if (orders.length > 0) {
      const orderIds = orders.map((o) => o.id);
      const placeholders = orderIds.map(() => '?').join(',');
      const itemsRes = await env.DB.prepare(`
        SELECT * FROM food_order_items WHERE order_id IN (${placeholders}) ORDER BY created_at ASC
      `).bind(...orderIds).all();

      const itemsByOrderId = {};
      for (const itm of itemsRes.results || []) {
        if (!itemsByOrderId[itm.order_id]) itemsByOrderId[itm.order_id] = [];
        itemsByOrderId[itm.order_id].push(itm);
      }

      enrichedOrders = orders.map((ord) => ({
        ...ord,
        items: itemsByOrderId[ord.id] || [],
      }));
    }

    return successResponse({
      vendorId,
      orders: enrichedOrders,
    });
  } catch (err) {
    console.error('Vendor Get Orders Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve vendor kitchen queue.', 500);
  }
}

/**
 * 9. Kitchen Status Transition
 * PATCH /api/food/vendor/orders/:id/status
 */
export async function handleVendorUpdateOrderStatus(request, env, context, orderId) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const body = await request.json();
    const vendorId = resolveVendorId(request, url, body, context);
    const rawTargetStatus = body.status;
    const allowedStatuses = ['confirmed', 'preparing', 'ready', 'ready_for_pickup', 'collected', 'cancelled'];
    if (!rawTargetStatus || !allowedStatuses.includes(rawTargetStatus)) {
      return errorResponse('BAD_REQUEST', `Invalid order status. Allowed: ${allowedStatuses.join(', ')}`, 400);
    }
    const targetStatus = (rawTargetStatus === 'ready' || rawTargetStatus === 'ready_for_pickup') ? 'ready_for_pickup' : rawTargetStatus;

    // 1. Verify vendor ownership
    const order = await env.DB.prepare(`
      SELECT * FROM food_orders WHERE id = ? OR order_number = ?
    `).bind(orderId, orderId).first();

    if (!order) {
      return errorResponse('NOT_FOUND', 'Order not found.', 404);
    }

    if (order.vendor_id !== vendorId) {
      return errorResponse('FORBIDDEN', 'Access denied. You can only update orders belonging to your counter.', 403);
    }

    // 2. Validate state transition
    const currStatus = order.order_status;
    if (currStatus === 'collected' && targetStatus !== 'collected') {
      return errorResponse('CONFLICT', 'Order has already been collected. Status cannot be modified.', 409);
    }
    if (currStatus === 'cancelled') {
      return errorResponse('CONFLICT', 'Order is cancelled and cannot transition to other stages.', 409);
    }

    // Unpaid online orders must never be prepared/served
    if (currStatus === 'payment_pending' && targetStatus !== 'cancelled') {
      return errorResponse('CONFLICT', 'This order is still awaiting online payment and cannot be processed yet.', 409);
    }
    // No refund system: an order that was paid online is always served, never cancelled
    if (targetStatus === 'cancelled' && order.payment_status === 'paid' && order.payment_method === 'ONLINE_UPI') {
      return errorResponse('CONFLICT', 'This order was already paid online and cannot be cancelled. Please prepare and hand it over.', 409);
    }
    // Forward-only kitchen flow (same-status re-submits are treated as no-ops)
    const FLOW = ['confirmed', 'preparing', 'ready_for_pickup', 'collected'];
    if (targetStatus !== 'cancelled' && targetStatus !== currStatus) {
      const from = FLOW.indexOf(currStatus);
      const to = FLOW.indexOf(targetStatus);
      if (from === -1 || to === -1 || to < from) {
        return errorResponse('CONFLICT', `Invalid status change: ${currStatus} -> ${targetStatus}.`, 409);
      }
    }

    const now = Date.now();
    const stmts = [];

    // If cancelled, restore item stock!
    if (targetStatus === 'cancelled' && currStatus !== 'cancelled') {
      const items = await env.DB.prepare(`SELECT product_id, quantity FROM food_order_items WHERE order_id = ?`).bind(order.id).all();
      for (const it of items.results || []) {
        stmts.push(env.DB.prepare(`
          UPDATE food_menu_items 
          SET stock = stock + ?, is_available = CASE WHEN stock <= 0 THEN 1 ELSE is_available END, updated_at = ? 
          WHERE id = ?
        `).bind(it.quantity, now, it.product_id));

        stmts.push(env.DB.prepare(`
          INSERT INTO food_inventory_logs (id, vendor_id, product_id, change_amount, new_stock, reason, created_at)
          VALUES (?, ?, ?, ?, (SELECT stock FROM food_menu_items WHERE id = ?), 'order_cancelled', ?)
        `).bind(`fil_${crypto.randomUUID().slice(0, 8)}`, vendorId, it.product_id, it.quantity, it.product_id, now));
      }
    }

    stmts.push(env.DB.prepare(`
      UPDATE food_orders 
      SET order_status = ?, updated_at = ?
      WHERE id = ?
    `).bind(targetStatus, now, order.id));

    // Record order status history
    const fshId = `fsh_${crypto.randomUUID().replace(/-/g, '')}`;
    stmts.push(env.DB.prepare(`
      INSERT INTO food_order_status_history (id, order_id, from_status, to_status, actor_type, actor_id, reason, created_at)
      VALUES (?, ?, ?, ?, 'vendor', ?, ?, ?)
    `).bind(fshId, order.id, currStatus, targetStatus, vendorId, body.reason || 'Kitchen stage transition', now));

    await env.DB.batch(stmts);
    if (targetStatus === 'cancelled' && currStatus !== 'cancelled') await refundCoinsForOrder(env.DB, order.id);

    // Audit log
    await logVendorAudit(env.DB, vendorId, 'status_transition', {
      orderId: order.id,
      orderNumber: order.order_number,
      tokenNumber: order.token_number,
      fromStatus: currStatus,
      toStatus: targetStatus,
    });

    // Push notification to student on status change
    if (currStatus !== targetStatus && order.student_id) {
      const destinationUrl = `/app/campus-food/orders/${order.checkout_id || order.id}`;
      let title = 'Order Update';
      let msg = `Your food order #${order.order_number} status changed to ${targetStatus}.`;

      if (targetStatus === 'preparing') {
        title = 'Kitchen Preparing 👨‍🍳';
        msg = `Your food order #${order.order_number} is being prepared at the counter.`;
      } else if (targetStatus === 'ready_for_pickup') {
        title = 'Your Order Is Ready! 🔔';
        msg = `Order #${order.order_number} (Token: ${order.token_number}) is ready for pickup!`;
      } else if (targetStatus === 'collected') {
        title = 'Order Collected ✅';
        msg = `Thank you for dining with BLINTZY! Enjoy your meal.`;
      } else if (targetStatus === 'cancelled') {
        title = 'Order Cancelled ❌';
        msg = `Your food order #${order.order_number} has been cancelled.`;
      }

      sendUnifiedNotification(env, {
        studentId: order.student_id,
        title,
        body: msg,
        category: 'food',
        icon: 'Utensils',
        actionLabel: 'View Order',
        actionUrl: destinationUrl,
        dedupeKey: `food_status_${order.id}_${targetStatus}`,
        relatedOrderId: order.id,
        data: { orderId: order.id, orderNumber: order.order_number, status: targetStatus }
      }).catch((e) => console.warn('[Unified Food Notif Error]:', e.message));
    }

    return successResponse({
      success: true,
      orderId: order.order_number,
      orderStatus: targetStatus,
      previousStatus: currStatus,
      currentStatus: targetStatus,
      updatedAt: now,
    });
  } catch (err) {
    console.error('Vendor Update Order Status Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update order status.', 500);
  }
}

/**
 * 10. Vendor Menu Listing
 * GET /api/food/vendor/menu
 */
export async function handleVendorGetMenu(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);

    if (!vendorId) {
      return errorResponse('BAD_REQUEST', 'Invalid or missing vendor ID.', 400);
    }

    const mealType = url.searchParams.get('mealType') || 'all';
    let query = `SELECT * FROM food_menu_items WHERE vendor_id = ?`;
    const params = [vendorId];

    if (mealType !== 'all') {
      query += ` AND (meal_type = ? OR meal_type = 'all_day')`;
      params.push(mealType);
    }

    query += ` ORDER BY category_id, name ASC`;

    const menuResult = await env.DB.prepare(query).bind(...params).all();

    const itemRatings = await getItemRatingMap(env.DB);
    return successResponse({
      vendorId,
      menu: (menuResult.results || []).map((m) => ({ ...m, rating: itemRatings[m.id]?.avg ?? null, rating_count: itemRatings[m.id]?.count ?? 0 })),
    });
  } catch (err) {
    console.error('Vendor Get Menu Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch vendor menu.', 500);
  }
}

/**
 * 11. Add Food Product
 * POST /api/food/vendor/menu
 */
export async function handleVendorCreateMenuItem(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const body = await request.json();
    const vendorId = resolveVendorId(request, url, body, context);

    if (!vendorId) {
      return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);
    }

    const { name, description, price, categoryId, dietary, image, stock, mealType } = body;

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      return errorResponse('BAD_REQUEST', 'Product name must be at least 2 characters.', 400);
    }

    const numPrice = Number(price);
    if (isNaN(numPrice) || numPrice <= 0) {
      return errorResponse('BAD_REQUEST', 'Price must be a positive number.', 400);
    }

    if (!categoryId) {
      return errorResponse('BAD_REQUEST', 'Category ID is required.', 400);
    }

    if (!dietary || !['veg', 'non-veg', 'egg'].includes(dietary)) {
      return errorResponse('BAD_REQUEST', 'Dietary must be veg, non-veg, or egg.', 400);
    }

    const now = Date.now();
    const newId = `food_${categoryId.slice(0, 2)}_${Date.now().toString().slice(-5)}`;
    const finalStock = Number(stock) || 50;
    const finalMealType = mealType || 'all_day';
    await ensurePreorderColumn(env.DB);
    const preParsed = parsePreorderPrice(body.preorderPrice, numPrice);
    if (preParsed.error) return errorResponse('BAD_REQUEST', preParsed.error, 400);

    await env.DB.prepare(`
      INSERT INTO food_menu_items (
        id, vendor_id, name, description, price, preorder_price, category_id, dietary,
        image, is_available, stock, meal_type, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
    `).bind(
      newId, vendorId, name.trim(), description?.trim() || '', numPrice, preParsed.skip ? null : preParsed.value,
      categoryId, dietary, image || '/images/banners/banner_campus_food.webp',
      finalStock, finalMealType, now, now
    ).run();

    await logVendorAudit(env.DB, vendorId, 'create_menu_item', {
      itemId: newId,
      name: name.trim(),
      price: numPrice,
    });

    invalidateFoodProductsCache();

    invalidateCachePrefix('food:products:');
    return successResponse({
      success: true,
      item: {
        id: newId,
        vendor_id: vendorId,
        name: name.trim(),
        price: numPrice,
        category_id: categoryId,
        dietary,
        stock: finalStock,
        meal_type: finalMealType,
      },
    });
  } catch (err) {
    console.error('Vendor Create Menu Item Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create menu item.', 500);
  }
}

/**
 * 12. Edit Food Product
 * PUT /api/food/vendor/menu/:id
 */
export async function handleVendorUpdateMenuItem(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const body = await request.json();
    const vendorId = resolveVendorId(request, url, body, context);

    const existing = await env.DB.prepare(`
      SELECT * FROM food_menu_items WHERE id = ? AND vendor_id = ?
    `).bind(id, vendorId).first();

    if (!existing) {
      return errorResponse('NOT_FOUND', 'Menu item not found or does not belong to your counter.', 404);
    }

    const { name, description, price, categoryId, dietary, image, stock, isAvailable, mealType } = body;

    const numPrice = price !== undefined ? Number(price) : existing.price;
    const numStock = stock !== undefined ? Number(stock) : existing.stock;
    const now = Date.now();
    await ensurePreorderColumn(env.DB);
    const preUpd = body.preorderPrice !== undefined ? parsePreorderPrice(body.preorderPrice, numPrice) : ((await env.DB.prepare('SELECT preorder_price FROM food_menu_items WHERE id = ?').bind(id).first())?.preorder_price > numPrice ? { error: 'Event day price cannot be lower than the pre-order price. Lower or clear the pre-order price first.' } : { skip: true });
    if (preUpd.error) return errorResponse('BAD_REQUEST', preUpd.error, 400);

    await env.DB.prepare(`
      UPDATE food_menu_items 
      SET name = ?, description = ?, price = ?, category_id = ?, dietary = ?,
          image = ?, stock = ?, is_available = ?, meal_type = ?, updated_at = ?
      WHERE id = ? AND vendor_id = ?
    `).bind(
      name?.trim() || existing.name,
      description !== undefined ? description.trim() : existing.description,
      numPrice,
      categoryId || existing.category_id,
      dietary || existing.dietary,
      image || existing.image,
      numStock,
      isAvailable !== undefined ? (isAvailable ? 1 : 0) : existing.is_available,
      mealType || existing.meal_type,
      now,
      id,
      vendorId
    ).run();
    if (!preUpd.skip) await env.DB.prepare('UPDATE food_menu_items SET preorder_price = ? WHERE id = ? AND vendor_id = ?').bind(preUpd.value, id, vendorId).run();

    await logVendorAudit(env.DB, vendorId, 'update_menu_item', {
      itemId: id,
      updates: body,
    });

    invalidateFoodProductsCache();

    invalidateCachePrefix('food:products:');
    return successResponse({
      success: true,
      message: 'Product updated successfully.',
    });
  } catch (err) {
    console.error('Vendor Update Menu Item Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update menu item.', 500);
  }
}

/**
 * 13. Quick Toggle Availability (In Stock / Sold Out)
 * PATCH /api/food/vendor/menu/:id/toggle-availability
 */
export async function handleVendorToggleAvailability(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const body = await request.json();
    const vendorId = resolveVendorId(request, url, body, context);
    const { isAvailable } = body;

    const now = Date.now();
    let newStatus;
    if (typeof isAvailable === 'boolean') {
      newStatus = isAvailable ? 1 : 0;
      const result = await env.DB.prepare(`
        UPDATE food_menu_items 
        SET is_available = ?, updated_at = ?
        WHERE id = ? AND vendor_id = ?
      `).bind(newStatus, now, id, vendorId).run();

      if (result.meta.changes === 0) {
        return errorResponse('NOT_FOUND', 'Item not found for this vendor.', 404);
      }
    } else {
      const result = await env.DB.prepare(`
        UPDATE food_menu_items 
        SET is_available = (CASE WHEN is_available = 1 THEN 0 ELSE 1 END), updated_at = ?
        WHERE id = ? AND vendor_id = ?
      `).bind(now, id, vendorId).run();

      if (result.meta.changes === 0) {
        return errorResponse('NOT_FOUND', 'Item not found for this vendor.', 404);
      }
      const item = await env.DB.prepare(`SELECT is_available FROM food_menu_items WHERE id = ?`).bind(id).first();
      newStatus = item ? item.is_available : 1;
    }

    await logVendorAudit(env.DB, vendorId, 'toggle_availability', {
      itemId: id,
      isAvailable: Boolean(newStatus),
    });

    invalidateFoodProductsCache();

    return successResponse({
      success: true,
      id,
      isAvailable: Boolean(newStatus),
    });
  } catch (err) {
    console.error('Toggle Availability Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to toggle product availability.', 500);
  }
}

/**
 * 14. Adjust Available Stock & Log History
 * PATCH /api/food/vendor/inventory/update-stock
 */
export async function handleVendorUpdateStock(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const body = await request.json();
    const vendorId = resolveVendorId(request, url, body, context);
    const { productId, newStock, reason } = body;

    if (!productId || newStock === undefined) {
      return errorResponse('BAD_REQUEST', 'productId and newStock are required.', 400);
    }

    const stockNum = Math.max(0, parseInt(newStock, 10));

    const existing = await env.DB.prepare(`
      SELECT * FROM food_menu_items WHERE id = ? AND vendor_id = ?
    `).bind(productId, vendorId).first();

    if (!existing) {
      return errorResponse('NOT_FOUND', 'Menu item not found for this vendor.', 404);
    }

    const diff = stockNum - existing.stock;
    const now = Date.now();
    const isAvailable = stockNum > 0 ? 1 : 0;

    const stmts = [
      env.DB.prepare(`
        UPDATE food_menu_items 
        SET stock = ?, is_available = ?, updated_at = ?
        WHERE id = ? AND vendor_id = ?
      `).bind(stockNum, isAvailable, now, productId, vendorId),

      env.DB.prepare(`
        INSERT INTO food_inventory_logs (
          id, vendor_id, product_id, change_amount, new_stock, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(
        `fil_${crypto.randomUUID().slice(0, 8)}`,
        vendorId,
        productId,
        diff,
        stockNum,
        reason || 'manual_adjustment',
        now
      ),
    ];

    await env.DB.batch(stmts);

    await logVendorAudit(env.DB, vendorId, 'inventory_adjustment', {
      productId,
      oldStock: existing.stock,
      newStock: stockNum,
      reason: reason || 'manual_adjustment',
    });

    invalidateFoodProductsCache();

    return successResponse({
      success: true,
      productId,
      stock: stockNum,
      isAvailable: isAvailable === 1,
    });
  } catch (err) {
    console.error('Update Stock Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update inventory stock.', 500);
  }
}

/**
 * 15. Vendor Pickup Verification Endpoint
 * POST /api/food/vendor/verify-pickup
 */
export async function handleVendorVerifyPickup(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const body = await request.json();
    const vendorId = resolveVendorId(request, url, body, context);
    const { credential } = body;

    if (!credential || typeof credential !== 'string') {
      return errorResponse('BAD_REQUEST', 'Missing pickup credential (OTP or QR secret).', 400);
    }

    const cleanCred = credential.trim();

    // 1. Locate order by credential (QR Secret or OTP ONLY — never guessable order_number)
    const order = await env.DB.prepare(`
      SELECT * FROM food_orders 
      WHERE pickup_qr_secret = ? OR pickup_otp = ?
    `).bind(cleanCred, cleanCred).first();

    if (!order) {
      return errorResponse('NOT_FOUND', 'No food order matches this pickup code.', 404);
    }

    // 2. Strict Vendor Isolation Verification
    if (order.vendor_id !== vendorId) {
      return errorResponse(
        'FORBIDDEN',
        `Access Denied: This order belongs to "${order.vendor_name}" at ${order.counter_location}. Please direct the student to their designated counter.`,
        403
      );
    }

    // 3. Prevent Replay / Credential Reuse
    if (order.order_status === 'collected') {
      const collectedTime = order.collected_at ? new Date(order.collected_at).toLocaleTimeString() : 'earlier';
      return errorResponse(
        'CONFLICT',
        `Order #${order.token_number} (${order.order_number}) has ALREADY been collected at ${collectedTime}. Credentials cannot be reused.`,
        409
      );
    }

    if (order.order_status === 'cancelled' || order.payment_status === 'refunded') {
      return errorResponse('BAD_REQUEST', `Order #${order.token_number} was cancelled. Cannot verify pickup.`, 400);
    }

    if (order.payment_method === 'ONLINE_UPI' && order.payment_status !== 'paid') {
      return errorResponse('PAYMENT_NOT_VERIFIED', 'Online payment not verified. Do not release order.', 402);
    }

    const now = Date.now();
    const isCashPayment = order.payment_method === 'CASH_AT_COUNTER';
    const newPaymentStatus = isCashPayment ? 'paid' : order.payment_status;

    await env.DB.prepare(`
      UPDATE food_orders 
      SET order_status = 'collected',
          payment_status = ?,
          collected_at = ?,
          updated_at = ?
      WHERE id = ?
    `).bind(newPaymentStatus, now, now, order.id).run();

    await recordFoodOrderStatusHistory(
      env.DB,
      order.id,
      order.order_status,
      'collected',
      'vendor_staff',
      vendorId,
      `Counter verification via ${cleanCred.length === 4 ? 'OTP' : 'QR_SECRET'}`
    );

    await logVendorAudit(env.DB, vendorId, 'pickup_verified', {
      orderId: order.id,
      orderNumber: order.order_number,
      tokenNumber: order.token_number,
      credentialUsed: cleanCred.length === 4 ? 'OTP' : 'QR_SECRET',
    });

    return successResponse({
      verified: true,
      orderStatus: 'collected',
      orderNumber: order.order_number,
      tokenNumber: order.token_number,
      studentName: order.student_name,
      grandTotal: order.grand_total,
      paymentMethod: order.payment_method,
      paymentStatus: newPaymentStatus,
      collectedAt: now,
      message: `Pickup verified successfully for Token #${order.token_number}!`,
    });
  } catch (err) {
    console.error('Vendor Verify Pickup Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to verify pickup credential.', 500);
  }
}

// ============================================================================
// STEP 10: VENDOR PLATFORM ENTERPRISE MODULES (STAFF, INVENTORY, SETTINGS)
// ============================================================================

let vendorPlatformTablesInitialized = false;

export async function ensureVendorPlatformTables(db) {
  if (vendorPlatformTablesInitialized) return;
  try {
    // 0. Ensure all onboarding and enterprise columns exist on food_vendors
    const vendorColumns = [
      "ALTER TABLE food_vendors ADD COLUMN vendor_type TEXT DEFAULT 'canteen'",
      "ALTER TABLE food_vendors ADD COLUMN owner_name TEXT",
      "ALTER TABLE food_vendors ADD COLUMN owner_email TEXT",
      "ALTER TABLE food_vendors ADD COLUMN owner_phone TEXT",
      "ALTER TABLE food_vendors ADD COLUMN logo_url TEXT",
      "ALTER TABLE food_vendors ADD COLUMN banner_url TEXT",
      "ALTER TABLE food_vendors ADD COLUMN onboarding_status TEXT DEFAULT 'approved'",
      "ALTER TABLE food_vendors ADD COLUMN onboarding_step INTEGER DEFAULT 10",
      "ALTER TABLE food_vendors ADD COLUMN payment_config TEXT",
      "ALTER TABLE food_vendors ADD COLUMN rejection_reason TEXT",
      "ALTER TABLE food_vendors ADD COLUMN approved_by TEXT",
      "ALTER TABLE food_vendors ADD COLUMN approved_at INTEGER",
      "ALTER TABLE food_vendors ADD COLUMN is_accepting_orders INTEGER DEFAULT 1",
      "ALTER TABLE food_vendors ADD COLUMN announcement TEXT",
      "ALTER TABLE food_vendors ADD COLUMN temporary_closure_reason TEXT",
      "ALTER TABLE food_vendors ADD COLUMN auto_accept_orders INTEGER DEFAULT 0",
      "ALTER TABLE food_vendors ADD COLUMN pickup_tested INTEGER DEFAULT 1",
      "ALTER TABLE food_vendors ADD COLUMN event_scope TEXT",
      "ALTER TABLE food_vendors ADD COLUMN stall_tagline TEXT",
      "ALTER TABLE food_vendors ADD COLUMN stall_cuisine TEXT",
      "ALTER TABLE food_vendors ADD COLUMN stall_sort INTEGER DEFAULT 0",
      "ALTER TABLE food_vendors ADD COLUMN stall_code TEXT"
    ];
    for (const sql of vendorColumns) {
      try { await db.prepare(sql).run(); } catch {}
    }

    // Ensure default vendors have valid types & approved onboarding
    try {
      await db.prepare(`
        UPDATE food_vendors 
        SET vendor_type = 'canteen', onboarding_status = 'approved', onboarding_step = 10,
            owner_name = COALESCE(owner_name, 'Ramesh Kumar'),
            owner_email = COALESCE(owner_email, 'ramesh.canteen@campus.blintzy.com'),
            owner_phone = COALESCE(owner_phone, '+91 98765 43210'),
            pickup_tested = 1,
            payment_config = COALESCE(payment_config, '{"upi_id":"canteen@upi","bank_account":"•••• 4821","ifsc":"HDFC0001248","accepted_methods":["ONLINE_UPI","PAY_AT_COUNTER"]}')
        WHERE id = 'vendor_canteen_stall'
      `).run();
    } catch {}

    // 1. Food Vendor Staff Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_vendor_staff (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL,
        phone TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_staff_vendor ON food_vendor_staff(vendor_id)`).run();

    // 3. Food Ingredients Table
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS food_ingredients (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        current_stock REAL NOT NULL DEFAULT 0,
        unit TEXT NOT NULL,
        low_stock_threshold REAL NOT NULL DEFAULT 10,
        daily_consumption REAL NOT NULL DEFAULT 0,
        last_restocked_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_food_ing_vendor ON food_ingredients(vendor_id)`).run();

    // Demo staff are for dev & staging only — never seed fake data into production
    // On Cloudflare Workers process.env is empty (settings arrive on the env binding), so the old check wrongly looked like "not production".
    // Workers is never a place for demo data: treat it as production.
    const onWorkers = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
    const isProductionRuntime = onWorkers || (typeof process !== 'undefined' && process.env &&
      (process.env.ENVIRONMENT === 'production' ||
        (process.env.VERCEL === '1' && process.env.ENVIRONMENT !== 'development' && process.env.BLINTZY_ENV !== 'staging')));
    const staffCount = await db.prepare("SELECT COUNT(*) as count FROM food_vendor_staff").first();
    const now = Date.now();
    if (!isProductionRuntime && (!staffCount || staffCount.count === 0)) {
      const defaultStaff = [
        { id: 'staff_cs_01', vendor_id: 'vendor_canteen_stall', name: 'Ramesh Kumar', email: 'ramesh.canteen@campus.blintzy.com', role: 'owner', phone: '+91 98765 43210' },
        { id: 'staff_cs_02', vendor_id: 'vendor_canteen_stall', name: 'Suresh Rao', email: 'suresh.kitchen@campus.blintzy.com', role: 'kitchen_staff', phone: '+91 98765 43212' },
        { id: 'staff_cs_03', vendor_id: 'vendor_canteen_stall', name: 'Anil Sharma', email: 'anil.counter@campus.blintzy.com', role: 'counter_staff', phone: '+91 98765 43213' },
      ];
      for (const s of defaultStaff) {
        await db.prepare(`
          INSERT INTO food_vendor_staff (id, vendor_id, name, email, role, phone, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
        `).bind(s.id, s.vendor_id, s.name, s.email, s.role, s.phone, now, now).run();
      }
    }

    // Seed default ingredients if empty
    const ingCount = await db.prepare("SELECT COUNT(*) as count FROM food_ingredients").first();
    if (!ingCount || ingCount.count === 0) {
      const defaultIngredients = [
        { id: 'ing_08', vendor_id: 'vendor_canteen_stall', name: 'Burger Buns & Patties', category: 'bakery', current_stock: 85, unit: 'units', low_stock_threshold: 25, daily_consumption: 20 },
        { id: 'ing_09', vendor_id: 'vendor_canteen_stall', name: 'Mozzarella Cheese Blend', category: 'dairy', current_stock: 18, unit: 'kg', low_stock_threshold: 5, daily_consumption: 4 },
        { id: 'ing_10', vendor_id: 'vendor_canteen_stall', name: 'Hakka Noodles Packets', category: 'grains', current_stock: 60, unit: 'packets', low_stock_threshold: 15, daily_consumption: 15 },
      ];
      for (const ing of defaultIngredients) {
        await db.prepare(`
          INSERT INTO food_ingredients (
            id, vendor_id, name, category, current_stock, unit, low_stock_threshold,
            daily_consumption, last_restocked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          ing.id, ing.vendor_id, ing.name, ing.category, ing.current_stock, ing.unit,
          ing.low_stock_threshold, ing.daily_consumption, now, now, now
        ).run();
      }
    }

    vendorPlatformTablesInitialized = true;
  } catch (err) {
    console.error('Failed to ensure vendor platform tables:', err);
  }
}

/**
 * Vendor Identity & Profile Resolution
 * GET /api/food/vendor/me
 */
export async function handleVendorGetMe(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const vendor = await env.DB.prepare(`
      SELECT * FROM food_vendors WHERE id = ?
    `).bind(vendorId).first();


    return successResponse({
      vendor: {
        id: vendorId,
        name: vendor?.name || 'Campus Canteen Stall',
        counter_location: vendor?.counter_location || 'Counter 1 (Main Food Court)',
        contact: vendor?.contact || '+91 98765 43210',
        status: vendor?.status || 'active',
        opening_hours: vendor?.opening_hours || '8:00 AM - 10:00 PM',
        vendor_type: 'canteen',
        role: 'owner',
        is_accepting_orders: 1,
        announcement: 'Flash Deal: 10% off on all Burgers & Cold Drinks today!',
      }
    });
  } catch (err) {
    console.error('Vendor Get Me Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve vendor profile', 500);
  }
}

/**
 * Vendor Staff Management
 * GET /api/food/vendor/staff
 */
export async function handleVendorGetStaff(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const rows = await env.DB.prepare(`
      SELECT * FROM food_vendor_staff 
      WHERE vendor_id = ? 
      ORDER BY created_at ASC
    `).bind(vendorId).all();

    return successResponse({ staff: rows.results || [] });
  } catch (err) {
    console.error('Vendor Get Staff Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve vendor staff', 500);
  }
}

/**
 * POST /api/food/vendor/staff
 */
export async function handleVendorCreateStaff(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const { name, email, role, phone } = body;
    if (!name || !email || !role) {
      return errorResponse('BAD_REQUEST', 'Name, email and role are required.', 400);
    }

    const id = `staff_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = Date.now();

    await env.DB.prepare(`
      INSERT INTO food_vendor_staff (id, vendor_id, name, email, role, phone, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).bind(id, vendorId, name.trim(), email.trim().toLowerCase(), role, phone?.trim() || null, now, now).run();

    await logVendorAudit(env.DB, vendorId, 'staff_created', { staffId: id, name, role, email });

    return successResponse({
      staff: { id, vendor_id: vendorId, name, email, role, phone, status: 'active', created_at: now }
    });
  } catch (err) {
    console.error('Vendor Create Staff Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create staff account', 500);
  }
}

/**
 * PATCH /api/food/vendor/staff/:id
 */
export async function handleVendorUpdateStaff(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const existing = await env.DB.prepare(`
      SELECT * FROM food_vendor_staff WHERE id = ? AND vendor_id = ?
    `).bind(id, vendorId).first();

    if (!existing) return errorResponse('NOT_FOUND', 'Staff member not found for this vendor.', 404);

    const now = Date.now();
    const name = body.name?.trim() || existing.name;
    const role = body.role || existing.role;
    const phone = body.phone !== undefined ? body.phone : existing.phone;
    const status = body.status || existing.status;

    await env.DB.prepare(`
      UPDATE food_vendor_staff 
      SET name = ?, role = ?, phone = ?, status = ?, updated_at = ?
      WHERE id = ? AND vendor_id = ?
    `).bind(name, role, phone, status, now, id, vendorId).run();

    await logVendorAudit(env.DB, vendorId, 'staff_updated', { staffId: id, name, role, status });

    return successResponse({
      staff: { ...existing, name, role, phone, status, updated_at: now }
    });
  } catch (err) {
    console.error('Vendor Update Staff Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update staff member', 500);
  }
}

/**
 * DELETE /api/food/vendor/staff/:id
 */
export async function handleVendorDeleteStaff(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const res = await env.DB.prepare(`
      DELETE FROM food_vendor_staff WHERE id = ? AND vendor_id = ?
    `).bind(id, vendorId).run();

    if (res.meta.changes === 0) {
      return errorResponse('NOT_FOUND', 'Staff member not found for this vendor.', 404);
    }

    await logVendorAudit(env.DB, vendorId, 'staff_deleted', { staffId: id });
    return successResponse({ deleted: true, id });
  } catch (err) {
    console.error('Vendor Delete Staff Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to delete staff member', 500);
  }
}

/**
 * Food Inventory & Ingredients
 * GET /api/food/vendor/ingredients
 */
export async function handleVendorGetIngredients(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const rows = await env.DB.prepare(`
      SELECT * FROM food_ingredients WHERE vendor_id = ? ORDER BY category ASC, name ASC
    `).bind(vendorId).all();

    return successResponse({ ingredients: rows.results || [] });
  } catch (err) {
    console.error('Vendor Get Ingredients Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve ingredients', 500);
  }
}

/**
 * POST /api/food/vendor/ingredients
 */
export async function handleVendorCreateIngredient(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const { name, category, current_stock, unit, low_stock_threshold } = body;
    if (!name || !category || !unit) {
      return errorResponse('BAD_REQUEST', 'Name, category, and unit are required.', 400);
    }

    const id = `ing_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = Date.now();

    await env.DB.prepare(`
      INSERT INTO food_ingredients (
        id, vendor_id, name, category, current_stock, unit, low_stock_threshold,
        daily_consumption, last_restocked_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `).bind(
      id, vendorId, name.trim(), category.trim(), Number(current_stock) || 0,
      unit.trim(), Number(low_stock_threshold) || 10, now, now, now
    ).run();

    await logVendorAudit(env.DB, vendorId, 'ingredient_created', { id, name, category, current_stock });
    return successResponse({ ingredient: { id, name, category, current_stock: Number(current_stock) || 0, unit } });
  } catch (err) {
    console.error('Vendor Create Ingredient Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to create ingredient', 500);
  }
}

/**
 * PATCH /api/food/vendor/ingredients/:id/stock
 */
export async function handleVendorUpdateIngredientStock(request, env, context, id) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const existing = await env.DB.prepare(`
      SELECT * FROM food_ingredients WHERE id = ? AND vendor_id = ?
    `).bind(id, vendorId).first();

    if (!existing) return errorResponse('NOT_FOUND', 'Ingredient not found for this vendor.', 404);

    const now = Date.now();
    let newStock = existing.current_stock;

    if (body.new_stock !== undefined) {
      newStock = Number(body.new_stock);
    } else if (body.change_amount !== undefined) {
      newStock = existing.current_stock + Number(body.change_amount);
    }

    if (newStock < 0) newStock = 0;

    await env.DB.prepare(`
      UPDATE food_ingredients 
      SET current_stock = ?, last_restocked_at = ?, updated_at = ?
      WHERE id = ? AND vendor_id = ?
    `).bind(newStock, now, now, id, vendorId).run();

    await logVendorAudit(env.DB, vendorId, 'ingredient_stock_adjusted', {
      ingredientId: id,
      name: existing.name,
      previousStock: existing.current_stock,
      newStock,
      reason: body.reason || 'Manual inventory adjustment'
    });

    return successResponse({ ingredient: { ...existing, current_stock: newStock, updated_at: now } });
  } catch (err) {
    console.error('Vendor Update Ingredient Stock Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update ingredient stock', 500);
  }
}

/**
 * POST /api/food/vendor/ingredients/consumption
 */
export async function handleVendorLogIngredientConsumption(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const { ingredient_id, amount, reason } = body;
    const existing = await env.DB.prepare(`
      SELECT * FROM food_ingredients WHERE id = ? AND vendor_id = ?
    `).bind(ingredient_id, vendorId).first();

    if (!existing) return errorResponse('NOT_FOUND', 'Ingredient not found for this vendor.', 404);

    const now = Date.now();
    const consumptionAmount = Number(amount) || 0;
    const newStock = Math.max(0, existing.current_stock - consumptionAmount);
    const totalDaily = (existing.daily_consumption || 0) + consumptionAmount;

    await env.DB.prepare(`
      UPDATE food_ingredients 
      SET current_stock = ?, daily_consumption = ?, updated_at = ?
      WHERE id = ? AND vendor_id = ?
    `).bind(newStock, totalDaily, now, ingredient_id, vendorId).run();

    await logVendorAudit(env.DB, vendorId, 'ingredient_consumption_logged', {
      ingredientId: ingredient_id,
      name: existing.name,
      consumptionAmount,
      reason: reason || 'Kitchen consumption'
    });

    return successResponse({ ingredient: { ...existing, current_stock: newStock, daily_consumption: totalDaily } });
  } catch (err) {
    console.error('Vendor Consumption Log Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to record consumption', 500);
  }
}

/**
 * Operational Settings
 * GET /api/food/vendor/settings
 */
export async function handleVendorGetSettings(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const vendor = await env.DB.prepare(`SELECT * FROM food_vendors WHERE id = ?`).bind(vendorId).first();

    return successResponse({
      settings: {
        id: vendorId,
        name: vendor?.name || 'Campus Canteen Stall',
        counter_location: vendor?.counter_location || 'Counter 1 (Main Food Court)',
        contact: vendor?.contact || '+91 98765 43210',
        opening_hours: vendor?.opening_hours || '8:00 AM - 10:00 PM',
        status: vendor?.status || 'active',
        vendor_type: 'canteen',
        is_accepting_orders: 1,
        auto_accept_orders: 1,
        announcement: 'Hot Fresh Samosas available at 4 PM!',
        temporary_closure_reason: '',
      }
    });
  } catch (err) {
    console.error('Vendor Get Settings Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve settings', 500);
  }
}

/**
 * PATCH /api/food/vendor/settings
 */
export async function handleVendorUpdateSettings(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json();
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const existing = await env.DB.prepare(`SELECT * FROM food_vendors WHERE id = ?`).bind(vendorId).first();
    const now = Date.now();

    const name = body.name?.trim() || existing?.name || 'Campus Food Counter';
    const counter_location = body.counter_location?.trim() || existing?.counter_location || 'Food Court';
    const contact = body.contact?.trim() || existing?.contact || '+91 98765 43210';
    const opening_hours = body.opening_hours?.trim() || existing?.opening_hours || '8:00 AM - 10:00 PM';
    const status = body.status || existing?.status || 'active';

    // Pause / resume switch and announcement used to be silently ignored — now they are saved
    const accepting = body.is_accepting_orders !== undefined ? (body.is_accepting_orders ? 1 : 0) : (existing?.is_accepting_orders ?? 1);
    const announcement = body.announcement !== undefined ? String(body.announcement || '').slice(0, 300) : (existing?.announcement ?? '');

    await env.DB.prepare(`
      UPDATE food_vendors 
      SET name = ?, counter_location = ?, contact = ?, opening_hours = ?, status = ?, is_accepting_orders = ?, announcement = ?, updated_at = ?
      WHERE id = ?
    `).bind(name, counter_location, contact, opening_hours, status, accepting, announcement, now, vendorId).run();
    invalidateFoodProductsCache();

    await logVendorAudit(env.DB, vendorId, 'settings_updated', body);

    return successResponse({
      settings: {
        id: vendorId,
        name,
        counter_location,
        contact,
        opening_hours,
        status,
        is_accepting_orders: accepting,
        announcement,
        updated_at: now
      }
    });
  } catch (err) {
    console.error('Vendor Update Settings Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update settings', 500);
  }
}

/**
 * Payments & Financial Reconciliation
 * GET /api/food/vendor/payments
 */
export async function handleVendorGetPayments(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const ordersResult = await env.DB.prepare(`
      SELECT * FROM food_orders 
      WHERE vendor_id = ? 
      ORDER BY created_at DESC 
      LIMIT 100
    `).bind(vendorId).all();

    const orders = ordersResult.results || [];
    let onlinePaid = 0;
    let cashCollected = 0;
    let pendingCash = 0;
    let onlineCount = 0;
    let cashCollectedCount = 0;
    let cashPendingCount = 0;

    for (const ord of orders) {
      const amt = Number(ord.grand_total) || 0;
      if (ord.payment_method === 'ONLINE_UPI') {
        if (ord.payment_status === 'paid') {
          onlinePaid += amt;
          onlineCount++;
        }
      } else {
        if (ord.payment_status === 'paid' || ord.order_status === 'collected') {
          cashCollected += amt;
          cashCollectedCount++;
        } else if (ord.order_status !== 'cancelled') {
          pendingCash += amt;
          cashPendingCount++;
        }
      }
    }

    const settlementsResult = await env.DB.prepare(`
      SELECT * FROM food_settlements WHERE vendor_id = ? ORDER BY created_at DESC LIMIT 10
    `).bind(vendorId).all();

    return successResponse({
      summary: {
        onlinePaid,
        onlineCount,
        cashCollected,
        cashCollectedCount,
        pendingCash,
        cashPendingCount,
        totalRevenue: onlinePaid + cashCollected,
        totalOrders: orders.length,
      },
      settlements: settlementsResult.results || [],
      recentTransactions: orders.slice(0, 25).map(o => ({
        id: o.id,
        order_number: o.order_number,
        token_number: o.token_number,
        student_name: o.student_name,
        payment_method: o.payment_method,
        payment_status: o.payment_status,
        order_status: o.order_status,
        grand_total: o.grand_total,
        created_at: o.created_at
      }))
    });
  } catch (err) {
    console.error('Vendor Get Payments Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve payment records', 500);
  }
}

/**
 * POST /api/food/vendor/settlements/request
 */
export async function handleVendorRequestSettlement(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const id = `stl_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const now = Date.now();
    const amount = Number(body.amount) || 500;
    const orderCount = Number(body.orderCount) || 10;
    const refId = `SETTLE-BLZ-${Date.now().toString().slice(-6)}`;

    await env.DB.prepare(`
      INSERT INTO food_settlements (id, vendor_id, amount, order_count, status, reference_id, notes, created_by, created_at)
      VALUES (?, ?, ?, ?, 'settled', ?, 'Automated Daily Vendor Payout Reconciliation', 'vendor_portal', ?)
    `).bind(id, vendorId, amount, orderCount, refId, now).run();

    await logVendorAudit(env.DB, vendorId, 'settlement_requested', { id, amount, reference_id: refId });

    return successResponse({
      settlement: { id, vendor_id: vendorId, amount, order_count: orderCount, status: 'settled', reference_id: refId, created_at: now }
    });
  } catch (err) {
    console.error('Vendor Settlement Request Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to generate settlement record', 500);
  }
}


/**
 * ============================================================================
 * STEP 11: VENDOR ONBOARDING & OPERATIONAL SETUP HANDLERS
 * ============================================================================
 */

/**
 * Submit New Vendor Application
 * POST /api/food/vendor/onboarding/apply
 */
export async function handleVendorOnboardingApply(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const {
      name,
      vendor_type,
      counter_location,
      contact,
      opening_hours,
      owner_name,
      owner_email,
      owner_phone,
      logo_url,
      banner_url,
      payment_config
    } = body;

    if (!name || !counter_location || !contact) {
      return errorResponse('BAD_REQUEST', 'Business name, counter location, and contact phone are required.', 400);
    }

    const type = 'canteen';
    const id = body.id || `vendor_${type}_${Date.now()}`;
    const now = Date.now();

    await env.DB.prepare(`
      INSERT INTO food_vendors (
        id, name, counter_location, contact, status, opening_hours,
        vendor_type, owner_name, owner_email, owner_phone,
        logo_url, banner_url, onboarding_status, onboarding_step,
        payment_config, is_accepting_orders, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'suspended', ?, ?, ?, ?, ?, ?, ?, 'pending_approval', 1, ?, 0, ?, ?)
    `).bind(
      id,
      name.trim(),
      counter_location.trim(),
      contact.trim(),
      opening_hours || '8:00 AM - 9:00 PM',
      type,
      owner_name || name,
      owner_email || `${id}@campus.blintzy.com`,
      owner_phone || contact,
      logo_url || '',
      banner_url || '',
      typeof payment_config === 'object' ? JSON.stringify(payment_config) : (payment_config || ''),
      now,
      now
    ).run();

    // Create default owner staff
    const staffId = `staff_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    await env.DB.prepare(`
      INSERT INTO food_vendor_staff (id, vendor_id, name, email, role, phone, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'owner', ?, 'active', ?, ?)
    `).bind(
      staffId,
      id,
      owner_name || name,
      owner_email || `${id}@campus.blintzy.com`,
      owner_phone || contact,
      now,
      now
    ).run();

    await logVendorAudit(env.DB, id, 'onboarding_application_submitted', {
      name,
      vendor_type: type,
      owner: owner_name
    });

    return successResponse({
      vendorId: id,
      vendor: {
        id,
        name,
        vendor_type: type,
        onboarding_status: 'pending_approval',
        status: 'suspended'
      },
      onboarding_status: 'pending_approval',
      message: 'Onboarding application registered successfully. Pending central admin authorization.'
    }, 201);
  } catch (err) {
    console.error('Vendor Onboarding Apply Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to register vendor onboarding application.', 500);
  }
}

/**
 * Get Real Database Checklist Progress
 * GET /api/food/vendor/onboarding/progress
 */
export async function handleVendorGetOnboardingProgress(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const vendor = await env.DB.prepare(`
      SELECT * FROM food_vendors WHERE id = ?
    `).bind(vendorId).first();

    if (!vendor) return errorResponse('NOT_FOUND', 'Vendor not found.', 404);

    // 1. Business Profile
    const profileCompleted = Boolean(
      vendor.name &&
      vendor.counter_location &&
      vendor.contact &&
      vendor.opening_hours
    );

    // 2. Menu Configured
    const prods = await env.DB.prepare(`SELECT COUNT(*) as cnt FROM food_menu_items WHERE vendor_id = ?`).bind(vendorId).first();
    const menuCount = prods?.cnt || 0;
    const menuCompleted = menuCount > 0;

    // 3. Inventory Configured
    const inStock = await env.DB.prepare(`SELECT COUNT(*) as cnt FROM food_menu_items WHERE vendor_id = ? AND stock > 0`).bind(vendorId).first();
    const inventoryCompleted = (inStock?.cnt || 0) > 0;

    // 4. Staff Added
    const staffResult = await env.DB.prepare(`SELECT COUNT(*) as cnt FROM food_vendor_staff WHERE vendor_id = ?`).bind(vendorId).first();
    const staffCount = staffResult?.cnt || 0;
    const staffCompleted = staffCount >= 1;

    // 5. Payment Configured
    const paymentCompleted = Boolean(vendor.payment_config && vendor.payment_config.length > 5);

    // 6. Pickup Tested
    const pickupTested = Boolean(vendor.pickup_tested === 1);

    // 7. Admin Approved
    const adminApproved = vendor.onboarding_status === 'approved';

    const checklist = [
      {
        step: 1,
        key: 'profile',
        title: 'Business Profile & Identity',
        description: 'Store name, campus pickup coordinates, operating schedule, and owner contact.',
        completed: profileCompleted,
        details: `${vendor.name} (${vendor.counter_location})`
      },
      {
        step: 2,
        key: 'menu',
        title: 'Food Catalogue & Pricing',
        description: 'Menu dishes, categories, dietary labels, and pricing.',
        completed: menuCompleted,
        details: `${menuCount} dishes in catalogue`
      },
      {
        step: 3,
        key: 'inventory',
        title: 'Portion Stock Thresholds',
        description: 'Dish portion counts and low-stock reorder points.',
        completed: inventoryCompleted,
        details: inventoryCompleted ? 'Inventory active' : 'Zero items stocked'
      },
      {
        step: 4,
        key: 'staff',
        title: 'Operators & Counter Cashiers',
        description: 'Assign kitchen cooks and turnstile staff with 4-digit fast login PINs.',
        completed: staffCompleted,
        details: `${staffCount} staff accounts active`
      },
      {
        step: 5,
        key: 'payment',
        title: 'Direct Settlement Account',
        description: 'Linked campus merchant bank account and UPI routing for online payouts.',
        completed: paymentCompleted,
        details: paymentCompleted ? 'Bank & UPI Configured' : 'Missing payment config'
      },
      {
        step: 6,
        key: 'pickup_test',
        title: 'Counter Handover Test',
        description: 'Simulate student token verification on the counter touch terminal.',
        completed: pickupTested,
        details: pickupTested ? 'Handover verified' : 'Pending counter verification test'
      },
      {
        step: 7,
        key: 'admin_approval',
        title: 'Central Administration Approval',
        description: 'Institutional verification by Campus Administration before going live.',
        completed: adminApproved,
        details: adminApproved ? 'Approved & Licensed' : (vendor.onboarding_status === 'rejected' ? 'Application Rejected' : 'Under Review')
      }
    ];

    const completedSteps = checklist.filter(c => c.completed).length;
    const completionPercentage = Math.round((completedSteps / checklist.length) * 100);
    const missingSteps = checklist.filter(c => !c.completed);
    const canActivate = profileCompleted && menuCompleted && staffCompleted && adminApproved;

    return successResponse({
      vendor: {
        id: vendor.id,
        name: vendor.name,
        vendor_type: vendor.vendor_type,
        status: vendor.status,
        onboarding_status: vendor.onboarding_status,
        onboarding_step: vendor.onboarding_step || 1,
        rejection_reason: vendor.rejection_reason || null,
        approved_by: vendor.approved_by || null,
        approved_at: vendor.approved_at || null
      },
      checklist,
      checklistMap: {
        profileCompleted,
        menuCompleted,
        inventoryCompleted,
        staffCompleted,
        paymentCompleted,
        pickupTested,
        adminApproved
      },
      completionPercentage,
      progress: completionPercentage,
      completedSteps,
      totalSteps: checklist.length,
      missingSteps,
      canActivate,
      can_activate: canActivate,
      onboarding_status: vendor.onboarding_status,
      rejection_reason: vendor.rejection_reason || null
    });
  } catch (err) {
    console.error('Vendor Onboarding Progress Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to calculate onboarding progress.', 500);
  }
}

/**
 * Update Current Onboarding Wizard Step
 * PATCH /api/food/vendor/onboarding/step
 */
export async function handleVendorUpdateOnboardingStep(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const step = Number(body.step) || 1;
    const now = Date.now();

    await env.DB.prepare(`
      UPDATE food_vendors 
      SET onboarding_step = MAX(COALESCE(onboarding_step, 1), ?), updated_at = ?
      WHERE id = ?
    `).bind(step, now, vendorId).run();

    if (body.test_verified || body.pickup_tested) {
      await env.DB.prepare(`
        UPDATE food_vendors SET pickup_tested = 1, updated_at = ? WHERE id = ?
      `).bind(now, vendorId).run();
    }

    return successResponse({ step, vendorId, pickup_tested: 1, updated_at: now });
  } catch (err) {
    console.error('Vendor Update Onboarding Step Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update onboarding step.', 500);
  }
}

/**
 * Bulk Create Products
 * POST /api/food/vendor/menu/bulk-create
 */
export async function handleVendorBulkCreateMenu(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const products = body.products || body.items;
    if (!Array.isArray(products) || products.length === 0) {
      return errorResponse('BAD_REQUEST', 'Products array must contain at least one item.', 400);
    }

    const errors = [];
    const validProducts = [];

    products.forEach((p, index) => {
      const line = index + 1;
      const name = (p.name || '').trim();
      const price = Number(p.price);
      const categoryId = (p.categoryId || p.category_id || 'fast-food').trim();
      const dietary = (p.dietary || 'veg').trim().toLowerCase();
      const stock = Number(p.stock !== undefined ? p.stock : 50);

      if (!name || name.length < 2) {
        errors.push(`Item #${line}: Valid item name is required.`);
      }
      if (isNaN(price) || price <= 0) {
        errors.push(`Item #${line} (${name || 'Unnamed'}): Price must be a positive number.`);
      }
      if (!['veg', 'non-veg', 'egg'].includes(dietary)) {
        errors.push(`Item #${line} (${name}): Dietary must be 'veg', 'non-veg', or 'egg'.`);
      }

      validProducts.push({
        id: `food_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name,
        price,
        categoryId,
        dietary: ['veg', 'non-veg', 'egg'].includes(dietary) ? dietary : 'veg',
        description: (p.description || '').trim(),
        image: (p.image || '').trim(),
        stock: isNaN(stock) ? 50 : stock,
        isAvailable: p.isAvailable !== undefined ? (p.isAvailable ? 1 : 0) : 1
      });
    });

    if (errors.length > 0) {
      return errorResponse('VALIDATION_FAILED', 'Bulk menu creation failed due to invalid rows.', 400, { errors });
    }

    const now = Date.now();
    for (const item of validProducts) {
      await env.DB.prepare(`
        INSERT INTO food_menu_items (
          id, vendor_id, name, description, price, category_id,
          dietary, image, stock, is_available, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        item.id,
        vendorId,
        item.name,
        item.description,
        item.price,
        item.categoryId,
        item.dietary,
        item.image,
        item.stock,
        item.isAvailable,
        now,
        now
      ).run();
    }

    await logVendorAudit(env.DB, vendorId, 'bulk_menu_created', { count: validProducts.length });

    invalidateCachePrefix('food:products:');
    return successResponse({
      createdCount: validProducts.length,
      items: validProducts,
      message: `Successfully created ${validProducts.length} items.`
    }, 201);
  } catch (err) {
    console.error('Vendor Bulk Create Menu Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to bulk create menu items.', 500);
  }
}

/**
 * Bulk Availability Update
 * POST /api/food/vendor/menu/bulk-availability
 */
export async function handleVendorBulkUpdateAvailability(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const { itemIds, isAvailable } = body;
    if (!Array.isArray(itemIds) || itemIds.length === 0) {
      return errorResponse('BAD_REQUEST', 'itemIds array is required.', 400);
    }

    const statusVal = isAvailable ? 1 : 0;
    const now = Date.now();

    for (const id of itemIds) {
      await env.DB.prepare(`
        UPDATE food_menu_items
        SET is_available = ?, updated_at = ?
        WHERE id = ? AND vendor_id = ?
      `).bind(statusVal, now, id, vendorId).run();
    }

    await logVendorAudit(env.DB, vendorId, 'bulk_availability_updated', {
      count: itemIds.length,
      isAvailable
    });

    return successResponse({
      updatedCount: itemIds.length,
      isAvailable: Boolean(isAvailable)
    });
  } catch (err) {
    console.error('Vendor Bulk Update Availability Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to update bulk availability.', 500);
  }
}

/**
 * Import Menu from CSV
 * POST /api/food/vendor/menu/import-csv
 */
export async function handleVendorImportMenuCSV(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const body = await request.json().catch(() => ({}));
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, body, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const csvContent = body.csvContent;
    if (!csvContent || typeof csvContent !== 'string') {
      return errorResponse('BAD_REQUEST', 'csvContent string is required.', 400);
    }

    const lines = csvContent
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);

    if (lines.length < 2) {
      return errorResponse('BAD_REQUEST', 'CSV must contain a header row and at least one product row.', 400);
    }

    const header = lines[0].toLowerCase();
    if (!header.includes('name') || !header.includes('price')) {
      return errorResponse('BAD_REQUEST', 'CSV header must include at least Name and Price columns. Example: Name,Category,Price,Dietary,Description,Stock', 400);
    }

    const errors = [];
    const parsedProducts = [];

    for (let i = 1; i < lines.length; i++) {
      const lineNum = i + 1;
      const parts = lines[i].split(',').map(s => s.trim().replace(/^["']|["']$/g, ''));

      if (parts.length < 2) {
        errors.push(`Line ${lineNum}: Incomplete data row.`);
        continue;
      }

      const name = parts[0];
      const category = parts[1] || 'fast-food';
      const price = Number(parts[2]);
      const dietary = (parts[3] || 'veg').toLowerCase();
      const description = parts[4] || '';
      const stock = parts[5] !== undefined ? Number(parts[5]) : 50;

      if (!name || name.length < 2) {
        errors.push(`Line ${lineNum}: Missing or invalid product name.`);
      }
      if (isNaN(price) || price <= 0) {
        errors.push(`Line ${lineNum} (${name || 'Item'}): Invalid price. Must be positive.`);
      }
      if (!['veg', 'non-veg', 'egg'].includes(dietary)) {
        errors.push(`Line ${lineNum} (${name}): Dietary must be 'veg', 'non-veg', or 'egg'.`);
      }

      parsedProducts.push({
        id: `food_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name,
        category_id: category,
        price,
        dietary: ['veg', 'non-veg', 'egg'].includes(dietary) ? dietary : 'veg',
        description,
        stock: isNaN(stock) ? 50 : stock,
        is_available: 1
      });
    }

    if (errors.length > 0) {
      return errorResponse('CSV_VALIDATION_ERROR', `CSV validation failed: ${errors.join('; ')}`, 400);
    }

    const now = Date.now();
    for (const p of parsedProducts) {
      await env.DB.prepare(`
        INSERT INTO food_menu_items (
          id, vendor_id, name, description, price, category_id,
          dietary, stock, is_available, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        p.id,
        vendorId,
        p.name,
        p.description,
        p.price,
        p.category_id,
        p.dietary,
        p.stock,
        p.is_available,
        now,
        now
      ).run();
    }

    await logVendorAudit(env.DB, vendorId, 'csv_menu_imported', { count: parsedProducts.length });

    return successResponse({
      importedCount: parsedProducts.length,
      message: `Successfully imported ${parsedProducts.length} dishes from CSV.`
    }, 201);
  } catch (err) {
    console.error('Vendor CSV Import Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to import CSV.', 500);
  }
}

/**
 * Export Menu to CSV
 * GET /api/food/vendor/menu/export-csv
 */
export async function handleVendorExportMenuCSV(request, env, context) {
  try {
    await ensureFoodTables(env.DB);
    const url = new URL(request.url);
    const vendorId = resolveVendorId(request, url, null, context);
    if (!vendorId) return errorResponse('BAD_REQUEST', 'Invalid vendor ID.', 400);

    const rows = await env.DB.prepare(`
      SELECT name, category_id, price, dietary, description, stock, is_available
      FROM food_menu_items
      WHERE vendor_id = ?
      ORDER BY category_id, name
    `).bind(vendorId).all();

    const items = rows.results || [];
    let csv = 'Name,Category,Price,Dietary,Description,Stock,IsAvailable\n';

    items.forEach(it => {
      const escape = (val) => `"${String(val || '').replace(/"/g, '""')}"`;
      csv += `${escape(it.name)},${escape(it.category_id)},${it.price},${escape(it.dietary)},${escape(it.description)},${it.stock},${it.is_available === 1 ? 'Yes' : 'No'}\n`;
    });

    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${vendorId}_menu_export.csv"`
      }
    });
  } catch (err) {
    console.error('Vendor Export Menu CSV Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to export menu CSV.', 500);
  }
}


/**
 * Student cancels own order (only before the kitchen starts)
 * POST /api/food/orders/:id/cancel
 */
export async function handleStudentCancelFoodOrder(request, env, context, id) {
  try {
    const studentId = context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    const result = await cancelFoodOrderByStudent(env.DB, studentId, id);
    if (!result.ok) {
      const status = result.code === 'NOT_FOUND' ? 404 : 409;
      return errorResponse(result.code, result.message, status);
    }
    const o = result.order;
    sendUnifiedNotification(env, {
      studentId,
      title: 'Order Cancelled ❌',
      body: `Order #${o.order_number} was cancelled.`,
      category: 'food',
      icon: 'Utensils',
      actionLabel: 'View Order',
      actionUrl: `/app/campus-food/orders/${o.checkout_id || o.id}`,
      dedupeKey: `food_status_${o.id}_cancelled`,
      relatedOrderId: o.id,
    }).catch(() => {});
    invalidateFoodProductsCache?.();
    return successResponse({ success: true, orderStatus: 'cancelled' });
  } catch (err) {
    console.error('Student Cancel Food Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to cancel order.', 500);
  }
}


/**
 * Student rates a collected order (once).
 * POST /api/food/orders/:id/rating   body: { rating: 1..5, comment? }
 */
export async function handleRateFoodOrder(request, env, context, id) {
  try {
    const studentId = context.user?.id;
    if (!studentId) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    const body = await request.json().catch(() => ({}));
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return errorResponse('BAD_REQUEST', 'Rating must be a whole number from 1 to 5.', 400);
    }
    const comment = String(body.comment || '').trim().slice(0, 500) || null;

    const { ensureFoodUpiTables } = await import('../services/foodSchemaService.js');
    await ensureFoodUpiTables(env.DB);

    const order = await env.DB.prepare(
      `SELECT id, vendor_id, order_status FROM food_orders WHERE (id = ? OR order_number = ?) AND student_id = ?`
    ).bind(id, id, studentId).first();
    if (!order) return errorResponse('NOT_FOUND', 'Order not found.', 404);
    if (order.order_status !== 'collected') {
      return errorResponse('CONFLICT', 'You can rate an order after you have picked it up.', 409);
    }
    const existing = await env.DB.prepare(`SELECT id FROM food_order_ratings WHERE order_id = ?`).bind(order.id).first();
    if (existing) return errorResponse('CONFLICT', 'You have already rated this order.', 409);

    await env.DB.prepare(`
      INSERT INTO food_order_ratings (id, order_id, student_id, vendor_id, rating, comment, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(`fr_${crypto.randomUUID().replace(/-/g, '')}`, order.id, studentId, order.vendor_id, rating, comment, Date.now()).run();
    return successResponse({ success: true, rating });
  } catch (err) {
    console.error('Rate Food Order Error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to save rating.', 500);
  }
}

/**
 * Whether the student already rated these orders (used by the order page)
 * GET /api/food/orders/:id/rating
 */
export async function handleGetFoodOrderRating(request, env, context, id) {
  try {
    const studentId = context.user?.id;
    const { ensureFoodUpiTables } = await import('../services/foodSchemaService.js');
    await ensureFoodUpiTables(env.DB);
    const row = await env.DB.prepare(`
      SELECT r.rating, r.comment FROM food_order_ratings r
      JOIN food_orders o ON o.id = r.order_id
      WHERE (o.id = ? OR o.order_number = ?) AND o.student_id = ?
    `).bind(id, id, studentId).first();
    return successResponse({ rating: row?.rating ?? null, comment: row?.comment ?? null });
  } catch (err) {
    return successResponse({ rating: null, comment: null });
  }
}
