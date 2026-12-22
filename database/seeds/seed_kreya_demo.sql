-- Repeatable local demo seed for KREYA'27 (6 stalls, 24 menu items)
-- Local development D1 only. Never apply to production.

INSERT OR IGNORE INTO kreya_events (id, name, slug, starts_at, ends_at, is_active, policies_json, created_at, updated_at)
VALUES ('kreya_27', 'KREYA''27', 'kreya-27', 1700000000000, 1900000000000, 1, '{}', 1700000000000, 1700000000000);

INSERT OR IGNORE INTO kreya_stalls (id, event_id, name, category, description, status, approval_status, created_at, updated_at) VALUES
('ks_burger', 'kreya_27', 'The Burger Lab', 'Burgers', 'Smash burgers, crispy chicken & loaded fries', 'active', 'approved', 1700000000000, 1700000000000),
('ks_pizza', 'kreya_27', 'Pizza District', 'Pizza', 'Wood-fired slices, cheesy garlic bread & dips', 'active', 'approved', 1700000000000, 1700000000000),
('ks_chai', 'kreya_27', 'Chai & Chill', 'Beverages', 'Masala chai, cold coffee & bun maska', 'active', 'approved', 1700000000000, 1700000000000),
('ks_crunch', 'kreya_27', 'Crunch Station', 'Snacks', 'Crispy momos, loaded nachos & peri-peri wraps', 'active', 'approved', 1700000000000, 1700000000000),
('ks_sweet', 'kreya_27', 'Sweet Spot', 'Desserts', 'Belgian waffles, fudge brownies & thick shakes', 'active', 'approved', 1700000000000, 1700000000000),
('ks_south', 'kreya_27', 'South Street Bites', 'South Indian', 'Crispy masala dosa, podi idli & filter coffee', 'active', 'approved', 1700000000000, 1700000000000);

INSERT OR IGNORE INTO kreya_menu_items (id, stall_id, name, description, price, stock, is_available, created_at, updated_at) VALUES
('km_b1', 'ks_burger', 'Classic Smash Burger', 'Double patty with melted cheddar & house sauce', 129, 40, 1, 1700000000000, 1700000000000),
('km_b2', 'ks_burger', 'Crispy Chicken Burger', 'Buttermilk fried chicken with slaw', 139, 35, 1, 1700000000000, 1700000000000),
('km_b3', 'ks_burger', 'Peri-Peri Loaded Fries', 'Crisp fries topped with cheese & peri-peri', 89, 50, 1, 1700000000000, 1700000000000),
('km_b4', 'ks_burger', 'Mint Mojito Cooler', 'Chilled mint & lime refresher', 59, 60, 1, 1700000000000, 1700000000000),
('km_p1', 'ks_pizza', 'Margherita Slice', 'Fresh mozzarella, basil & San Marzano sauce', 99, 45, 1, 1700000000000, 1700000000000),
('km_p2', 'ks_pizza', 'Paneer Tikka Slice', 'Smoky tandoori paneer & red onions', 129, 30, 1, 1700000000000, 1700000000000),
('km_p3', 'ks_pizza', 'Cheesy Garlic Bread', '4 pcs toasted with herb butter & mozzarella', 89, 40, 1, 1700000000000, 1700000000000),
('km_p4', 'ks_pizza', 'Jalapeno Dip Cup', 'Creamy spiced jalapeno dip', 25, 80, 1, 1700000000000, 1700000000000),
('km_c1', 'ks_chai', 'Adrak Masala Chai', 'Fresh ginger & cardamom brewed tea', 25, 100, 1, 1700000000000, 1700000000000),
('km_c2', 'ks_chai', 'Iced Cold Coffee', 'Thick blended espresso & vanilla ice cream', 79, 50, 1, 1700000000000, 1700000000000),
('km_c3', 'ks_chai', 'Bun Maska', 'Soft toasted bun with whipped butter', 39, 40, 1, 1700000000000, 1700000000000),
('km_c4', 'ks_chai', 'Samosa (2 pcs)', 'Crispy spiced potato samosas with chutney', 35, 60, 1, 1700000000000, 1700000000000),
('km_r1', 'ks_crunch', 'Kurkure Veg Momos', '6 pcs crunchy fried momos with red chutney', 89, 45, 1, 1700000000000, 1700000000000),
('km_r2', 'ks_crunch', 'Loaded Salsa Nachos', 'Tortilla chips with cheese sauce & jalapenos', 99, 35, 1, 1700000000000, 1700000000000),
('km_r3', 'ks_crunch', 'Paneer Kathi Wrap', 'Flaky paratha wrap with spiced paneer', 109, 30, 1, 1700000000000, 1700000000000),
('km_r4', 'ks_crunch', 'Masala Lemonade', 'Tangy sparkling nimbu pani', 45, 70, 1, 1700000000000, 1700000000000),
('km_w1', 'ks_sweet', 'Belgian Choco Waffle', 'Warm waffle drizzled with dark & milk chocolate', 119, 30, 1, 1700000000000, 1700000000000),
('km_w2', 'ks_sweet', 'Gooey Fudge Brownie', 'Warm walnut-free chocolate fudge brownie', 79, 40, 1, 1700000000000, 1700000000000),
('km_w3', 'ks_sweet', 'Oreo Thick Shake', 'Creamy Oreo cookies & cream milkshake', 99, 35, 1, 1700000000000, 1700000000000),
('km_w4', 'ks_sweet', 'Vanilla Scoop Add-on', 'Single scoop Madagascar vanilla', 30, 50, 1, 1700000000000, 1700000000000),
('km_s1', 'ks_south', 'Ghee Masala Dosa', 'Crisp golden dosa with potato masala & chutneys', 89, 40, 1, 1700000000000, 1700000000000),
('km_s2', 'ks_south', 'Ghee Podi Idli (3 pcs)', 'Mini idlis tossed in spicy podi & ghee', 69, 45, 1, 1700000000000, 1700000000000),
('km_s3', 'ks_south', 'Medu Vada (2 pcs)', 'Crispy lentil donuts with sambar', 59, 50, 1, 1700000000000, 1700000000000),
('km_s4', 'ks_south', 'Filter Coffee', 'Authentic frothy South Indian filter kaapi', 35, 80, 1, 1700000000000, 1700000000000);
