-- ============================================================================
-- Migration 0013b: Recovered payment_attempts & Food Canteen / Mess Base DDL
-- Must run BEFORE 0014_three_mode_printing.sql and 0016_mess_bookings.sql
-- ============================================================================

-- 1. payment_attempts (authoritative DDL from schema_dump.sql:304-318)
CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  checkout_payload TEXT NOT NULL,
  calculated_amount REAL NOT NULL,
  currency TEXT DEFAULT 'INR',
  status TEXT NOT NULL,
  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT UNIQUE,
  razorpay_signature TEXT,
  failure_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_user ON payment_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_status ON payment_attempts(status);

-- 2. food_vendors
CREATE TABLE IF NOT EXISTS food_vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  vendor_type TEXT DEFAULT 'canteen',
  counter_location TEXT,
  contact TEXT,
  opening_hours TEXT,
  owner_name TEXT,
  owner_email TEXT,
  owner_phone TEXT,
  logo_url TEXT,
  banner_url TEXT,
  status TEXT DEFAULT 'active',
  onboarding_status TEXT DEFAULT 'pending',
  onboarding_step INTEGER DEFAULT 1,
  approved_by TEXT,
  approved_at INTEGER,
  rejection_reason TEXT,
  payment_config TEXT,
  is_accepting_orders INTEGER DEFAULT 1,
  pickup_tested INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_food_vendors_status ON food_vendors(status);
CREATE INDEX IF NOT EXISTS idx_food_vendors_owner_email ON food_vendors(owner_email);

-- 3. food_menu_items
CREATE TABLE IF NOT EXISTS food_menu_items (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  price REAL NOT NULL CHECK (price >= 0),
  category_id TEXT,
  dietary TEXT,
  image TEXT,
  is_available INTEGER DEFAULT 1,
  stock INTEGER DEFAULT 0 CHECK (stock >= 0),
  meal_type TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_menu_items_vendor ON food_menu_items(vendor_id);
CREATE INDEX IF NOT EXISTS idx_food_menu_items_avail ON food_menu_items(vendor_id, is_available);

-- 4. food_checkouts
CREATE TABLE IF NOT EXISTS food_checkouts (
  id TEXT PRIMARY KEY,
  checkout_number TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL,
  student_name TEXT,
  student_phone TEXT,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  subtotal REAL NOT NULL CHECK (subtotal >= 0),
  grand_total REAL NOT NULL CHECK (grand_total >= 0),
  idempotency_key TEXT UNIQUE,
  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  order_count INTEGER DEFAULT 1 CHECK (order_count >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_food_checkouts_student ON food_checkouts(student_id);

-- 5. food_orders
CREATE TABLE IF NOT EXISTS food_orders (
  id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  token_number TEXT,
  checkout_id TEXT,
  checkout_number TEXT,
  student_id TEXT NOT NULL,
  student_name TEXT,
  student_phone TEXT,
  vendor_id TEXT NOT NULL,
  vendor_name TEXT,
  counter_location TEXT,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  order_status TEXT NOT NULL DEFAULT 'placed',
  subtotal REAL NOT NULL CHECK (subtotal >= 0),
  discount REAL DEFAULT 0 CHECK (discount >= 0),
  grand_total REAL NOT NULL CHECK (grand_total >= 0),
  pickup_otp TEXT,
  pickup_qr_secret TEXT,
  idempotency_key TEXT UNIQUE,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  collected_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (checkout_id) REFERENCES food_checkouts(id) ON DELETE SET NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_food_orders_student ON food_orders(student_id);
CREATE INDEX IF NOT EXISTS idx_food_orders_vendor ON food_orders(vendor_id);
CREATE INDEX IF NOT EXISTS idx_food_orders_checkout ON food_orders(checkout_id);
CREATE INDEX IF NOT EXISTS idx_food_orders_status ON food_orders(vendor_id, order_status);

-- 6. food_order_items
CREATE TABLE IF NOT EXISTS food_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_id TEXT,
  dietary TEXT,
  unit_price REAL NOT NULL CHECK (unit_price >= 0),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  item_total REAL NOT NULL CHECK (item_total >= 0),
  cooking_notes TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES food_orders(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_order_items_order ON food_order_items(order_id);

-- 7. food_order_status_history
CREATE TABLE IF NOT EXISTS food_order_status_history (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES food_orders(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_order_history_order ON food_order_status_history(order_id);

-- 8. food_ingredients
CREATE TABLE IF NOT EXISTS food_ingredients (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT,
  current_stock REAL NOT NULL DEFAULT 0 CHECK (current_stock >= 0),
  unit TEXT NOT NULL,
  low_stock_threshold REAL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  daily_consumption REAL DEFAULT 0 CHECK (daily_consumption >= 0),
  last_restocked_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_ingredients_vendor ON food_ingredients(vendor_id);

-- 9. food_inventory_logs
CREATE TABLE IF NOT EXISTS food_inventory_logs (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  change_amount INTEGER NOT NULL,
  new_stock INTEGER NOT NULL CHECK (new_stock >= 0),
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_inventory_logs_vendor ON food_inventory_logs(vendor_id);
CREATE INDEX IF NOT EXISTS idx_food_inventory_logs_product ON food_inventory_logs(product_id);

-- 10. food_vendor_staff
CREATE TABLE IF NOT EXISTS food_vendor_staff (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  role TEXT NOT NULL,
  phone TEXT,
  status TEXT DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_vendor_staff_vendor ON food_vendor_staff(vendor_id);

-- 11. food_mess_schedules
CREATE TABLE IF NOT EXISTS food_mess_schedules (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  meal_type TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  cutoff_time TEXT,
  capacity INTEGER NOT NULL CHECK (capacity >= 0),
  capacity_limit INTEGER CHECK (capacity_limit IS NULL OR capacity_limit >= 0),
  booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
  collected_count INTEGER NOT NULL DEFAULT 0 CHECK (collected_count >= 0),
  price REAL NOT NULL CHECK (price >= 0),
  menu_title TEXT,
  menu_items TEXT,
  is_available INTEGER DEFAULT 1,
  is_active INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_food_mess_schedules_vendor_date ON food_mess_schedules(vendor_id, date);
CREATE INDEX IF NOT EXISTS idx_food_mess_schedules_date_meal ON food_mess_schedules(date, meal_type);
