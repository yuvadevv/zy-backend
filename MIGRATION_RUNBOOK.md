# BLINTZY backend: Vercel to Cloudflare Workers

Status: Phase 1 and 2 done locally. NOTHING is deployed to Cloudflare. Vercel is untouched.

## What changed (files)
- `wrangler.toml`: added `staging` and `production` environments (D1 + 3 R2 bindings, smart placement, cron). Old copy: `scratch/wrangler.toml.before`.
- `package.json`: added `wrangler` (dev dependency) and scripts `dev:worker`, `deploy:staging`, `deploy:production`, `tail:staging`.
- `backend/worker/src/routes/food.js` (~line 2723): on Workers `process.env` is empty, so the "is this production" check now treats Workers as production (no demo staff seeded).
- `.dev.vars` (git-ignored, fake local values only).

## Secrets (names only; set with `npx wrangler secret put NAME --env staging`)
SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET,
FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_KEY), CRON_SECRET,
GUEST_TOKEN_SECRET, SETTINGS_ENCRYPTION_KEY, PAYMENT_MODE (staging: leave unset or "razorpay" with rzp_test keys).
Not needed on Workers (bindings replace them): CLOUDFLARE_* and R2_* tokens.
Use staging values from `.env.staging` (test Razorpay, separate Supabase). Never reuse live keys in staging.

## Verified locally (real Workers runtime, `wrangler dev --local`, throwaway local D1)
19/19 checks: stall + menu creation, student and guest checkout with payment verify, pickup code and token, stock race (12 buyers, 6 portions, exactly 6 win), admin/stall access, forged tokens, CORS, cron handler, bindings. 42/42 existing test files pass. Uploads of 1, 20 and 45 MB through the R2 binding round-trip byte-identical (local R2 does not enforce the 128 MB memory cap; re-test on real staging).

## Not yet verified
Real staging deploy, real Supabase login on Workers, Razorpay test webhook, FCM push, real D1 latency, load test, Free-plan limits in practice.

## Next phases
1. Staging deploy: `npx wrangler login` (you do the browser login), `npx wrangler secret bulk` from `.env.staging`, `npm run deploy:staging`. Staging D1 already has 54 tables; compare schema with production before testing.
2. Test staging with the staging frontends/URL, then k6 load test against the staging Worker only.
3. Production (needs your approval): create secrets, `npm run deploy:production` to a new hostname (e.g. api.blintzy.com), point ONE frontend at it, watch, then the other. Move Razorpay webhook last. Disable the Vercel cron only after the Worker cron works.

## Rollback
Both backends use the same production D1/R2, so rollback is changing the frontend API URL back to https://app.blintzy.com and redeploying the frontends. Vercel stays running.
