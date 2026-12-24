# BLINTZY backend — go-live checklist

Tick these after deploying to production. Names only; never write secret values in this file.

## 1. Environment variables (Vercel / Cloudflare)
- `ENVIRONMENT=production` (must NOT be `development`, otherwise mock payments are allowed)
- Remove `PAYMENT_MODE=mock` completely
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (live keys; webhook URL set in Razorpay dashboard)
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (or `FIREBASE_SERVICE_ACCOUNT_KEY`) — push notifications
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_DATABASE_ID`, `CLOUDFLARE_D1_API_TOKEN`, `CLOUDFLARE_R2_API_TOKEN` (Vercel only)
- `CRON_SECRET` (cron endpoint refuses to run without it) and `ALLOWED_ORIGINS`
- Rotate every key that was ever pasted in chat or committed.

## 2. Database
- Migration `0014_three_mode_printing.sql` applied to the production D1 (live dev DB: done).
  Confirm it is also applied to the staging DB before testing printing checkout there.
- `food_menu_items.sort_order` is added automatically on first use.

## 3. Notifications to test once on production
| Event | Who gets it | Where it is sent |
|---|---|---|
| Print payment received | student | routes/payments.js |
| Print status: accepted / printing / ready / out for delivery / delivered / cancelled | student | services/adminService.js (bulk + single status update) |
| Refund processed | student | routes/admin.js |
| Food payment successful | student | routes/payments.js, routes/food.js |
| Food: cooking / ready / collected / cancelled | student | routes/admin/food.js `notifyFoodStatus` |
| New food order | counter staff (in-app beep while portal open) | admin counter portal |
| Owner compose / broadcast / scheduled campaign | students | routes/admin/notifications.js, routes/pushNotifications.js |

Test with one real student account that has installed the app and allowed notifications.

## 4. Scheduled jobs
- Cloudflare cron or Vercel cron calls `/api/internal/cron` with `Authorization: Bearer $CRON_SECRET`.
  It expires unpaid food orders and sends due scheduled broadcasts. Vercel Hobby only allows daily cron — scheduled
  broadcasts are also sent when the owner opens the campaigns list.

## 5. Smoke test after deploy
1. Student places a food order with real (small) payment → staff sees it → cooking → ready → pickup code → collected; student gets 4 notifications.
2. Student places a print order → payment → admin changes status → student gets notifications.
3. Owner sends a broadcast to one student, then deletes it.
4. KREYA'27 page shows the countdown until 29 Dec 2026, 12:00 AM IST.
