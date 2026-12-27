// CORS allowlist. Fail-closed: unknown origins get no Access-Control-Allow-Origin header.
// Extra origins can be supplied via ALLOWED_ORIGINS (comma-separated, exact match).
const DEFAULT_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https:\/\/([a-z0-9-]+\.)*blintzy\.com$/,
];

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const isProd = (env) => env.VERCEL === '1' || env.ENVIRONMENT === 'production' || env.NODE_ENV === 'production';

export function resolveAllowedOrigin(origin, env = {}) {
  if (!origin) return null;
  // Pages running on someone's own localhost must never be trusted by the live API
  if (LOCAL.test(origin) && isProd(env)) return null;
  const extra = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return origin;
  return DEFAULT_PATTERNS.some((re) => re.test(origin)) ? origin : null;
}

export function applyCors(headers, origin, env) {
  const allowed = resolveAllowedOrigin(origin, env);
  if (!allowed) return headers;
  headers.set('Access-Control-Allow-Origin', allowed);
  headers.set('Vary', 'Origin');
  headers.set('Access-Control-Allow-Credentials', 'true');
  return headers;
}
