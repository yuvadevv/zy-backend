PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE colleges (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL
);
INSERT INTO "colleges" ("id","name","code") VALUES('col_stg_001','Staging College','STG');
CREATE TABLE branches (
    id TEXT PRIMARY KEY,
    college_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    FOREIGN KEY (college_id) REFERENCES colleges(id),
    UNIQUE (college_id, code)
);
INSERT INTO "branches" ("id","college_id","name","code") VALUES('br_stg_001','col_stg_001','Staging Branch','CSE');
CREATE TABLE academic_years (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    value INTEGER UNIQUE NOT NULL
);
INSERT INTO "academic_years" ("id","label","value") VALUES('ay_stg_001','1st Year',1);
CREATE TABLE semesters (
    id TEXT PRIMARY KEY,
    academic_year_id TEXT NOT NULL,
    label TEXT NOT NULL,
    value INTEGER UNIQUE NOT NULL,
    FOREIGN KEY (academic_year_id) REFERENCES academic_years(id)
);
INSERT INTO "semesters" ("id","academic_year_id","label","value") VALUES('sem_stg_001','ay_stg_001','Sem 1',1);
CREATE TABLE manuals (
    id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    pages INTEGER NOT NULL,
    base_price REAL NOT NULL,
    availability_status TEXT NOT NULL,
    stock INTEGER NOT NULL DEFAULT 0, r2_object_key TEXT, preview_object_key TEXT, pdf_source TEXT DEFAULT 'r2', public_url TEXT, pricing_mode TEXT DEFAULT 'settings', vendor_id TEXT REFERENCES vendors(id), price_override REAL, delivery_override REAL, print_type TEXT DEFAULT 'Black & White', print_side TEXT DEFAULT 'Single Side', binding_type TEXT DEFAULT 'Spiral', branch_id TEXT REFERENCES branches(id), academic_year_id TEXT REFERENCES academic_years(id), semester_id TEXT REFERENCES semesters(id),
    FOREIGN KEY (subject_id) REFERENCES subjects(id)
);
CREATE TABLE students (
    id TEXT PRIMARY KEY,
    roll_number TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE,
    college_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    study_year_id TEXT NOT NULL,
    semester_id TEXT NOT NULL,
    section TEXT,
    account_status TEXT NOT NULL,
    password_hash TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, last_login_at INTEGER, last_active_at INTEGER,
    FOREIGN KEY (college_id) REFERENCES colleges(id),
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (study_year_id) REFERENCES academic_years(id),
    FOREIGN KEY (semester_id) REFERENCES semesters(id)
);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('4068404f-30a1-4fed-9a9a-92567abecdba','STG1797142064192','Staging Student','9000000001','staging.student.1797142064192@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797142064192,1797142064192,NULL,NULL);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('9a7f111b-12bb-4c27-9f10-787923047337','STG1797142105986','Staging Student','9142105986','staging.student.1797142105986@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797142105986,1797142105986,NULL,NULL);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('ec4bce8c-e30c-4bd9-9acc-f3a4e3a7ee71','STG1797142132280','Staging Student','9142132280','staging.student.1797142132280@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797142132280,1797142132280,NULL,NULL);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('cdaf2a3d-f6e2-4893-8e0f-e95da57f367d','STG1797142155873','Staging Student','9142155873','staging.student.1797142155873@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797142155873,1797142155873,NULL,NULL);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('32b4aef8-386e-4a4d-a05d-2e8ec71632ed','STG1797142177839','Staging Student','9142177839','staging.student.1797142177839@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797142177839,1797142177839,NULL,NULL);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('17fbfbb6-e65b-489f-a512-0be613366acf','STG1797143315499','Staging Student','9143315499','staging.student.1797143315499@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797143315499,1797143315499,NULL,1797143320);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('554ac680-9ea9-4d21-9db1-548c7d18559b','STG1797143689185','Staging Student','9143689185','staging.student.1797143689185@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797143689185,1797143689185,NULL,1797143694);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('0892a670-460b-4cc2-b5a4-9b8ca85d479e','STG1797144068898','Staging Student','9144068898','staging.student.1797144068898@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797144068898,1797144068898,NULL,1797144072);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('c6503d86-d38b-4ba9-94eb-350ccc7d2c58','E2E1797144797001','E2E Student','8144797001','e2e.student.1797144797001@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797144797001,1797144797001,NULL,1797144802);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('faeb503d-754c-4896-be11-34b71f5211bd','MESS1797145016719','Mess E2E','7145016719','mess.e2e.1797145016719@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797145016719,1797145016719,NULL,1797145019);
INSERT INTO "students" ("id","roll_number","name","phone","email","college_id","branch_id","study_year_id","semester_id","section","account_status","password_hash","created_at","updated_at","last_login_at","last_active_at") VALUES('e1dc7db7-03a1-44d5-8337-884f832ed406','FD1797145214550','Food E2E','6145214550','food.e2e.1797145214550@blintzy.test','col_stg_001','br_stg_001','ay_stg_001','sem_stg_001',NULL,'active',NULL,1797145214550,1797145214550,NULL,1797145217);
CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    document_type TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    file_type TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    r2_object_key TEXT UNIQUE NOT NULL,
    scan_status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    deleted_at INTEGER,
    FOREIGN KEY (student_id) REFERENCES students(id)
);
CREATE TABLE orders (
    internal_id TEXT PRIMARY KEY,
    public_id TEXT UNIQUE NOT NULL,
    student_id TEXT NOT NULL,
    status TEXT NOT NULL,
    internal_status TEXT NOT NULL,
    delivery_type TEXT NOT NULL,
    delivery_building TEXT,
    delivery_room TEXT,
    platform_fee REAL NOT NULL,
    gst REAL NOT NULL,
    delivery_fee REAL NOT NULL,
    discount REAL NOT NULL,
    grand_total REAL NOT NULL,
    estimated_delivery INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL, vendor_id TEXT REFERENCES vendors(id), fulfilment_mode TEXT, delivery_block TEXT, pickup_location TEXT, pricing_snapshot TEXT,
    FOREIGN KEY (student_id) REFERENCES students(id)
);
CREATE TABLE order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    manual_id TEXT,
    document_id TEXT,
    copies INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    print_type TEXT NOT NULL,
    color_mode INTEGER NOT NULL,
    binding_type TEXT NOT NULL,
    base_price REAL NOT NULL,
    printing_cost REAL NOT NULL,
    binding_cost REAL NOT NULL,
    item_total REAL NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(internal_id),
    FOREIGN KEY (manual_id) REFERENCES manuals(id),
    FOREIGN KEY (document_id) REFERENCES documents(id)
);
CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_order_id TEXT UNIQUE NOT NULL,
    provider_payment_id TEXT UNIQUE,
    provider_signature TEXT,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL,
    paid_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(internal_id)
);
CREATE TABLE sequences (
    prefix_key TEXT PRIMARY KEY,
    last_sequence INTEGER NOT NULL
);
CREATE TABLE roles (
    id TEXT PRIMARY KEY,
    name TEXT UNIQUE NOT NULL, -- e.g., 'SUPER_ADMIN', 'CONTENT_MANAGER'
    description TEXT,
    created_at INTEGER NOT NULL
);
CREATE TABLE permissions (
    id TEXT PRIMARY KEY,
    action TEXT UNIQUE NOT NULL, -- e.g., 'users.view', 'orders.edit'
    description TEXT
);
CREATE TABLE role_permissions (
    role_id TEXT NOT NULL,
    permission_id TEXT NOT NULL,
    PRIMARY KEY (role_id, permission_id),
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);
CREATE TABLE admin_users (
    id TEXT PRIMARY KEY, -- Maps to Supabase Auth UUID
    email TEXT UNIQUE NOT NULL,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'active', -- 'active', 'suspended'
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
INSERT INTO "admin_users" ("id","email","name","status","created_at","updated_at") VALUES('a7eeb0ca-d5cf-49d1-85b5-866b457e24f1','staging.admin.1797142155873@blintzy.test','Staging Admin','active',1797142155873,1797142155873);
INSERT INTO "admin_users" ("id","email","name","status","created_at","updated_at") VALUES('6987c00c-7ae2-4b5c-b9f7-21665d973c41','staging.admin.1797142177839@blintzy.test','Staging Admin','active',1797142177839,1797142177839);
INSERT INTO "admin_users" ("id","email","name","status","created_at","updated_at") VALUES('6e6ce621-1969-4727-8fa6-e50e5b13e9ca','staging.admin.1797143315499@blintzy.test','Staging Admin','active',1797143315499,1797143315499);
INSERT INTO "admin_users" ("id","email","name","status","created_at","updated_at") VALUES('20a22ad2-ae25-421c-81f6-be6c0f3e7546','staging.admin.1797143689185@blintzy.test','Staging Admin','active',1797143689185,1797143689185);
INSERT INTO "admin_users" ("id","email","name","status","created_at","updated_at") VALUES('b071172c-9796-4ebe-b74e-1d52d338c259','e2e.admin.1797144797001@blintzy.test','E2E Admin','active',1797144797001,1797144797001);
CREATE TABLE admin_user_roles (
    admin_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    PRIMARY KEY (admin_id, role_id),
    FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
);
CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_role TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    before_value TEXT, -- JSON snapshot
    after_value TEXT, -- JSON snapshot
    ip_address TEXT,
    user_agent TEXT,
    created_at INTEGER NOT NULL
);
CREATE TABLE platform_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL, -- JSON formatted data
    updated_by TEXT,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (updated_by) REFERENCES admin_users(id)
);
INSERT INTO "platform_settings" ("setting_key","setting_value","updated_by","updated_at") VALUES('default_banners_created','true',NULL,1796990050978);
CREATE TABLE website_content (
    id TEXT PRIMARY KEY,
    content_type TEXT NOT NULL, -- 'banner', 'announcement'
    title TEXT,
    metadata TEXT NOT NULL, -- JSON data (subtitle, URL, CTA, image R2 key)
    priority INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'inactive', -- 'active', 'inactive', 'scheduled'
    start_time INTEGER,
    end_time INTEGER,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (created_by) REFERENCES admin_users(id)
);
CREATE TABLE IF NOT EXISTS "vendors" (
    id TEXT PRIMARY KEY,
    supabase_user_id TEXT UNIQUE,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    business_name TEXT,
    contact_person TEXT,
    username TEXT UNIQUE NOT NULL,
    phone TEXT,
    whatsapp TEXT,
    address TEXT,
    city TEXT,
    state TEXT,
    pincode TEXT,
    description TEXT,
    role TEXT NOT NULL DEFAULT 'vendor',
    status TEXT NOT NULL DEFAULT 'active',
    password_change_required INTEGER NOT NULL DEFAULT 1,
    last_login INTEGER,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
    updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
, fulfilment_mode TEXT, vendor_type TEXT DEFAULT 'printing');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797142105986','989370b8-24a8-4f84-874c-2afed3898a75','staging.vendor.1797142105986@blintzy.test','Staging Vendor',NULL,NULL,'vnd_1797142105986',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797142105986,1797142105986,NULL,'canteen');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797142132280','6cab3325-dcdb-4600-abf1-4f2c2dad7278','staging.vendor.1797142132280@blintzy.test','Staging Vendor',NULL,NULL,'vnd_1797142132280',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797142132280,1797142132280,NULL,'canteen');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797142155873','4fa9e928-f76a-4b31-8792-ed12e6695669','staging.vendor.1797142155873@blintzy.test','Staging Vendor',NULL,NULL,'vnd_1797142155873',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797142155873,1797142155873,NULL,'canteen');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797142177839','7b368279-0536-4026-b443-e377ff17c300','staging.vendor.1797142177839@blintzy.test','Staging Vendor',NULL,NULL,'vnd_1797142177839',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797142177839,1797142177839,NULL,'canteen');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797143315499','969d41f9-6ad5-4ff8-8a40-ac1ba25607f0','staging.vendor.1797143315499@blintzy.test','Staging Vendor',NULL,NULL,'vnd_1797143315499',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797143315499,1797143315499,NULL,'canteen');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797143689185','94361854-eea7-4b4b-b5dd-53ccac2f25f5','staging.vendor.1797143689185@blintzy.test','Staging Vendor',NULL,NULL,'vnd_1797143689185',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797143689185,1797143689185,NULL,'canteen');
INSERT INTO "vendors" ("id","supabase_user_id","email","name","business_name","contact_person","username","phone","whatsapp","address","city","state","pincode","description","role","status","password_change_required","last_login","created_at","updated_at","fulfilment_mode","vendor_type") VALUES('vnd_1797144797001','3fd3039e-b6ea-46ec-9ee2-22f17d75589c','e2e.vendor.1797144797001@blintzy.test','E2E Vendor',NULL,NULL,'vnd_1797144797001',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'vendor','active',1,NULL,1797144797001,1797144797001,NULL,'canteen');
CREATE TABLE refunds (
    id TEXT PRIMARY KEY,
    public_refund_id TEXT UNIQUE NOT NULL,
    order_id TEXT NOT NULL,
    payment_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_payment_id TEXT NOT NULL,
    provider_refund_id TEXT UNIQUE,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL, -- initiated, processing, processed, failed, cancelled
    reason TEXT NOT NULL,
    admin_id TEXT NOT NULL,
    admin_note TEXT,
    initiated_at INTEGER NOT NULL,
    processed_at INTEGER,
    failed_at INTEGER,
    failure_reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(internal_id),
    FOREIGN KEY (payment_id) REFERENCES payments(id),
    FOREIGN KEY (student_id) REFERENCES students(id),
    FOREIGN KEY (admin_id) REFERENCES admin_users(id)
);
CREATE TABLE webhook_events (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    processing_status TEXT NOT NULL, -- received, processed, ignored, failed
    received_at INTEGER NOT NULL,
    processed_at INTEGER,
    error_message TEXT,
    created_at INTEGER NOT NULL
);
INSERT INTO "webhook_events" ("id","provider","provider_event_id","event_type","payload_hash","processing_status","received_at","processed_at","error_message","created_at") VALUES('29edf52a-24b9-407b-8ee8-1329cc7b78b7','razorpay','evt_staging_gate4_test_001','payment.captured','c8d900c76c0978d7a7c0443573b6d001603a91073c7182eee9429d41706a8617','processed',1796992634929,1796992637556,NULL,1796992634929);
INSERT INTO "webhook_events" ("id","provider","provider_event_id","event_type","payload_hash","processing_status","received_at","processed_at","error_message","created_at") VALUES('40b6b7dc-eb45-450c-b88b-95918bdbc841','razorpay','evt_cf_worker_gate34_001','payment.captured','1e694583d5c8fe87196d6d9a3f865307e1b60295a85f712528d5e64e9e298a26','processed',1797141378321,1797141378382,NULL,1797141378321);
CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    type TEXT NOT NULL, -- refund_initiated, refund_processing, refund_processed, refund_failed, payment_success, order_update
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    related_order_id TEXT,
    related_refund_id TEXT,
    dedupe_key TEXT UNIQUE,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    FOREIGN KEY (student_id) REFERENCES students(id)
);
CREATE TABLE custom_files (
    id TEXT PRIMARY KEY,
    order_id TEXT,
    service_type TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    stored_filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    storage_provider TEXT NOT NULL,
    r2_bucket TEXT NOT NULL,
    r2_object_key TEXT UNIQUE NOT NULL,
    upload_status TEXT NOT NULL,
    is_temporary INTEGER NOT NULL DEFAULT 1,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    FOREIGN KEY (order_id) REFERENCES orders(internal_id)
);
CREATE TABLE oversized_file_requests (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    order_id TEXT,
    file_name TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    mime_type TEXT,
    pdf_count INTEGER NOT NULL DEFAULT 0,
    total_pages INTEGER NOT NULL DEFAULT 0,
    printing_options TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE notification_recipients (
    id TEXT PRIMARY KEY,
    notification_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    delivery_status TEXT NOT NULL,
    delivered_at INTEGER,
    read_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES students(id) ON DELETE CASCADE,
    UNIQUE(notification_id, user_id)
);
CREATE TABLE offers (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    discount_type TEXT NOT NULL CHECK(discount_type IN ('percentage', 'fixed')),
    discount_value REAL NOT NULL,
    max_discount_amount REAL,
    min_order_amount REAL DEFAULT 0,
    eligible_services TEXT NOT NULL DEFAULT '["all"]', -- JSON array e.g. ["hall_ticket", "custom", "manual"] or ["all"]
    eligible_components TEXT NOT NULL DEFAULT '["printing"]', -- Explicit discount scope e.g. ["printing"]
    badge_text TEXT,
    terms_text TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    start_time INTEGER,
    end_time INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE student_referral_codes (
    student_id TEXT PRIMARY KEY,
    referral_code TEXT UNIQUE NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);
CREATE TABLE referrals (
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
);
CREATE TABLE IF NOT EXISTS "subjects" (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    semester_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (semester_id) REFERENCES semesters(id),
    UNIQUE(branch_id, semester_id, code)
);
CREATE TABLE payment_attempts (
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
, fulfilment_mode TEXT, delivery_block TEXT, pickup_location TEXT, pricing_snapshot TEXT);
CREATE TABLE food_vendors (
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
, announcement TEXT, temporary_closure_reason TEXT, auto_accept_orders INTEGER DEFAULT 0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797142105986','Staging Food Vendor','canteen',NULL,NULL,NULL,NULL,'staging.vendor.1797142105986@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797142105986,1797142105986,NULL,NULL,0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797142132280','Staging Food Vendor','canteen',NULL,NULL,NULL,NULL,'staging.vendor.1797142132280@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797142132280,1797142132280,NULL,NULL,0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797142155873','Staging Food Vendor','canteen',NULL,NULL,NULL,NULL,'staging.vendor.1797142155873@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797142155873,1797142155873,NULL,NULL,0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797142177839','Staging Food Vendor','canteen',NULL,NULL,NULL,NULL,'staging.vendor.1797142177839@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797142177839,1797142177839,NULL,NULL,0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797143315499','Staging Food Vendor','canteen',NULL,NULL,NULL,NULL,'staging.vendor.1797143315499@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797143315499,1797143315499,NULL,NULL,0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797143689185','Staging Food Vendor','canteen',NULL,NULL,NULL,NULL,'staging.vendor.1797143689185@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797143689185,1797143689185,NULL,NULL,0);
INSERT INTO "food_vendors" ("id","name","vendor_type","counter_location","contact","opening_hours","owner_name","owner_email","owner_phone","logo_url","banner_url","status","onboarding_status","onboarding_step","approved_by","approved_at","rejection_reason","payment_config","is_accepting_orders","pickup_tested","created_at","updated_at","announcement","temporary_closure_reason","auto_accept_orders") VALUES('fv_1797144797001','E2E Food Vendor','canteen',NULL,NULL,NULL,NULL,'e2e.vendor.1797144797001@blintzy.test',NULL,NULL,NULL,'active','pending',1,NULL,NULL,NULL,NULL,1,0,1797144797001,1797144797001,NULL,NULL,0);
CREATE TABLE food_menu_items (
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
INSERT INTO "food_menu_items" ("id","vendor_id","name","description","price","category_id","dietary","image","is_available","stock","meal_type","created_at","updated_at") VALUES('item_1797144797001','fv_1797144797001','E2E Masala Dosa','Crispy dosa',60,'cat_south','veg',NULL,1,20,NULL,1797144797001,1797144797001);
CREATE TABLE food_checkouts (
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
CREATE TABLE food_orders (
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
CREATE TABLE food_order_items (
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
CREATE TABLE food_order_status_history (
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
CREATE TABLE food_ingredients (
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
CREATE TABLE food_inventory_logs (
  id TEXT PRIMARY KEY,
  vendor_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  change_amount INTEGER NOT NULL,
  new_stock INTEGER NOT NULL CHECK (new_stock >= 0),
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
CREATE TABLE food_vendor_staff (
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
CREATE TABLE food_mess_schedules (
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
  updated_at INTEGER NOT NULL, cancellation_enabled INTEGER DEFAULT 1, cancellation_cutoff_mins INTEGER DEFAULT 60,
  FOREIGN KEY (vendor_id) REFERENCES food_vendors(id) ON DELETE CASCADE
);
INSERT INTO "food_mess_schedules" ("id","vendor_id","meal_type","date","start_time","end_time","cutoff_time","capacity","capacity_limit","booked_count","collected_count","price","menu_title","menu_items","is_available","is_active","created_at","updated_at","cancellation_enabled","cancellation_cutoff_mins") VALUES('sched_1797144797001','fv_1797144797001','lunch','2026-12-14','12:30','14:30','11:30',50,NULL,0,0,75,'E2E Lunch',NULL,1,1,1797144797001,1797144797001,1,60);
CREATE TABLE collection_tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  order_public_id TEXT,
  business_type TEXT NOT NULL CHECK (business_type IN ('printing', 'food', 'mess')),
  vendor_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  manual_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'revoked', 'expired')),
  redeemed_at INTEGER,
  redeemed_by_vendor_id TEXT,
  redeemed_by_staff_id TEXT,
  verification_method TEXT CHECK (verification_method IN ('qr', 'manual')),
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE collection_audit_logs (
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
);
CREATE TABLE mess_bookings (
  id TEXT PRIMARY KEY,
  booking_number TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL,
  vendor_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  meal_date TEXT NOT NULL,
  meal_type TEXT NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner')),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price REAL NOT NULL,
  total_amount REAL NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('ONLINE_UPI', 'CASH_AT_COUNTER')),
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed', 'refunded')),
  booking_status TEXT NOT NULL DEFAULT 'payment_pending' CHECK (booking_status IN ('payment_pending', 'confirmed', 'collected', 'cancelled', 'expired')),
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  idempotency_key TEXT UNIQUE,
  cash_confirmed_by TEXT,
  cash_confirmed_at INTEGER,
  reservation_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(student_id, schedule_id, meal_date)
);
CREATE TABLE mess_booking_history (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_branches_college ON branches(college_id);
CREATE INDEX idx_semesters_year ON semesters(academic_year_id);
CREATE INDEX idx_manuals_subject ON manuals(subject_id);
CREATE INDEX idx_students_roll ON students(roll_number);
CREATE INDEX idx_students_phone ON students(phone);
CREATE INDEX idx_documents_student ON documents(student_id);
CREATE INDEX idx_documents_expires_at ON documents(expires_at);
CREATE INDEX idx_orders_public_id ON orders(public_id);
CREATE INDEX idx_orders_student ON orders(student_id);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_created ON orders(created_at);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_audit_logs_actor ON audit_logs(actor_id);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at);
CREATE INDEX idx_content_type_status ON website_content(content_type, status);
CREATE INDEX idx_refunds_order ON refunds(order_id);
CREATE INDEX idx_refunds_payment ON refunds(payment_id);
CREATE INDEX idx_refunds_student ON refunds(student_id);
CREATE INDEX idx_refunds_status ON refunds(status);
CREATE INDEX idx_webhook_events_provider_event ON webhook_events(provider_event_id);
CREATE INDEX idx_notifications_student ON notifications(student_id);
CREATE INDEX idx_custom_files_order ON custom_files(order_id);
CREATE INDEX idx_custom_files_status ON custom_files(upload_status);
CREATE INDEX idx_oversized_requests_student ON oversized_file_requests(student_id);
CREATE INDEX idx_oversized_requests_status ON oversized_file_requests(status);
CREATE INDEX idx_notification_recipients_notification_id ON notification_recipients(notification_id);
CREATE INDEX idx_notification_recipients_user_id ON notification_recipients(user_id);
CREATE INDEX idx_notification_recipients_read_at ON notification_recipients(read_at);
CREATE INDEX idx_notification_recipients_created_at ON notification_recipients(created_at);
CREATE INDEX idx_notification_recipients_delivery_status ON notification_recipients(delivery_status);
CREATE INDEX idx_offers_code ON offers(code);
CREATE INDEX idx_offers_active ON offers(is_active);
CREATE INDEX idx_student_ref_code ON student_referral_codes(referral_code);
CREATE INDEX idx_referrals_referrer_status ON referrals(referrer_id, status);
CREATE INDEX idx_referrals_referred ON referrals(referred_id);
CREATE INDEX idx_referrals_qualifying_order ON referrals(qualifying_order_id);
CREATE INDEX idx_manuals_vendor ON manuals(vendor_id);
CREATE INDEX idx_manuals_branch ON manuals(branch_id);
CREATE INDEX idx_manuals_semester ON manuals(semester_id);
CREATE INDEX idx_subjects_branch_sem ON subjects(branch_id, semester_id);
CREATE INDEX idx_orders_vendor_id ON orders(vendor_id);
CREATE INDEX idx_payment_attempts_user ON payment_attempts(user_id);
CREATE INDEX idx_payment_attempts_status ON payment_attempts(status);
CREATE INDEX idx_food_vendors_status ON food_vendors(status);
CREATE INDEX idx_food_vendors_owner_email ON food_vendors(owner_email);
CREATE INDEX idx_food_menu_items_vendor ON food_menu_items(vendor_id);
CREATE INDEX idx_food_menu_items_avail ON food_menu_items(vendor_id, is_available);
CREATE INDEX idx_food_checkouts_student ON food_checkouts(student_id);
CREATE INDEX idx_food_orders_student ON food_orders(student_id);
CREATE INDEX idx_food_orders_vendor ON food_orders(vendor_id);
CREATE INDEX idx_food_orders_checkout ON food_orders(checkout_id);
CREATE INDEX idx_food_orders_status ON food_orders(vendor_id, order_status);
CREATE INDEX idx_food_order_items_order ON food_order_items(order_id);
CREATE INDEX idx_food_order_history_order ON food_order_status_history(order_id);
CREATE INDEX idx_food_ingredients_vendor ON food_ingredients(vendor_id);
CREATE INDEX idx_food_inventory_logs_vendor ON food_inventory_logs(vendor_id);
CREATE INDEX idx_food_inventory_logs_product ON food_inventory_logs(product_id);
CREATE INDEX idx_food_vendor_staff_vendor ON food_vendor_staff(vendor_id);
CREATE INDEX idx_food_mess_schedules_vendor_date ON food_mess_schedules(vendor_id, date);
CREATE INDEX idx_food_mess_schedules_date_meal ON food_mess_schedules(date, meal_type);
CREATE INDEX idx_vendors_fulfilment_mode ON vendors(fulfilment_mode, status);
CREATE INDEX idx_orders_fulfilment_mode ON orders(fulfilment_mode);
CREATE INDEX idx_collection_tickets_order ON collection_tickets(order_id, business_type);
CREATE INDEX idx_collection_tickets_vendor_code ON collection_tickets(vendor_id, manual_code, status);
CREATE INDEX idx_collection_tickets_student ON collection_tickets(student_id, business_type);
CREATE INDEX idx_collection_audit_order ON collection_audit_logs(order_id);
CREATE INDEX idx_collection_audit_vendor ON collection_audit_logs(vendor_id, created_at DESC);
CREATE INDEX idx_mess_bookings_student ON mess_bookings(student_id, created_at DESC);
CREATE INDEX idx_mess_bookings_vendor ON mess_bookings(vendor_id, meal_date, meal_type);
CREATE INDEX idx_mess_bookings_schedule ON mess_bookings(schedule_id, booking_status);
CREATE INDEX idx_mess_booking_history_booking ON mess_booking_history(booking_id, created_at DESC);
CREATE INDEX idx_food_staff_vendor ON food_vendor_staff(vendor_id);
CREATE INDEX idx_mess_sched_date ON food_mess_schedules(vendor_id, date);
CREATE INDEX idx_food_ing_vendor ON food_ingredients(vendor_id);
