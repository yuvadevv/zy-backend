import { isOpenNow } from './foodHours.js';
import { ensurePreorderColumn, getPricingWindow, priceNow, pricePhase } from '../services/foodPricingService.js';
/**
 * BLINTZY Official Food Configuration: CHOPSTICKS
 * Authoritative catalogue definitions matching college counters.
 */

export const FOOD_VENDORS = {
  CHOPSTICKS: {
    id: 'vendor_canteen_stall',
    name: 'CHOPSTICKS',
    stall_name: 'CHOPSTICKS',
    counter_location: 'Chopsticks Counter (Main Food Court)',
    counterLocation: 'Chopsticks Counter (Main Food Court)',
    description: 'Fast food & authentic biryanis, fried rice, noodles and sizzling starters.',
    image: '/images/food/chopsticks_cover.webp',
    status: 'active',
    onboarding_status: 'approved',
    phone: '919876543211',
    upi_id: 'chopsticks@icici',
    opens_at: '10:00 AM',
    closes_at: '09:00 PM',
    is_accepting_orders: 1
  }
};

// Backwards-compatible aliases for any legacy code referencing CANTEEN_STALL
FOOD_VENDORS.CANTEEN_STALL = FOOD_VENDORS.CHOPSTICKS;

export const CHOPSTICKS_MENU_ITEMS = [
  // CHICKEN ITEMS
  {
    id: 'chopsticks_chk_01',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken Dum Biryani',
    description: 'Aromatic slow-cooked basmati rice layered with marinated tender chicken, saffron, browned onions and whole spices.',
    price: 150,
    category_id: 'biryani',
    categoryId: 'biryani',
    dietary: 'non-veg',
    image: '/images/food/chicken_dum_biryani.webp',
    is_available: 1,
    isAvailable: true,
    stock: 60,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_02',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken Fry Biryani',
    description: 'Flavorful spiced biryani rice topped with crispy, spicy Andhra-style chicken fry pieces.',
    price: 150,
    category_id: 'biryani',
    categoryId: 'biryani',
    dietary: 'non-veg',
    image: '/images/food/chicken_fry_biryani.webp',
    is_available: 1,
    isAvailable: true,
    stock: 50,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_03',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken Fried Rice',
    description: 'Wok-tossed long-grain rice with shredded chicken, scrambled eggs, crisp spring onions and oriental seasoning.',
    price: 100,
    category_id: 'fried-rice',
    categoryId: 'fried-rice',
    dietary: 'non-veg',
    image: '/images/food/chicken_fried_rice.webp',
    is_available: 1,
    isAvailable: true,
    stock: 50,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_04',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken Noodles',
    description: 'Stir-fried noodles loaded with succulent chicken strips, fresh julienned vegetables and spicy chili-garlic soy sauce.',
    price: 100,
    category_id: 'noodles',
    categoryId: 'noodles',
    dietary: 'non-veg',
    image: '/images/food/chicken_noodles.webp',
    is_available: 1,
    isAvailable: true,
    stock: 50,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_05',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken Manchurian',
    description: 'Crispy chicken bites tossed in a tangy, spicy Indo-Chinese dark soya and garlic sauce with capsicum.',
    price: 130,
    category_id: 'starters',
    categoryId: 'starters',
    dietary: 'non-veg',
    image: '/images/food/chicken_manchurian.webp',
    is_available: 1,
    isAvailable: true,
    stock: 40,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_06',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken Mughalai Biryani',
    description: 'Rich royal biryani cooked with egg, cashew paste, rich spices and tender chicken morsels in Mughlai style.',
    price: 180,
    category_id: 'biryani',
    categoryId: 'biryani',
    dietary: 'non-veg',
    image: '/images/food/chicken_mughalai_biryani.webp',
    is_available: 1,
    isAvailable: true,
    stock: 35,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_07',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chilli Chicken',
    description: 'Classic wok-seared boneless chicken tossed with fiery green chillies, onions, garlic and dark soy.',
    price: 150,
    category_id: 'starters',
    categoryId: 'starters',
    dietary: 'non-veg',
    image: '/images/food/chilli_chicken.webp',
    is_available: 1,
    isAvailable: true,
    stock: 45,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_08',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Chicken 65',
    description: 'Famous Andhra hot spiced deep-fried chicken cubes tossed with curry leaves, crushed garlic and curd.',
    price: 160,
    category_id: 'starters',
    categoryId: 'starters',
    dietary: 'non-veg',
    image: '/images/food/chicken_65.webp',
    is_available: 1,
    isAvailable: true,
    stock: 40,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_chk_09',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Pepper Chicken Dry',
    description: 'Chettinad style dry-roasted chicken with fresh crushed black pepper, caramelized onions and curry aromatics.',
    price: 150,
    category_id: 'starters',
    categoryId: 'starters',
    dietary: 'non-veg',
    image: '/images/food/pepper_chicken_dry.webp',
    is_available: 1,
    isAvailable: true,
    stock: 40,
    meal_type: 'all_day'
  },

  // VEG ITEMS
  {
    id: 'chopsticks_veg_01',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Paneer Biryani',
    description: 'Fragrant dum biryani with soft grilled cottage cheese cubes, saffron-infused rice and mint masala.',
    price: 160,
    category_id: 'biryani',
    categoryId: 'biryani',
    dietary: 'veg',
    image: '/images/food/paneer_biryani.webp',
    is_available: 1,
    isAvailable: true,
    stock: 40,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_veg_02',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Mushroom Biryani',
    description: 'Juicy fresh button mushrooms cooked in special aromatic dum spices and fragrant aged basmati rice.',
    price: 160,
    category_id: 'biryani',
    categoryId: 'biryani',
    dietary: 'veg',
    image: '/images/food/mushroom_biryani.webp',
    is_available: 1,
    isAvailable: true,
    stock: 35,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_veg_03',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Veg Fried Rice',
    description: 'High-flame wok tossed rice with freshly chopped carrots, beans, cabbage, bell peppers and mild seasoning.',
    price: 70,
    category_id: 'fried-rice',
    categoryId: 'fried-rice',
    dietary: 'veg',
    image: '/images/food/veg_fried_rice.webp',
    is_available: 1,
    isAvailable: true,
    stock: 60,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_veg_04',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Veg Noodles',
    description: 'Street-style wok fried noodles with garden veggies, spring onion, white pepper and light soy.',
    price: 70,
    category_id: 'noodles',
    categoryId: 'noodles',
    dietary: 'veg',
    image: '/images/food/veg_noodles.webp',
    is_available: 1,
    isAvailable: true,
    stock: 60,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_veg_05',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Veg Manchurian',
    description: 'Golden fried vegetable dumplings simmered in delicious dark garlic-ginger and spring onion sauce.',
    price: 90,
    category_id: 'starters',
    categoryId: 'starters',
    dietary: 'veg',
    image: '/images/food/veg_manchurian.webp',
    is_available: 1,
    isAvailable: true,
    stock: 50,
    meal_type: 'all_day'
  },

  // EGG ITEMS
  {
    id: 'chopsticks_egg_01',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Egg Fried Rice',
    description: 'Wok tossed aromatic rice cooked with scrambled eggs, diced vegetables, cracked pepper and scallions.',
    price: 90,
    category_id: 'fried-rice',
    categoryId: 'fried-rice',
    dietary: 'non-veg',
    image: '/images/food/egg_fried_rice.webp',
    is_available: 1,
    isAvailable: true,
    stock: 50,
    meal_type: 'all_day'
  },
  {
    id: 'chopsticks_egg_02',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Egg Noodles',
    description: 'Classic wok noodles with scrambled farm eggs, shredded vegetables, spices and green onion garnish.',
    price: 90,
    category_id: 'noodles',
    categoryId: 'noodles',
    dietary: 'non-veg',
    image: '/images/food/egg_noodles.webp',
    is_available: 1,
    isAvailable: true,
    stock: 50,
    meal_type: 'all_day'
  },

  // PRAWN ITEMS
  {
    id: 'chopsticks_sea_01',
    vendor_id: 'vendor_canteen_stall',
    vendorId: 'vendor_canteen_stall',
    name: 'Prawn Biryani',
    description: 'Special Coastal Andhra delicacy with spiced marinated fresh prawns layered in fragrant basmati dum rice.',
    price: 180,
    category_id: 'biryani',
    categoryId: 'biryani',
    dietary: 'non-veg',
    image: '/images/food/prawn_biryani.webp',
    is_available: 1,
    isAvailable: true,
    stock: 30,
    meal_type: 'all_day'
  }
];

export const AUTHORITATIVE_FOOD_MENU = CHOPSTICKS_MENU_ITEMS;

export const ITEM_IMAGE_MAP = {
  chopsticks_chk_01: { image: '/images/food/chicken_dum_biryani.webp' },
  chopsticks_chk_02: { image: '/images/food/chicken_fry_biryani.webp' },
  chopsticks_chk_03: { image: '/images/food/chicken_fried_rice.webp' },
  chopsticks_chk_04: { image: '/images/food/chicken_noodles.webp' },
  chopsticks_chk_05: { image: '/images/food/chicken_manchurian.webp' },
  chopsticks_chk_06: { image: '/images/food/chicken_mughalai_biryani.webp' },
  chopsticks_chk_07: { image: '/images/food/chilli_chicken.webp' },
  chopsticks_chk_08: { image: '/images/food/chicken_65.webp' },
  chopsticks_chk_09: { image: '/images/food/pepper_chicken_dry.webp' },
  chopsticks_veg_01: { image: '/images/food/paneer_biryani.webp' },
  chopsticks_veg_02: { image: '/images/food/mushroom_biryani.webp' },
  chopsticks_veg_03: { image: '/images/food/veg_fried_rice.webp' },
  chopsticks_veg_04: { image: '/images/food/veg_noodles.webp' },
  chopsticks_veg_05: { image: '/images/food/veg_manchurian.webp' },
  chopsticks_egg_01: { image: '/images/food/egg_fried_rice.webp' },
  chopsticks_egg_02: { image: '/images/food/egg_noodles.webp' },
  chopsticks_sea_01: { image: '/images/food/prawn_biryani.webp' },
  biryani: '/images/food/chicken_dum_biryani.webp',
  'fried-rice': '/images/food/chicken_fried_rice.webp',
  noodles: '/images/food/chicken_noodles.webp',
  starters: '/images/food/chicken_65.webp'
};

export function getFoodImageFallback(id, categoryId) {
  return ITEM_IMAGE_MAP[id]?.image || ITEM_IMAGE_MAP[categoryId] || '/images/food/chopsticks_cover.webp';
}

export async function seedInitialMenuItems(db) {
  try {
    const existing = await db.prepare('SELECT COUNT(*) as count FROM food_menu_items').first();
    if (existing && existing.count > 0) return;
    const now = Date.now();
    for (const item of CHOPSTICKS_MENU_ITEMS) {
      await db.prepare(`
        INSERT INTO food_menu_items (id, vendor_id, name, description, price, category_id, dietary, image, is_available, stock, meal_type, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        item.id,
        item.vendor_id,
        item.name,
        item.description,
        item.price,
        item.category_id,
        item.dietary,
        item.image,
        item.is_available,
        item.stock,
        item.meal_type,
        now,
        now
      ).run();
    }
  } catch (e) {
    console.error('seedInitialMenuItems error:', e);
  }
}

/**
 * Validates and prices items for single-vendor order requests
 */
export async function validateAndPriceFoodOrder(dbOrItems, rawItemsOrVendorId, requestedVendorId) {
  let db = null;
  let rawItems = [];
  let vendorIdParam = null;

  if (dbOrItems && typeof dbOrItems.prepare === 'function') {
    db = dbOrItems;
    rawItems = rawItemsOrVendorId || [];
    vendorIdParam = requestedVendorId || null;
  } else {
    rawItems = dbOrItems || [];
    vendorIdParam = rawItemsOrVendorId || null;
  }

  if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
    return { success: false, error: 'Order must contain at least one item.' };
  }

  let resolvedVendorId = vendorIdParam || null;
  let lastVendorMeta = null;
  let validatedItems = [];
  let subtotal = 0;

  let pricingWin = null;
  for (const item of rawItems) {
    const productId = item.productId || item.id;
    const quantity = parseInt(item.quantity, 10);

    if (!productId) {
      return { success: false, error: 'Each order item must specify a valid productId.' };
    }

    if (isNaN(quantity) || quantity < 1 || quantity > 20) {
      return { success: false, error: `Invalid quantity for item ${productId}. Must be between 1 and 20.` };
    }

    let catalogueProduct = null;

    if (db) {
      try {
        if (!pricingWin) { await ensurePreorderColumn(db); pricingWin = await getPricingWindow(db); }
        const row = await db.prepare(`
          SELECT m.*, v.id as vendor_row_id, v.name as vendor_name, v.counter_location, v.status as vendor_status,
                 v.is_accepting_orders as vendor_accepting, v.opening_hours as vendor_hours
          FROM food_menu_items m
          LEFT JOIN food_vendors v ON m.vendor_id = v.id
          WHERE m.id = ?
        `).bind(productId).first();

        if (row) {
          // The item MUST belong to a real, active vendor that is accepting orders.
          // (Previously a missing vendor fell through as "active" with hard-coded CHOPSTICKS details.)
          if (!row.vendor_row_id) {
            return { success: false, error: `Item "${row.name}" is not linked to a vendor and cannot be ordered.` };
          }
          if (row.vendor_status !== 'active') {
            return { success: false, error: `${row.vendor_name || 'This vendor'} is currently unavailable.` };
          }
          if (row.vendor_accepting === 0) {
            return { success: false, error: `${row.vendor_name || 'This vendor'} is not accepting orders right now.` };
          }
          if (!isOpenNow(row.vendor_hours)) {
            return { success: false, error: `${row.vendor_name || 'This counter'} is closed right now (open ${row.vendor_hours}).` };
          }
          catalogueProduct = {
            id: row.id,
            name: row.name,
            categoryId: row.category_id,
            dietary: row.dietary,
            price: priceNow(row, pricingWin),
            pricePhase: pricePhase(row, pricingWin),
            stock: row.stock,
            isAvailable: row.is_available === 1,
            vendorId: row.vendor_id,
            vendorName: row.vendor_name,
            counterLocation: row.counter_location || `${row.vendor_name} Counter`
          };
        }
      } catch (err) {
        console.error('Error fetching menu item from DB:', err);
        return { success: false, error: 'The menu is temporarily unavailable. Please try again in a moment.' };
      }
    }

    // Static catalogue is ONLY for DB-less unit tests; with a database the DB is the single source of truth
    if (!catalogueProduct && !db) {
      catalogueProduct = CHOPSTICKS_MENU_ITEMS.find((p) => p.id === productId);
    }

    if (!catalogueProduct) {
      return { success: false, error: `Food product "${productId}" not found in campus menu.` };
    }

    lastVendorMeta = { id: catalogueProduct.vendorId, name: catalogueProduct.vendorName, counterLocation: catalogueProduct.counterLocation };
    if (!resolvedVendorId) {
      resolvedVendorId = catalogueProduct.vendorId;
    } else if (resolvedVendorId !== catalogueProduct.vendorId) {
      return {
        success: false,
        error: 'Multi-counter items detected in single order. Please use multi-order checkout.'
      };
    }

    if (!catalogueProduct.isAvailable) {
      return { success: false, error: `Item "${catalogueProduct.name}" is currently sold out.` };
    }

    if (catalogueProduct.stock !== undefined && catalogueProduct.stock < quantity) {
      return { success: false, error: `Item "${catalogueProduct.name}" has only ${catalogueProduct.stock} portions remaining.` };
    }

    const itemTotal = catalogueProduct.price * quantity;
    subtotal += itemTotal;

    validatedItems.push({
      productId: catalogueProduct.id,
      name: catalogueProduct.name,
      categoryId: catalogueProduct.categoryId,
      dietary: catalogueProduct.dietary,
      vendorId: catalogueProduct.vendorId,
      unitPrice: catalogueProduct.price,
      pricePhase: catalogueProduct.pricePhase || 'event',
      quantity,
      itemTotal,
      cookingNotes: item.cookingNotes || item.specialInstructions ? String(item.cookingNotes || item.specialInstructions).slice(0, 150).trim() : null,
    });
  }

  const vendorObj = (db && lastVendorMeta) ? lastVendorMeta : (Object.values(FOOD_VENDORS).find((v) => v.id === resolvedVendorId) || FOOD_VENDORS.CHOPSTICKS);

  return {
    success: true,
    vendorId: resolvedVendorId,
    vendorName: vendorObj.name,
    counterLocation: vendorObj.counterLocation || vendorObj.counter_location,
    items: validatedItems,
    subtotal,
    deliveryFee: 0,
    platformFee: 0,
    tax: 0,
    grandTotal: subtotal
  };
}

/**
 * Validates and prices items grouped by vendor for unified multi-counter checkout sessions.
 */
export async function validateAndPriceFoodMultiOrder(dbOrItems, rawItemsOrNothing, opts = {}) {
  let db = null;
  let rawItems = [];

  if (dbOrItems && typeof dbOrItems.prepare === 'function') {
    db = dbOrItems;
    rawItems = rawItemsOrNothing || [];
  } else {
    rawItems = dbOrItems || [];
  }

  if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
    return { success: false, error: 'Order must contain at least one item.' };
  }

  const vendorGroupsMap = new Map();
  let checkoutSubtotal = 0;

  let pricingWin = null;
  for (const item of rawItems) {
    const productId = item.productId || item.id;
    const quantity = parseInt(item.quantity, 10);

    if (!productId) {
      return { success: false, error: 'Each order item must specify a valid productId.' };
    }

    if (isNaN(quantity) || quantity < 1 || quantity > 20) {
      return { success: false, error: `Invalid quantity for item ${productId}. Must be between 1 and 20.` };
    }

    let catalogueProduct = null;

    if (db) {
      try {
        if (!pricingWin) { await ensurePreorderColumn(db); pricingWin = await getPricingWindow(db); }
        const row = await db.prepare(`
          SELECT m.*, v.id as vendor_row_id, v.name as vendor_name, v.counter_location, v.status as vendor_status,
                 v.is_accepting_orders as vendor_accepting, v.opening_hours as vendor_hours
          FROM food_menu_items m
          LEFT JOIN food_vendors v ON m.vendor_id = v.id
          WHERE m.id = ?
        `).bind(productId).first();

        if (row) {
          // The item MUST belong to a real, active vendor that is accepting orders.
          // (Previously a missing vendor fell through as "active" with hard-coded CHOPSTICKS details.)
          if (!row.vendor_row_id) {
            return { success: false, error: `Item "${row.name}" is not linked to a vendor and cannot be ordered.` };
          }
          if (row.vendor_status !== 'active') {
            return { success: false, error: `${row.vendor_name || 'This vendor'} is currently unavailable.` };
          }
          if (row.vendor_accepting === 0) {
            return { success: false, error: `${row.vendor_name || 'This vendor'} is not accepting orders right now.` };
          }
          if (!isOpenNow(row.vendor_hours)) {
            return { success: false, error: `${row.vendor_name || 'This counter'} is closed right now (open ${row.vendor_hours}).` };
          }
          catalogueProduct = {
            id: row.id,
            name: row.name,
            categoryId: row.category_id,
            dietary: row.dietary,
            // Cash at the stall always pays the event-day price (opts.eventDayPrices); online pays the price of the current phase
            price: opts.eventDayPrices ? Number(row.price) : priceNow(row, pricingWin),
            pricePhase: opts.eventDayPrices ? 'event' : pricePhase(row, pricingWin),
            stock: row.stock,
            isAvailable: row.is_available === 1,
            vendorId: row.vendor_id,
            vendorName: row.vendor_name,
            counterLocation: row.counter_location || `${row.vendor_name} Counter`
          };
        }
      } catch (err) {
        console.error('Error fetching menu item from DB in multi-order:', err);
        return { success: false, error: 'The menu is temporarily unavailable. Please try again in a moment.' };
      }
    }

    // Static catalogue is ONLY for DB-less unit tests; with a database the DB is the single source of truth
    if (!catalogueProduct && !db) {
      catalogueProduct = CHOPSTICKS_MENU_ITEMS.find((p) => p.id === productId);
    }

    if (!catalogueProduct) {
      return { success: false, error: `Food product "${productId}" not found in campus menu.` };
    }

    if (!catalogueProduct.isAvailable) {
      return { success: false, error: `Item "${catalogueProduct.name}" is currently sold out.` };
    }

    if (catalogueProduct.stock !== undefined && catalogueProduct.stock < quantity) {
      return { success: false, error: `Item "${catalogueProduct.name}" has only ${catalogueProduct.stock} portions remaining.` };
    }

    const itemTotal = catalogueProduct.price * quantity;
    checkoutSubtotal += itemTotal;

    const validatedItem = {
      productId: catalogueProduct.id,
      name: catalogueProduct.name,
      categoryId: catalogueProduct.categoryId,
      dietary: catalogueProduct.dietary,
      vendorId: catalogueProduct.vendorId,
      vendorName: catalogueProduct.vendorName,
      counterLocation: catalogueProduct.counterLocation,
      unitPrice: catalogueProduct.price,
      pricePhase: catalogueProduct.pricePhase || 'event',
      quantity,
      itemTotal,
      cookingNotes: item.cookingNotes || item.specialInstructions ? String(item.cookingNotes || item.specialInstructions).slice(0, 150).trim() : null,
    };

    const vId = catalogueProduct.vendorId;
    if (!vendorGroupsMap.has(vId)) {
      const vendorObj = db ? {
        id: vId,
        name: catalogueProduct.vendorName,
        counterLocation: catalogueProduct.counterLocation,
      } : (Object.values(FOOD_VENDORS).find((v) => v.id === vId) || {
        id: vId,
        name: catalogueProduct.vendorName,
        counterLocation: catalogueProduct.counterLocation,
      });

      vendorGroupsMap.set(vId, {
        vendorId: vId,
        vendorName: vendorObj.name,
        counterLocation: vendorObj.counterLocation || vendorObj.counter_location,
        items: [],
        subtotal: 0,
        grandTotal: 0,
      });
    }

    const group = vendorGroupsMap.get(vId);
    group.items.push(validatedItem);
    group.subtotal += itemTotal;
    group.grandTotal += itemTotal;
  }

  const vendorGroups = Array.from(vendorGroupsMap.values());

  return {
    success: true,
    vendorGroups,
    checkoutSubtotal,
    checkoutGrandTotal: checkoutSubtotal,
    deliveryFee: 0,
    platformFee: 0,
    tax: 0,
  };
}
