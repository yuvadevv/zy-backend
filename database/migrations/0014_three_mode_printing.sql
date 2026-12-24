-- Migration 0014: Three-Mode Printing Fulfilment & Multi-Vendor Routing
-- Non-destructive: all new columns are nullable; existing orders and vendors are preserved.

ALTER TABLE vendors ADD COLUMN fulfilment_mode TEXT;
CREATE INDEX IF NOT EXISTS idx_vendors_fulfilment_mode ON vendors(fulfilment_mode, status);

ALTER TABLE payment_attempts ADD COLUMN fulfilment_mode TEXT;
ALTER TABLE payment_attempts ADD COLUMN delivery_block TEXT;
ALTER TABLE payment_attempts ADD COLUMN pickup_location TEXT;
ALTER TABLE payment_attempts ADD COLUMN pricing_snapshot TEXT;

ALTER TABLE orders ADD COLUMN fulfilment_mode TEXT;
ALTER TABLE orders ADD COLUMN delivery_block TEXT;
ALTER TABLE orders ADD COLUMN pickup_location TEXT;
ALTER TABLE orders ADD COLUMN pricing_snapshot TEXT;
CREATE INDEX IF NOT EXISTS idx_orders_fulfilment_mode ON orders(fulfilment_mode);
