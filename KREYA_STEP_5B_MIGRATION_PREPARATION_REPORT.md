# KREYA'27 — STEP 5B: MIGRATION PREPARATION REPORT

## 1. Exact Migration File Created
- `zy-backend/database/migrations/0017_kreya_event.sql`
- Follows `0016_mess_bookings.sql` in `zy-backend/database/migrations/`.

## 2. Tables, Columns, Indexes & Constraints Added
- `kreya_events`: Event schedule (`starts_at`, `ends_at`), `is_active`, `policies_json`, `UNIQUE(slug)`.
- `kreya_stalls`: `event_id` FK, `vendor_id`, `status`, `approval_status`, indexed by `(event_id, approval_status, status)`.
- `kreya_menu_items`: `stall_id` FK, `price >= 0`, `stock >= 0`, `is_available`, indexed by `(stall_id, is_available)`.
- `kreya_orders`: `event_id` & `stall_id` FKs, `total >= 0`, `UNIQUE(ticket_code)`, `UNIQUE(idempotency_key)`, indexed by `(student_id, created_at)` and `(stall_id, order_status)`.
- `kreya_order_items`: `order_id` & `item_id` FKs, `unit_price >= 0`, `quantity > 0`, `line_total >= 0`.
- `kreya_tickets`: `order_id` & `stall_id` FKs, `UNIQUE(order_id)`, `status`, `redeemed_at`, `redeemed_by`.
- `kreya_webhook_events`: `event_id` PK for webhook deduplication.
- `kreya_notifications`: `dedupe_key` UNIQUE for retry-safe notifications.
- `kreya_audit_logs`: `actor_id`, `action`, `target_id`, `metadata_json`, `created_at`.

## 3. Safety & Compatibility
- Strictly idempotent (`CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`).
- Zero `DROP`, `TRUNCATE`, `DELETE`, or non-idempotent `ALTER TABLE ADD COLUMN`.
- Existing BLINTZY Printing, Food Canteen, and Mess tables remain untouched.
- Not applied to D1 staging or production (local preparation only).
