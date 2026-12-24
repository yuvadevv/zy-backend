// Counter opening-hours helpers. Hours are stored as free text like "8:00 AM - 10:00 PM" (campus time, IST).
// If the text cannot be understood we never block orders (fail-open) so a typo cannot shut a counter.

function toMinutes(h, m, ap) {
  let hour = parseInt(h, 10) % 12;
  if (/p/i.test(ap)) hour += 12;
  return hour * 60 + parseInt(m || '0', 10);
}

export function parseOpeningHours(text) {
  if (!text || typeof text !== 'string') return null;
  const m = text.match(/(\d{1,2})(?::(\d{2}))?\s*([ap]m)\s*[-–—to]+\s*(\d{1,2})(?::(\d{2}))?\s*([ap]m)/i);
  if (!m) return null;
  const open = toMinutes(m[1], m[2], m[3]);
  const close = toMinutes(m[4], m[5], m[6]);
  if (open === close) return null; // treat as 24h / unknown
  return { open, close };
}

export function istMinutesOfDay(nowMs = Date.now()) {
  const ist = new Date(nowMs + 5.5 * 60 * 60 * 1000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/** true = open (or unknown hours), false = closed right now */
export function isOpenNow(openingHoursText, nowMs = Date.now()) {
  const h = parseOpeningHours(openingHoursText);
  if (!h) return true;
  const t = istMinutesOfDay(nowMs);
  return h.open < h.close ? (t >= h.open && t < h.close) : (t >= h.open || t < h.close); // overnight support
}
