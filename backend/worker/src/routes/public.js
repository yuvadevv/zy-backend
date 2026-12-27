import { errorResponse, successResponse } from '../utils/response.js';
import { computeDeliveryDetails } from '../services/deliveryScheduleService.js';
import { getOrSetCache } from '../utils/cache.js';

export async function handleGetContent(request, env) {
  try {
    const url = new URL(request.url);
    const type = url.searchParams.get('type');
    
    let query = `
      SELECT id, content_type as type, title, metadata, priority, start_time as starts_at, end_time as expires_at 
      FROM website_content 
      WHERE status = 'active' 
      AND (start_time IS NULL OR start_time <= ?)
      AND (end_time IS NULL OR end_time > ?)
    `;
    const params = [Date.now(), Date.now()];

    if (type) {
      query += ` AND content_type = ?`;
      params.push(type);
    }
    
    query += ` ORDER BY priority DESC, created_at DESC`;

    const results = await env.DB.prepare(query).bind(...params).all();
    
    // Parse metadata
    const parsedResults = results.results.map(row => {
      let meta = {};
      try {
        meta = JSON.parse(row.metadata || '{}');
      } catch(e) {}
      
      return {
        id: row.id,
        type: row.type,
        title: row.title,
        message: meta.subtitle || meta.message || meta.description || '',
        cta_label: meta.cta || meta.cta_label || '',
        cta_url: meta.url || meta.cta_url || '',
        image_key: meta.image_key || meta.image_url || '',
        theme: meta.theme || meta.color || '',
        icon: meta.icon || '',
        badge: meta.badge || '',
        priority: row.priority,
        starts_at: row.starts_at,
        expires_at: row.expires_at
      };
    });

    return successResponse({ content: parsedResults }, 200, { 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=120' });
  } catch (err) {
    console.error('Error fetching public content:', err);
    return errorResponse('INTERNAL_ERROR', 'Failed to fetch content', 500);
  }
}

export async function handleGetPlatformStatus(request, env) {
  try {
    // In D1, settings are stored as JSON in platform_settings
    // We only expose public settings to the student app.
    const { value: result } = await getOrSetCache('platform:status', 15000, () =>
      env.DB.prepare('SELECT setting_key, setting_value FROM platform_settings').all()
    );
    const settings = result.results.reduce((acc, row) => {
      try {
        acc[row.setting_key] = row.setting_value ? JSON.parse(row.setting_value) : null;
      } catch (e) {
        acc[row.setting_key] = row.setting_value;
      }
      return acc;
    }, {});

    const isMaintenance = typeof settings.maintenance_mode === 'object' 
      ? Boolean(settings.maintenance_mode?.enabled) 
      : Boolean(settings.maintenance_mode);

    const isComingSoon = typeof settings.coming_soon_enabled === 'object'
      ? Boolean(settings.coming_soon_enabled?.enabled)
      : Boolean(settings.coming_soon_enabled);

    let cleanWhatsApp = settings.support_whatsapp ? String(settings.support_whatsapp).replace(/\D/g, '') : null;
    if (cleanWhatsApp && cleanWhatsApp.length === 11 && cleanWhatsApp.startsWith('0')) cleanWhatsApp = cleanWhatsApp.slice(1);
    if (cleanWhatsApp && cleanWhatsApp.length === 10) cleanWhatsApp = '91' + cleanWhatsApp;

    // Food Service Status & Lock (Main locked by default, testing allowed by default)
    let foodServiceEnabled = true;
    if (settings.food_service_enabled !== undefined) {
      foodServiceEnabled = typeof settings.food_service_enabled === 'object'
        ? Boolean(settings.food_service_enabled?.enabled)
        : (settings.food_service_enabled === true || settings.food_service_enabled === 'true');
    }

    let foodServiceMainLocked = true; // Default: LOCKED on main branch!
    if (settings.food_service_main_locked !== undefined) {
      foodServiceMainLocked = typeof settings.food_service_main_locked === 'object'
        ? Boolean(settings.food_service_main_locked?.enabled)
        : (settings.food_service_main_locked === true || settings.food_service_main_locked === 'true');
    }

    const foodLockMessage = settings.food_service_lock_message ||
      settings.food_service_message ||
      'Campus Food ordering is launching soon! Please check back later.';

    const foodServiceStatus = (!foodServiceEnabled || foodServiceMainLocked) ? 'locked' : 'active';

    // Order Acceptance & Stop Orders (Global & Service-Level)
    let ordersEnabled = true;
    if (settings.orders_enabled !== undefined) {
      ordersEnabled = typeof settings.orders_enabled === 'object'
        ? Boolean(settings.orders_enabled?.enabled)
        : (settings.orders_enabled === true || settings.orders_enabled === 'true');
    }

    let printingOrdersEnabled = true;
    if (settings.printing_orders_enabled !== undefined) {
      printingOrdersEnabled = typeof settings.printing_orders_enabled === 'object'
        ? Boolean(settings.printing_orders_enabled?.enabled)
        : (settings.printing_orders_enabled === true || settings.printing_orders_enabled === 'true');
    }

    let foodOrdersEnabled = true;
    if (settings.food_orders_enabled !== undefined) {
      foodOrdersEnabled = typeof settings.food_orders_enabled === 'object'
        ? Boolean(settings.food_orders_enabled?.enabled)
        : (settings.food_orders_enabled === true || settings.food_orders_enabled === 'true');
    }

    let kreyaOrdersEnabled = true;
    if (settings.kreya_orders_enabled !== undefined) {
      kreyaOrdersEnabled = typeof settings.kreya_orders_enabled === 'object'
        ? Boolean(settings.kreya_orders_enabled?.enabled)
        : (settings.kreya_orders_enabled === true || settings.kreya_orders_enabled === 'true');
    }
    const kreyaPausedMessage = settings.kreya_orders_paused_message || null;

    const ordersPausedMessage = settings.orders_paused_message ||
      'We are temporarily not accepting new orders right now. Please check back soon!';

    const rawDeliverySchedule = settings.delivery_schedule || null;
    const computedDelivery = computeDeliveryDetails(rawDeliverySchedule || {});

    const publicStatus = {
      delivery_schedule: {
        raw: rawDeliverySchedule,
        computed: computedDelivery
      },
      maintenance_mode: isMaintenance,
      maintenance_message: settings.global_banner?.text || 'Platform is under maintenance. Please check back later.',
      coming_soon: isComingSoon,
      support_email: settings.support_email || 'theblintzy@gmail.com',
      support_phone: settings.support_phone || null,
      support_whatsapp: cleanWhatsApp || '919652929243',
      social_links: settings.social_links || { twitter: '', linkedin: '', instagram: '' },
      app_version: settings.app_version || 'APP VERSION V1.0.0',
      terms_pdf_url: settings.terms_pdf_url || null,
      privacy_policy_pdf_url: settings.privacy_policy_pdf_url || null,
      orders_enabled: ordersEnabled,
      printing_orders_enabled: printingOrdersEnabled,
      food_orders_enabled: foodOrdersEnabled,
      kreya_orders_enabled: kreyaOrdersEnabled,
      kreya_orders_paused_message: kreyaPausedMessage,
      orders_paused_message: ordersPausedMessage,
      food_service_enabled: foodServiceEnabled,
      food_service_main_locked: foodServiceMainLocked,
      food_service_testing_allowed: foodServiceEnabled,
      food_service_status: foodServiceStatus,
      food_service_lock_message: foodLockMessage,
      service_timings: {
        printing_service_status: (!ordersEnabled || !printingOrdersEnabled) ? 'paused' : (settings.printing_service_status || 'active'),
        printing_service_start_time: settings.printing_service_start_time || '09:00 AM',
        printing_service_end_time: settings.printing_service_end_time || '06:00 PM',
        pickup_service_status: settings.pickup_service_status || 'active',
        pickup_service_start_time: settings.pickup_service_start_time || '09:00 AM',
        pickup_service_end_time: settings.pickup_service_end_time || '06:00 PM',
        delivery_service_status: settings.delivery_service_status || 'active',
        delivery_service_start_time: settings.delivery_service_start_time || '09:00 AM',
        delivery_service_end_time: settings.delivery_service_end_time || '06:00 PM',
        orders_enabled: ordersEnabled,
        printing_orders_enabled: printingOrdersEnabled,
        food_orders_enabled: foodOrdersEnabled,
        orders_paused_message: ordersPausedMessage,
        food_service_status: foodServiceStatus,
        food_service_enabled: foodServiceEnabled,
        food_service_main_locked: foodServiceMainLocked,
        food_service_testing_allowed: foodServiceEnabled,
        food_service_lock_message: foodLockMessage
      }
    };

    return successResponse(publicStatus, 200, { 'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=60' });
  } catch (err) {
    console.error('Error fetching platform status:', err);
    return errorResponse('INTERNAL_ERROR', 'Failed to fetch platform status', 500);
  }
}

export async function handleGetAcademicOptions(request, env) {
  try {
    const fetchActive = async (table) => {
      try {
        const { results } = await env.DB.prepare(`SELECT * FROM ${table} WHERE status = 'active'`).all();
        return results;
      } catch (e) {
        // Fallback for tables that don't have status yet or don't exist
        return [];
      }
    };

    const [colleges, branches, academicYears, semesters, sections, blocks] = await Promise.all([
      fetchActive('colleges'),
      fetchActive('branches'),
      fetchActive('academic_years'),
      fetchActive('semesters'),
      fetchActive('sections'),
      fetchActive('blocks')
    ]);

    const mapLabelToName = (arr) => arr.map(item => ({ ...item, name: item.name || item.label }));

    return successResponse({
      colleges: mapLabelToName(colleges),
      branches: mapLabelToName(branches),
      academicYears: mapLabelToName(academicYears),
      semesters: mapLabelToName(semesters),
      sections: mapLabelToName(sections),
      blocks: mapLabelToName(blocks)
    });
  } catch (err) {
    console.error('Error fetching academic options:', err);
    return errorResponse('INTERNAL_ERROR', 'Failed to fetch academic options', 500);
  }
}

const DEFAULT_PRICING_SETTINGS = {
  printRates: {
    bw_single: 1.0,
    bw_double: 1.5,
    color_single: 5.0,
    color_double: 8.0
  },
  bindingFees: {
    none: 0,
    spiral: 30.0,
    soft_bound: 50.0,
    hard_bound: 100.0
  },
  defaultDeliveryFee: 40.0
};

export async function handleGetPublicPricingSettings(request, env) {
  try {
    const { results } = await env.DB.prepare(`
      SELECT setting_value
      FROM platform_settings
      WHERE setting_key = 'pricing_settings'
    `).all();

    let settings = DEFAULT_PRICING_SETTINGS;
    if (results && results.length > 0) {
      try {
        const stored = JSON.parse(results[0].setting_value);
        settings = { ...DEFAULT_PRICING_SETTINGS, ...stored };
      } catch (e) {
        console.error('Failed to parse pricing settings', e);
      }
    }

    let launchPricing = null;
    const launchResult = await env.DB.prepare(`
      SELECT setting_value
      FROM platform_settings
      WHERE setting_key = 'launch_pricing_settings'
    `).first();

    if (launchResult && launchResult.setting_value) {
      try {
        launchPricing = JSON.parse(launchResult.setting_value);
      } catch (e) {}
    }

    return successResponse({ settings, launchPricing });
  } catch (err) {
    console.error('Get public pricing settings error:', err);
    return errorResponse('SERVER_ERROR', 'Failed to fetch pricing settings', 500);
  }
}

export async function handleGetCodeTantraSettings(request, env) {
  try {
    const { results } = await env.DB.prepare(`
      SELECT setting_value
      FROM platform_settings
      WHERE setting_key = 'code_tantra_settings'
    `).all();
    let settings = {};
    if (results && results.length > 0) {
      try { settings = JSON.parse(results[0].setting_value); } catch(e) {}
    }
    return successResponse({ settings });
  } catch (err) {
    return errorResponse('SERVER_ERROR', 'Failed to fetch settings', 500);
  }
}

export async function handleGetFaqs(request, env) {
  try {
    const { results } = await env.DB.prepare('SELECT * FROM faqs WHERE status = ? ORDER BY display_order ASC, created_at DESC').bind('active').all();
    return successResponse({ faqs: results });
  } catch (err) {
    console.error('Error fetching FAQs:', err);
    return errorResponse('INTERNAL_ERROR', 'Failed to fetch FAQs', 500);
  }
}

export async function handleGetBindingRules(request, env) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT id, min_pages, max_pages, price, is_active 
       FROM binding_pricing_rules 
       WHERE is_active = 1 
       ORDER BY min_pages ASC`
    ).all();

    return successResponse({ rules: results });
  } catch (err) {
    console.error('Error fetching binding rules:', err);
    return errorResponse('INTERNAL_ERROR', 'Failed to fetch binding rules', 500);
  }
}

export async function handleGetPublicOffers(request, env) {
  try {
    const nowTime = Date.now();
    const { results } = await env.DB.prepare(
      `SELECT id, code, title, description, discount_type, discount_value, max_discount_amount, min_order_amount, eligible_services, eligible_components, badge_text, terms_text, start_time, end_time
       FROM offers 
       WHERE is_active = 1 AND (start_time IS NULL OR start_time <= ?) AND (end_time IS NULL OR end_time >= ?)
       ORDER BY discount_value DESC, created_at DESC`
    ).bind(nowTime, nowTime).all();

    return successResponse({ offers: results || [] });
  } catch (err) {
    console.error('Error fetching public offers:', err);
    return errorResponse('INTERNAL_ERROR', 'Failed to fetch offers', 500);
  }
}

