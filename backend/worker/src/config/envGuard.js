// Fail-closed environment selection and staging safety guard

export function resolveRuntimeEnv(processEnv = process.env) {
  const raw = (processEnv.BLINTZY_ENV || processEnv.ENVIRONMENT || processEnv.NODE_ENV || 'development').toLowerCase();
  if (raw === 'staging' || raw === 'production' || raw === 'development') return raw;
  return 'development';
}

export function getEnvFileName(runtimeEnv) {
  return runtimeEnv === 'staging' ? '.env.staging' : '.env';
}

const REQUIRED_STAGING_VARS = [
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_DATABASE_ID',
  'CLOUDFLARE_D1_API_TOKEN',
  'CLOUDFLARE_R2_API_TOKEN',
  'R2_DOCUMENTS_BUCKET',
  'R2_BUCKET_NAME_CUSTOM_UPLOADS',
  'R2_PUBLIC_MEDIA_BUCKET',
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET'
];

export function validateStagingEnv(env) {
  const missing = REQUIRED_STAGING_VARS.filter((k) => !env[k] || String(env[k]).trim() === '');
  if (missing.length > 0) {
    throw new Error(`Staging startup aborted: missing required environment variables: ${missing.join(', ')}`);
  }

  if (String(env.RAZORPAY_KEY_ID).startsWith('rzp_live_')) {
    throw new Error('Staging startup aborted: live Razorpay key (rzp_live_*) is not allowed in staging.');
  }

  const apiUrl = env.WORKER_URL || env.PUBLIC_API_URL || '';
  if (apiUrl.includes('app.blintzy.com')) {
    throw new Error('Staging startup aborted: production API URL is not allowed in staging.');
  }
}

export function validateStagingManifest(env, manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Staging startup aborted: staging resource manifest is missing.');
  }

  if (env.CLOUDFLARE_ACCOUNT_ID !== manifest.cloudflareAccountId) {
    throw new Error('Staging startup aborted: CLOUDFLARE_ACCOUNT_ID does not match staging manifest.');
  }
  if (env.CLOUDFLARE_DATABASE_ID !== manifest.d1DatabaseId) {
    throw new Error('Staging startup aborted: CLOUDFLARE_DATABASE_ID does not match staging manifest.');
  }
  if (
    env.R2_DOCUMENTS_BUCKET !== manifest.r2Buckets?.documents ||
    env.R2_BUCKET_NAME_CUSTOM_UPLOADS !== manifest.r2Buckets?.customUploads ||
    env.R2_PUBLIC_MEDIA_BUCKET !== manifest.r2Buckets?.publicMedia
  ) {
    throw new Error('Staging startup aborted: R2 bucket names do not match staging manifest.');
  }
  if (env.SUPABASE_URL !== manifest.supabaseUrl) {
    throw new Error('Staging startup aborted: SUPABASE_URL does not match staging manifest.');
  }
  if (!String(env.RAZORPAY_KEY_ID || '').startsWith(manifest.razorpayKeyPrefix || 'rzp_test_')) {
    throw new Error('Staging startup aborted: RAZORPAY_KEY_ID does not match staging manifest.');
  }
}
