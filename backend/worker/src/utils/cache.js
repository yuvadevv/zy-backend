/**
 * Safe short-TTL in-memory cache with in-flight request coalescing
 * and prefix-based invalidation. Falls back to fetcher() on any error.
 */
const store = new Map();
const inFlight = new Map();

export async function getOrSetCache(key, ttlMs, fetcher) {
  try {
    const now = Date.now();
    const entry = store.get(key);
    if (entry && entry.expiresAt > now) {
      return { value: entry.value, cacheStatus: 'HIT' };
    }

    if (inFlight.has(key)) {
      const value = await inFlight.get(key);
      return { value, cacheStatus: 'COALESCED' };
    }

    const promise = Promise.resolve()
      .then(() => fetcher())
      .then((value) => {
        // Only store if this fetch is still the current one: an invalidation during the fetch removes it from inFlight,
        // and its (older) result must not overwrite fresh data.
        if (value !== undefined && inFlight.get(key) === promise) {
          store.set(key, { value, expiresAt: Date.now() + ttlMs });
        }
        if (inFlight.get(key) === promise) inFlight.delete(key);
        return value;
      })
      .catch((err) => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
        // Database hiccup: keep serving the last good (even if expired) answer for up to 10 minutes instead of failing every user.
        if (entry && entry.value !== undefined && now - entry.expiresAt < 10 * 60 * 1000) {
          console.warn(`[cache] serving stale '${key}' after error:`, err?.message || err);
          return entry.value;
        }
        throw err;
      });

    inFlight.set(key, promise);
    const value = await promise;
    return { value, cacheStatus: 'MISS' };
  } catch (err) {
    // Graceful fallback if cache layer itself fails
    const value = await fetcher();
    return { value, cacheStatus: 'BYPASS' };
  }
}

export function invalidateCachePrefix(prefix) {
  for (const k of [...store.keys()]) {
    if (k.startsWith(prefix)) store.delete(k);
  }
  for (const k of [...inFlight.keys()]) {
    if (k.startsWith(prefix)) inFlight.delete(k);
  }
}

export function clearAllCache() {
  store.clear();
  inFlight.clear();
}

export async function cachedResponse(key, ttlMs, fetcher) {
  const { value } = await getOrSetCache(key, ttlMs, async () => {
    const res = await fetcher();
    const bodyText = await res.text();
    const headers = Object.fromEntries(res.headers.entries());
    return { status: res.status, headers, bodyText };
  });
  return new Response(value.bodyText, { status: value.status, headers: value.headers });
}
