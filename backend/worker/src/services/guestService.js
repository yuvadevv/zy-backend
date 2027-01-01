/**
 * KREYA guest pass: visitors from other colleges can order from fest stalls without installing the app or signing up.
 * They give a name, college and mobile number once and get a signed pass (token). The pass only works for fest food orders.
 */
const PASS_DAYS = 7;
const MAX_PASSES_PER_PHONE_PER_DAY = 5;

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function guestSecret(env) {
  return env.GUEST_TOKEN_SECRET || env.SETTINGS_ENCRYPTION_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.JWT_SECRET || '';
}

async function sign(env, payload) {
  const secret = guestSecret(env);
  if (!secret) throw new Error('GUEST_SECRET_MISSING');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
}

let schemaReady = false;
export async function ensureGuestSchema(db) {
  if (schemaReady) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS kreya_guests (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, college TEXT NOT NULL,
    created_at INTEGER NOT NULL, last_seen_at INTEGER
  )`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS idx_kreya_guests_phone ON kreya_guests(phone, created_at)').run();
  schemaReady = true;
}

/** Clean and check what the visitor typed. Returns { error } or { name, phone, college }. */
export function cleanGuestInput(body) {
  const name = String(body?.name ?? '').replace(/\s+/g, ' ').trim();
  const college = String(body?.college ?? '').replace(/\s+/g, ' ').trim();
  let phone = String(body?.phone ?? '').replace(/[\s\-()]/g, '');
  phone = phone.replace(/^(\+91|91|0)(?=\d{10}$)/, '');
  if (name.length < 2 || name.length > 60) return { error: 'Please enter your name (2 to 60 letters).' };
  if (!/^[\p{L}\p{M}. '’-]+$/u.test(name)) return { error: 'Name can have only letters and spaces.' };
  if (!/^[6-9]\d{9}$/.test(phone)) return { error: 'Please enter a valid 10-digit mobile number.' };
  if (college.length < 2 || college.length > 80) return { error: 'Please enter your college name.' };
  return { name, phone, college };
}

export async function registerGuest(env, body) {
  const v = cleanGuestInput(body);
  if (v.error) return { status: 400, code: 'BAD_REQUEST', message: v.error };
  if (!guestSecret(env)) return { status: 503, code: 'SERVER_ERROR', message: 'Guest ordering is not set up yet. Please use the app.' };
  await ensureGuestSchema(env.DB);
  const now = Date.now();
  const recent = await env.DB.prepare('SELECT COUNT(*) AS c FROM kreya_guests WHERE phone = ? AND created_at > ?').bind(v.phone, now - 24 * 3600 * 1000).first();
  if ((recent?.c || 0) >= MAX_PASSES_PER_PHONE_PER_DAY) return { status: 429, code: 'RATE_LIMITED', message: 'Too many sign-ins for this number today. Please try again later.' };
  const id = `guest_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  await env.DB.prepare('INSERT INTO kreya_guests (id, name, phone, college, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, v.name, v.phone, v.college, now, now).run();
  const exp = now + PASS_DAYS * 24 * 3600 * 1000;
  const token = `guest.${id}.${exp}.${await sign(env, `${id}.${exp}`)}`;
  return { status: 201, data: { token, expiresAt: exp, guest: { id, name: v.name, phone: v.phone, college: v.college } } };
}

const squash = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const recoverTries = new Map(); // phone -> [timestamps]; per server instance, enough to stop guessing

/**
 * "Find my orders": a visitor who lost their pass proves it is them with the mobile number they ordered with PLUS either the
 * name they typed or the token number of one of their orders. Returns a fresh pass for their guest account.
 */
export async function recoverGuest(env, body) {
  const v = cleanGuestInput({ name: 'Guest', college: 'Guest', phone: body?.phone });
  if (v.error) return { status: 400, code: 'BAD_REQUEST', message: v.error };
  const check = squash(body?.check);
  if (check.length < 3) return { status: 400, code: 'BAD_REQUEST', message: 'Enter your name or one of your token numbers.' };
  if (!guestSecret(env)) return { status: 503, code: 'SERVER_ERROR', message: 'Guest ordering is not set up yet.' };
  const now = Date.now();
  const tries = (recoverTries.get(v.phone) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (tries.length >= 8) return { status: 429, code: 'RATE_LIMITED', message: 'Too many tries. Please wait a few minutes.' };
  tries.push(now); recoverTries.set(v.phone, tries);
  await ensureGuestSchema(env.DB);
  const guests = (await env.DB.prepare('SELECT id, name, phone, college, created_at FROM kreya_guests WHERE phone = ? ORDER BY created_at DESC LIMIT 20').bind(v.phone).all()).results || [];
  const notFound = { status: 404, code: 'NOT_FOUND', message: 'We could not find orders with those details. Check the number and the name or token.' };
  if (!guests.length) return notFound;
  const ids = guests.map((g) => g.id);
  const marks = ids.map(() => '?').join(',');
  const orders = (await env.DB.prepare(`SELECT student_id, token_number FROM food_orders WHERE student_id IN (${marks}) AND order_status != 'payment_pending' ORDER BY created_at DESC LIMIT 50`).bind(...ids).all()).results || [];
  const nameOk = guests.some((g) => squash(g.name) === check);
  const tokenOk = orders.some((o) => squash(o.token_number) === check);
  if (!nameOk && !tokenOk) return notFound;
  if (!orders.length) return { status: 404, code: 'NOT_FOUND', message: 'No paid orders found for this number yet.' };
  const g = guests.find((x) => x.id === orders[0].student_id) || guests[0];
  const exp = now + PASS_DAYS * 24 * 3600 * 1000;
  const token = `guest.${g.id}.${exp}.${await sign(env, `${g.id}.${exp}`)}`;
  return { status: 200, data: { token, expiresAt: exp, guest: { id: g.id, name: g.name, phone: g.phone, college: g.college } } };
}

/** Check a pass. Returns the guest ({ id, name, phone, college }) or null. */
export async function verifyGuestToken(env, db, token) {
  try {
    const m = /^guest\.(guest_[a-f0-9]{16})\.(\d{10,15})\.([A-Za-z0-9_-]{20,})$/.exec(String(token || ''));
    if (!m) return null;
    const [, id, exp, sig] = m;
    if (Number(exp) < Date.now()) return null;
    const want = await sign(env, `${id}.${exp}`);
    if (want.length !== sig.length) return null;
    let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
    if (diff !== 0) return null;
    await ensureGuestSchema(db);
    const g = await db.prepare('SELECT id, name, phone, college FROM kreya_guests WHERE id = ?').bind(id).first();
    return g || null;
  } catch { return null; }
}
