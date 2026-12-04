export const DEFAULT_CACHE_TTL_MS = 60_000;
export const DEFAULT_MAX_STALE_MS = 30 * 60_000;
const MAX_CACHE_ENTRIES = 100;

const cacheStore = new Map();
const inFlightGets = new Map();

export function buildAuthScope({ serverUrl, apiKey } = {}) {
  return `${String(serverUrl || "").trim()}|${String(apiKey || "").trim()}`;
}

export function buildCacheKey(endpoint, params = {}) {
  const cleanEndpoint = String(endpoint || "").trim();
  const entries = Object.entries(params || {})
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .sort(([a], [b]) => a.localeCompare(b));

  if (entries.length === 0) {
    return cleanEndpoint;
  }

  const searchParams = new URLSearchParams();
  for (const [key, value] of entries) {
    searchParams.set(key, String(value));
  }
  return `${cleanEndpoint}?${searchParams.toString()}`;
}

function safeSerialize(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

export function getCachedData(
  key,
  { ttlMs = DEFAULT_CACHE_TTL_MS, maxStaleMs = DEFAULT_MAX_STALE_MS, scope = "" } = {}
) {
  if (!key) return null;
  const entry = cacheStore.get(key);
  if (!entry) return null;

  const ageMs = Date.now() - entry.updatedAt;
  if (entry.scope !== scope || (maxStaleMs != null && ageMs > maxStaleMs)) {
    cacheStore.delete(key);
    return null;
  }

  // Touch key for LRU eviction order while keeping stale rows renderable for background SWR.
  cacheStore.delete(key);
  cacheStore.set(key, entry);

  return {
    data: entry.data,
    updatedAt: entry.updatedAt,
    serialized: entry.serialized,
    isStale: ageMs > ttlMs,
  };
}

export function setCachedData(key, data, { scope = "" } = {}) {
  if (!key) return;
  if (cacheStore.has(key)) {
    cacheStore.delete(key);
  }
  cacheStore.set(key, {
    data,
    updatedAt: Date.now(),
    serialized: safeSerialize(data),
    scope,
  });

  while (cacheStore.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey === undefined) break;
    cacheStore.delete(oldestKey);
  }
}

export function hasPayloadChanged(prevData, nextData) {
  return safeSerialize(prevData) !== safeSerialize(nextData);
}

export function dedupeInFlightGet(requestKey, fetcher) {
  if (!requestKey || typeof fetcher !== "function") {
    return fetcher();
  }
  const existing = inFlightGets.get(requestKey);
  if (existing) {
    return existing;
  }

  const pending = Promise.resolve()
    .then(() => fetcher())
    .finally(() => {
      if (inFlightGets.get(requestKey) === pending) {
        inFlightGets.delete(requestKey);
      }
    });

  inFlightGets.set(requestKey, pending);
  return pending;
}

export function invalidateCache(prefix = "") {
  const target = String(prefix || "").trim();
  if (!target) {
    cacheStore.clear();
    inFlightGets.clear();
    return;
  }

  for (const key of cacheStore.keys()) {
    if (key === target || key.startsWith(`${target}?`) || key.startsWith(`${target}/`)) {
      cacheStore.delete(key);
    }
  }
  for (const key of inFlightGets.keys()) {
    const pathPart = key.split("::")[0];
    if (
      pathPart === target ||
      pathPart.startsWith(`${target}?`) ||
      pathPart.startsWith(`${target}/`)
    ) {
      inFlightGets.delete(key);
    }
  }
}
