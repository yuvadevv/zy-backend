-- KREYA'27 fest stalls are food counters flagged with event_scope = 'kreya27'.
-- The backend adds these columns itself (ensureFoodTables) the first time it runs; this file is the same change for manual runs.
ALTER TABLE food_vendors ADD COLUMN event_scope TEXT;
ALTER TABLE food_vendors ADD COLUMN stall_tagline TEXT;
ALTER TABLE food_vendors ADD COLUMN stall_cuisine TEXT;
ALTER TABLE food_vendors ADD COLUMN stall_sort INTEGER DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_food_vendors_event_scope ON food_vendors(event_scope);
