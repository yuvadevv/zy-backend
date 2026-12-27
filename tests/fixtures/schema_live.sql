CREATE TABLE academic_years (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    value INTEGER UNIQUE NOT NULL
, status TEXT DEFAULT 'active');
CREATE TABLE admin_user_roles (
    admin_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    PRIMARY KEY (admin_id, role_id),
    FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
);
CREATE TABLE admin_user_scopes (
        id TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        study_year_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        section_id TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
        FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE CASCADE,
        FOREIGN KEY (study_year_id) REFERENCES academic_years(id),
        FOREIGN KEY (branch_id) REFERENCES branches(id),
        FOREIGN KEY (section_id) REFERENCES sections(id),
        UNIQUE (admin_id, study_year_id, branch_id, section_id)
      );
CREATE TABLE "admin_user_scopes_old" (
        id TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        study_year_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        section TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000),
        FOREIGN KEY (admin_id) REFERENCES admin_users(id) ON DELETE CASCADE,
        FOREIGN KEY (study_year_id) REFERENCES academic_years(id),
        FOREIGN KEY (branch_id) REFERENCES branches(id),
        UNIQUE (admin_id, study_year_id, branch_id, section)
      );
CREATE TABLE admin_users (
    id TEXT PRIMARY KEY, -- Maps to Supabase Auth UUID
    email TEXT UNIQUE NOT NULL,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'active', -- 'active', 'suspended'
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
, role TEXT DEFAULT 'sub_admin', permissions TEXT DEFAULT '[]');
CREATE TABLE ambassador_notification_subscribers (
        id TEXT PRIMARY KEY,
        student_id TEXT,
        email TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    actor_role TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    before_value TEXT,
    after_value TEXT,
    ip_address TEXT,
    user_agent TEXT,
    created_at INTEGER NOT NULL
  );
CREATE TABLE binding_pricing_rules (
        id TEXT PRIMARY KEY,
        min_pages INTEGER NOT NULL,
        max_pages INTEGER NOT NULL,
        price REAL NOT NULL,
        is_active INTEGER DEFAULT 1,
        created_at INTEGER,
        updated_at INTEGER,
        created_by TEXT
      );
CREATE TABLE blocks (
            id TEXT PRIMARY KEY,
            college_id TEXT NOT NULL,
            name TEXT NOT NULL,
            status TEXT DEFAULT 'active',
            FOREIGN KEY (college_id) REFERENCES colleges(id)
        );
CREATE TABLE branches (
    id TEXT PRIMARY KEY,
    college_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL, status TEXT DEFAULT 'active',
    FOREIGN KEY (college_id) REFERENCES colleges(id),
    UNIQUE (college_id, code)
);
CREATE TABLE classrooms (
            id TEXT PRIMARY KEY,
            block_id TEXT NOT NULL,
            name TEXT NOT NULL,
            status TEXT DEFAULT 'active',
            FOREIGN KEY (block_id) REFERENCES blocks(id)
        );
CREATE TABLE coin_ledger (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL,
      ref_key TEXT UNIQUE,
      note TEXT,
      created_at INTEGER NOT NULL
    );
CREATE TABLE colleges (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL
, status TEXT DEFAULT 'active');
CREATE TABLE coupons (
            id TEXT PRIMARY KEY,
            code TEXT UNIQUE NOT NULL,
            discount_amount REAL NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
CREATE TABLE "custom_files" (
        id TEXT PRIMARY KEY,
        order_id TEXT,
        service_type TEXT NOT NULL,
        original_filename TEXT NOT NULL,
        stored_filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        page_count INTEGER NOT NULL DEFAULT 0,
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
CREATE TABLE device_accounts (
    device_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    is_new INTEGER NOT NULL DEFAULT 0,
    cleared INTEGER NOT NULL DEFAULT 0,
    flagged INTEGER NOT NULL DEFAULT 0,
    first_seen INTEGER NOT NULL,
    PRIMARY KEY (device_id, student_id)
  );
CREATE TABLE "documents" (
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
        order_id TEXT,
        FOREIGN KEY (student_id) REFERENCES students(id)
    );
CREATE TABLE documents_new (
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
        order_id TEXT,
        FOREIGN KEY (student_id) REFERENCES students(id)
    );
CREATE TABLE faqs (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  display_order INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active',
  created_at INTEGER,
  updated_at INTEGER
);
CREATE TABLE food_admin_audit_logs (
        id TEXT PRIMARY KEY,
        admin_id TEXT NOT NULL,
        admin_email TEXT,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        details TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE food_checkouts (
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
      , coins_used INTEGER NOT NULL DEFAULT 0, coin_discount REAL NOT NULL DEFAULT 0);
CREATE TABLE food_coupon_redemptions (
        id TEXT PRIMARY KEY, coupon_id TEXT NOT NULL, code TEXT NOT NULL, student_id TEXT NOT NULL,
        checkout_id TEXT NOT NULL, amount REAL NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE food_coupons (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, description TEXT,
        vendor_id TEXT, scope TEXT NOT NULL DEFAULT 'all',
        discount_type TEXT NOT NULL DEFAULT 'flat', discount_value REAL NOT NULL, max_discount REAL,
        min_order REAL NOT NULL DEFAULT 0, usage_limit INTEGER, per_student_limit INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0, starts_at INTEGER, expires_at INTEGER,
        is_active INTEGER NOT NULL DEFAULT 1, is_public INTEGER NOT NULL DEFAULT 1,
        created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE food_images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, uploaded_by TEXT, created_at INTEGER NOT NULL);
CREATE TABLE food_ingredients (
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
      );
CREATE TABLE food_inventory_logs (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        change_amount INTEGER NOT NULL,
        new_stock INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE TABLE food_menu_items (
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
      , sort_order INTEGER, combo_items TEXT);
CREATE TABLE food_mess_schedules (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        meal_type TEXT NOT NULL,
        date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        cutoff_time TEXT NOT NULL,
        capacity INTEGER NOT NULL DEFAULT 250,
        booked_count INTEGER NOT NULL DEFAULT 0,
        collected_count INTEGER NOT NULL DEFAULT 0,
        price REAL NOT NULL DEFAULT 80,
        menu_title TEXT NOT NULL,
        menu_items TEXT NOT NULL,
        is_available INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE food_order_issues (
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
      );
CREATE TABLE food_order_items (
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
      );
CREATE TABLE food_order_ratings (
            id TEXT PRIMARY KEY,
            order_id TEXT NOT NULL UNIQUE,
            student_id TEXT NOT NULL,
            vendor_id TEXT NOT NULL,
            rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
            comment TEXT,
            created_at INTEGER NOT NULL
          );
CREATE TABLE food_order_status_history (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        from_status TEXT,
        to_status TEXT NOT NULL,
        actor_type TEXT NOT NULL,
        actor_id TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE food_orders (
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
      , checkout_id TEXT, checkout_number TEXT, cancelled_reason TEXT, cancelled_at INTEGER, pickup_slot_id TEXT, pickup_slot_label TEXT, pickup_at INTEGER, coins_used INTEGER NOT NULL DEFAULT 0, coin_discount REAL NOT NULL DEFAULT 0, platform_fee REAL NOT NULL DEFAULT 0, stall_coupon_cost REAL NOT NULL DEFAULT 0);
CREATE TABLE food_payouts (
    id TEXT PRIMARY KEY, vendor_id TEXT NOT NULL, amount REAL NOT NULL, method TEXT, reference TEXT, note TEXT,
    paid_at INTEGER NOT NULL, created_by TEXT, created_at INTEGER NOT NULL,
    voided_at INTEGER, voided_by TEXT, void_reason TEXT);
CREATE TABLE food_pickup_slots (
    id TEXT PRIMARY KEY,
    vendor_id TEXT,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    capacity INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
CREATE TABLE food_settlements (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        amount REAL NOT NULL,
        order_count INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'settled',
        reference_id TEXT,
        notes TEXT,
        created_by TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE food_upi_payments (
            id TEXT PRIMARY KEY,
            order_id TEXT NOT NULL UNIQUE,
            student_id TEXT NOT NULL,
            amount_inr INTEGER NOT NULL CHECK (amount_inr >= 0),
            utr TEXT NOT NULL UNIQUE,
            screenshot_url TEXT,
            status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
            verified_by TEXT,
            verified_at INTEGER,
            rejection_reason TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
CREATE TABLE food_vendor_audit_logs (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        details TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE food_vendor_permissions (vendor_id TEXT PRIMARY KEY, permissions_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE food_vendor_staff (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        role TEXT NOT NULL,
        phone TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE food_vendors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        counter_location TEXT NOT NULL,
        contact TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        opening_hours TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      , vendor_type TEXT DEFAULT 'canteen', owner_name TEXT, owner_email TEXT, owner_phone TEXT, logo_url TEXT, banner_url TEXT, onboarding_status TEXT DEFAULT 'approved', onboarding_step INTEGER DEFAULT 10, payment_config TEXT, rejection_reason TEXT, approved_by TEXT, approved_at INTEGER, is_accepting_orders INTEGER DEFAULT 1, announcement TEXT, temporary_closure_reason TEXT, auto_accept_orders INTEGER DEFAULT 0, pickup_tested INTEGER DEFAULT 1, event_scope TEXT, stall_tagline TEXT, stall_cuisine TEXT, stall_sort INTEGER DEFAULT 0, stall_code TEXT);
CREATE TABLE manuals (
    id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    pages INTEGER NOT NULL,
    base_price REAL NOT NULL,
    availability_status TEXT NOT NULL, r2_object_key TEXT, preview_object_key TEXT, vendor_id TEXT REFERENCES vendors(id), price_override REAL, delivery_override REAL, print_type TEXT DEFAULT 'Black & White', print_side TEXT DEFAULT 'Single Side', binding_type TEXT DEFAULT 'Spiral', branch_id TEXT REFERENCES branches(id), academic_year_id TEXT REFERENCES academic_years(id), semester_id TEXT REFERENCES semesters(id), stock INTEGER NOT NULL DEFAULT 0, pricing_mode TEXT DEFAULT 'settings', pdf_source TEXT DEFAULT 'r2', public_url TEXT,
    FOREIGN KEY (subject_id) REFERENCES subjects(id)
);
CREATE TABLE new_subjects (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    semester_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL,
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (semester_id) REFERENCES semesters(id),
    UNIQUE(branch_id, semester_id, code)
);
CREATE TABLE notification_reads (
    notification_id TEXT NOT NULL, user_id TEXT NOT NULL, read_at INTEGER NOT NULL,
    PRIMARY KEY (notification_id, user_id)
  );
CREATE TABLE "notification_recipients" (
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
CREATE TABLE "notifications" (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      related_order_id TEXT,
      related_refund_id TEXT,
      dedupe_key TEXT UNIQUE,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      read_at INTEGER, category TEXT, icon TEXT, action_label TEXT, action_url TEXT, audience_type TEXT, audience_filter_snapshot TEXT, created_by TEXT, status TEXT, sent_at INTEGER, updated_at INTEGER,
      FOREIGN KEY (student_id) REFERENCES students(id)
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
          eligible_services TEXT NOT NULL DEFAULT '["all"]',
          eligible_components TEXT NOT NULL DEFAULT '["printing"]',
          badge_text TEXT,
          terms_text TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          start_time INTEGER,
          end_time INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
      );
CREATE TABLE "order_items" (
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
      created_at INTEGER NOT NULL, pricing_mode TEXT, paper_size TEXT, printing_rate REAL, binding_rate REAL, custom_file_id TEXT, binding_rule_id TEXT, customer_unit_price REAL, customer_total REAL, vendor_unit_price REAL, vendor_total REAL, blintzy_unit_earning REAL, blintzy_total_earning REAL, pricing_rule_id TEXT, pricing_rule_snapshot TEXT, calculation_details TEXT,
      FOREIGN KEY (order_id) REFERENCES orders(internal_id),
      FOREIGN KEY (manual_id) REFERENCES manuals(id),
      FOREIGN KEY (document_id) REFERENCES documents(id)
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
        updated_at INTEGER NOT NULL, 
        vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL, 
        order_type TEXT DEFAULT 'manual', 
        coupon_code TEXT, 
        payment_attempt_id TEXT, 
        razorpay_order_id TEXT, 
        razorpay_payment_id TEXT, 
        payment_status TEXT, 
        payment_verified_at INTEGER, 
        vendor_payable_total REAL, 
        blintzy_gross_earning REAL, 
        payment_gateway_fee REAL, 
        refunds_total REAL, 
        adjustments_total REAL, 
        blintzy_net_earning REAL, 
        revenue_status TEXT, offer_id TEXT, offer_code TEXT, delivery_snapshot TEXT, fulfilment_mode TEXT, delivery_block TEXT, pickup_location TEXT, pricing_snapshot TEXT,
        FOREIGN KEY (student_id) REFERENCES students(id)
      );
CREATE TABLE "orders_old" (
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
    updated_at INTEGER NOT NULL, vendor_id TEXT REFERENCES vendors(id), order_type TEXT DEFAULT 'manual', coupon_code TEXT, payment_attempt_id TEXT, razorpay_order_id TEXT, razorpay_payment_id TEXT, payment_status TEXT, payment_verified_at INTEGER, vendor_payable_total REAL, blintzy_gross_earning REAL, payment_gateway_fee REAL, refunds_total REAL, adjustments_total REAL, blintzy_net_earning REAL, revenue_status TEXT,
    FOREIGN KEY (student_id) REFERENCES "students_old"(id)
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
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (student_id) REFERENCES students(id),
        FOREIGN KEY (order_id) REFERENCES orders(internal_id)
      );
CREATE TABLE payment_accounts (
    account TEXT PRIMARY KEY, key_id TEXT, key_secret_enc TEXT, webhook_secret_enc TEXT,
    enabled INTEGER DEFAULT 1, updated_by TEXT, updated_at INTEGER);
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
CREATE TABLE "payments" (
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
CREATE TABLE permissions (
    id TEXT PRIMARY KEY,
    action TEXT UNIQUE NOT NULL, -- e.g., 'users.view', 'orders.edit'
    description TEXT
);
CREATE TABLE platform_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_by TEXT,
    updated_at INTEGER NOT NULL
  );
CREATE TABLE push_campaigns (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          message TEXT NOT NULL,
          image_url TEXT,
          action_url TEXT,
          action_label TEXT,
          category TEXT DEFAULT 'general',
          audience_filter_json TEXT,
          status TEXT NOT NULL CHECK(status IN ('draft', 'scheduled', 'queued', 'sending', 'completed', 'partially_failed', 'failed', 'cancelled')) DEFAULT 'queued',
          target_count INTEGER DEFAULT 0,
          sent_count INTEGER DEFAULT 0,
          failed_count INTEGER DEFAULT 0,
          retry_count INTEGER DEFAULT 0,
          created_by TEXT,
          scheduled_at INTEGER,
          started_at INTEGER,
          completed_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
CREATE TABLE push_delivery_logs (
          id TEXT PRIMARY KEY,
          campaign_id TEXT,
          subscription_id TEXT NOT NULL,
          student_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('sent', 'failed', 'invalid_token')),
          error_code TEXT,
          error_message TEXT,
          delivered_at INTEGER NOT NULL
        );
CREATE TABLE push_subscriptions (
          id TEXT PRIMARY KEY,
          student_id TEXT NOT NULL,
          fcm_token TEXT NOT NULL,
          platform TEXT DEFAULT 'web',
          device_info TEXT,
          preferences_json TEXT,
          is_active INTEGER DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_delivered_at INTEGER,
          UNIQUE(student_id, fcm_token)
        );
CREATE TABLE referral_board_adjustments (
    student_id TEXT PRIMARY KEY, delta INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, updated_by TEXT
  , pin_at REAL);
CREATE TABLE referrals (
            id TEXT PRIMARY KEY,
            referrer_id TEXT NOT NULL,
            referred_id TEXT UNIQUE NOT NULL,
            referral_code TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('pending', 'qualified', 'reversed')) DEFAULT 'pending',
            qualifying_order_id TEXT,
            qualified_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL, qualifying_ref TEXT, referrer_coins INTEGER DEFAULT 0, referee_coins INTEGER DEFAULT 0,
            FOREIGN KEY (referrer_id) REFERENCES students(id),
            FOREIGN KEY (referred_id) REFERENCES students(id),
            FOREIGN KEY (qualifying_order_id) REFERENCES orders(internal_id),
            CHECK(referrer_id != referred_id)
          );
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
        status TEXT NOT NULL,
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
        FOREIGN KEY (payment_id) REFERENCES payment_attempts(id),
        FOREIGN KEY (student_id) REFERENCES students(id),
        FOREIGN KEY (admin_id) REFERENCES admin_users(id)
      );
CREATE TABLE role_permissions (
    role_id TEXT NOT NULL,
    permission_id TEXT NOT NULL,
    PRIMARY KEY (role_id, permission_id),
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);
CREATE TABLE roles (
    id TEXT PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    description TEXT,
    created_at INTEGER NOT NULL
  );
CREATE TABLE sections (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT DEFAULT 'active');
CREATE TABLE semesters (
    id TEXT PRIMARY KEY,
    academic_year_id TEXT NOT NULL,
    label TEXT NOT NULL,
    value INTEGER UNIQUE NOT NULL, status TEXT DEFAULT 'active',
    FOREIGN KEY (academic_year_id) REFERENCES academic_years(id)
);
CREATE TABLE sequences (
    prefix_key TEXT PRIMARY KEY,
    last_sequence INTEGER NOT NULL
);
CREATE TABLE staff_push_tokens (
        id TEXT PRIMARY KEY, admin_id TEXT NOT NULL, fcm_token TEXT NOT NULL, device_info TEXT,
        is_active INTEGER DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(admin_id, fcm_token));
CREATE TABLE student_referral_codes (
            student_id TEXT PRIMARY KEY,
            referral_code TEXT UNIQUE NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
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
        updated_at INTEGER NOT NULL,
        block_id TEXT,
        classroom_id TEXT,
        last_login_at INTEGER,
        last_active_at INTEGER, academic_profile_completed INTEGER DEFAULT 0, avatar_url TEXT, user_type TEXT DEFAULT 'student', coin_balance INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (section) REFERENCES sections(id) ON DELETE SET NULL
      );
CREATE TABLE students_new (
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
        updated_at INTEGER NOT NULL,
        block_id TEXT,
        classroom_id TEXT,
        last_login_at INTEGER,
        last_active_at INTEGER,
        FOREIGN KEY (section) REFERENCES sections(id) ON DELETE SET NULL
      );
CREATE TABLE "students_old" (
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
      updated_at INTEGER NOT NULL
  , block_id TEXT, classroom_id TEXT, last_login_at INTEGER, last_active_at INTEGER);
CREATE TABLE "subjects" (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    semester_id TEXT NOT NULL,
    name TEXT NOT NULL,
    code TEXT NOT NULL, status TEXT DEFAULT 'active',
    FOREIGN KEY (branch_id) REFERENCES branches(id),
    FOREIGN KEY (semester_id) REFERENCES semesters(id),
    UNIQUE(branch_id, semester_id, code)
);
CREATE TABLE vendor_blintzy_pricing (
        id TEXT PRIMARY KEY,
        service_type TEXT NOT NULL,
        pricing_method TEXT NOT NULL,
        min_pages INTEGER,
        max_pages INTEGER,
        customer_unit_price REAL NOT NULL,
        vendor_unit_price REAL NOT NULL,
        blintzy_unit_earning REAL NOT NULL,
        is_active INTEGER DEFAULT 1,
        effective_from INTEGER,
        effective_to INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        created_by TEXT,
        notes TEXT
      );
CREATE TABLE "vendors" (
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
, fulfilment_mode TEXT);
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
CREATE TABLE website_content (
    id TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    title TEXT,
    metadata TEXT NOT NULL,
    priority INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'inactive',
    start_time INTEGER,
    end_time INTEGER,
    created_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
CREATE INDEX idx_branches_college ON branches(college_id);
CREATE INDEX idx_coin_ledger_student ON coin_ledger(student_id, created_at DESC);
CREATE INDEX idx_coupons_code ON coupons(code);
CREATE INDEX idx_custom_files_order ON custom_files(order_id);
CREATE INDEX idx_device_accounts_student ON device_accounts(student_id);
CREATE INDEX idx_documents_student ON documents(student_id);
CREATE INDEX idx_fc_vendor ON food_coupons(vendor_id);
CREATE UNIQUE INDEX idx_fcr_checkout ON food_coupon_redemptions(checkout_id);
CREATE INDEX idx_fcr_coupon_student ON food_coupon_redemptions(coupon_id, student_id);
CREATE INDEX idx_food_admin_audit_action ON food_admin_audit_logs(action);
CREATE INDEX idx_food_admin_audit_created ON food_admin_audit_logs(created_at);
CREATE INDEX idx_food_audit_vendor ON food_vendor_audit_logs(vendor_id);
CREATE INDEX idx_food_checkouts_idemp ON food_checkouts(idempotency_key);
CREATE INDEX idx_food_checkouts_number ON food_checkouts(checkout_number);
CREATE INDEX idx_food_checkouts_student ON food_checkouts(student_id);
CREATE INDEX idx_food_ing_vendor ON food_ingredients(vendor_id);
CREATE INDEX idx_food_inv_vendor ON food_inventory_logs(vendor_id);
CREATE INDEX idx_food_issues_order ON food_order_issues(order_id);
CREATE INDEX idx_food_issues_student ON food_order_issues(student_id);
CREATE INDEX idx_food_menu_category ON food_menu_items(category_id);
CREATE INDEX idx_food_menu_vendor ON food_menu_items(vendor_id);
CREATE INDEX idx_food_order_items_order ON food_order_items(order_id);
CREATE INDEX idx_food_orders_checkout ON food_orders(checkout_id);
CREATE INDEX idx_food_orders_idemp ON food_orders(idempotency_key);
CREATE INDEX idx_food_orders_number ON food_orders(order_number);
CREATE INDEX idx_food_orders_otp ON food_orders(pickup_otp);
CREATE INDEX idx_food_orders_qr ON food_orders(pickup_qr_secret);
CREATE INDEX idx_food_orders_student ON food_orders(student_id);
CREATE INDEX idx_food_orders_vendor ON food_orders(vendor_id);
CREATE INDEX idx_food_payouts_vendor ON food_payouts(vendor_id);
CREATE INDEX idx_food_ratings_vendor ON food_order_ratings(vendor_id, created_at);
CREATE INDEX idx_food_settle_vendor ON food_settlements(vendor_id);
CREATE INDEX idx_food_staff_vendor ON food_vendor_staff(vendor_id);
CREATE INDEX idx_food_status_history_order ON food_order_status_history(order_id);
CREATE INDEX idx_food_upi_status ON food_upi_payments(status, created_at);
CREATE INDEX idx_food_vendors_event_scope ON food_vendors(event_scope);
CREATE INDEX idx_manuals_branch ON manuals(branch_id);
CREATE INDEX idx_manuals_semester ON manuals(semester_id);
CREATE INDEX idx_manuals_subject ON manuals(subject_id);
CREATE INDEX idx_manuals_vendor ON manuals(vendor_id);
CREATE INDEX idx_mess_sched_date ON food_mess_schedules(vendor_id, date);
CREATE INDEX idx_notifications_student ON notifications(student_id);
CREATE INDEX idx_offers_active ON offers(is_active);
CREATE INDEX idx_offers_code ON offers(code);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_orders_created ON "orders_old"(created_at);
CREATE INDEX idx_orders_fulfilment_mode ON orders(fulfilment_mode);
CREATE INDEX idx_orders_public_id ON "orders_old"(public_id);
CREATE INDEX idx_orders_status ON "orders_old"(status);
CREATE INDEX idx_orders_student ON "orders_old"(student_id);
CREATE INDEX idx_orders_vendor ON orders(vendor_id);
CREATE INDEX idx_orders_vendor_id ON "orders_old"(vendor_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_push_camp_created ON push_campaigns(created_at DESC);
CREATE INDEX idx_push_camp_status ON push_campaigns(status);
CREATE INDEX idx_push_logs_campaign ON push_delivery_logs(campaign_id);
CREATE INDEX idx_push_logs_student ON push_delivery_logs(student_id);
CREATE INDEX idx_push_sub_active ON push_subscriptions(is_active);
CREATE INDEX idx_push_sub_student ON push_subscriptions(student_id);
CREATE INDEX idx_push_sub_token ON push_subscriptions(fcm_token);
CREATE INDEX idx_referrals_qualifying_order ON referrals(qualifying_order_id);
CREATE INDEX idx_referrals_referred ON referrals(referred_id);
CREATE INDEX idx_referrals_referrer_status ON referrals(referrer_id, status);
CREATE INDEX idx_semesters_year ON semesters(academic_year_id);
CREATE INDEX idx_staff_push_admin ON staff_push_tokens(admin_id);
CREATE INDEX idx_student_ref_code ON student_referral_codes(referral_code);
CREATE INDEX idx_subjects_branch_sem ON subjects(branch_id, semester_id);
CREATE INDEX idx_vendors_fulfilment_mode ON vendors(fulfilment_mode, status);
CREATE INDEX idx_webhook_events_provider_event ON webhook_events(provider_event_id);
