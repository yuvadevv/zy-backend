// Small in-memory request limiter (per server instance). It is a seat belt against floods and brute-force loops;
// the platform firewall (Vercel / Cloudflare) is the real wall. Signed-in people are counted per account (a whole
// college can share ONE wifi IP, so counting by IP alone would block innocent students).
const buckets = new Map();
let lastSweep = 0;

function sweep(now) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
  if (buckets.size > 50_000) buckets.clear(); // memory safety valve
}

/** @returns {{ok:boolean, retryAfter:number}} */
export function hit(key, limit, windowMs, now = Date.now()) {
  sweep(now);
  let b = buckets.get(key);
  if (!b || b.reset <= now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n += 1;
  return { ok: b.n <= limit, retryAfter: Math.max(1, Math.ceil((b.reset - now) / 1000)) };
}

export function clientIp(request) {
  const h = request.headers;
  return (h.get('cf-connecting-ip') || (h.get('x-forwarded-for') || '').split(',')[0].trim() || h.get('x-real-ip') || 'unknown');
}

/** Picks the limit bucket for a request. Returns null when the request should not be limited (CORS preflight, cron, webhooks). */
export function limitFor(request, pathname) {
  if (request.method === 'OPTIONS') return null;
  if (pathname.startsWith('/api/internal/') || pathname.includes('/webhook')) return null; // authenticated by secret / signature
  const ip = clientIp(request);
  if (pathname.startsWith('/api/auth')) return { key: `auth:${ip}`, limit: 60, windowMs: 60_000 };
  const auth = request.headers.get('Authorization');
  if (auth && auth.length > 20) return { key: `u:${auth.slice(-40)}`, limit: 600, windowMs: 60_000 };
  return { key: `ip:${ip}`, limit: 1500, windowMs: 60_000 };
}
