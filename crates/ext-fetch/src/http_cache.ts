// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// In-memory HTTP cache for fetch, keyed by method + URL (+ Vary values), with
// Cache-Control/Expires/Age freshness and 304 revalidation. GET only, no heuristic freshness.

interface CachedResponse {
  status: number;
  statusText: string;
  headersList: [string, string][];
  body: Uint8Array | null;
}

interface CacheEntry {
  response: CachedResponse;
  // Request header values for the names in the response's Vary (empty without Vary)
  vary: [string, string][];
  // Absolute ms timestamp the response was stored / last validated
  storedAt: number;
  // Freshness inputs, parsed at store time
  maxAge: number | null; // seconds, from Cache-Control: max-age
  expires: number | null; // absolute ms, from Expires
  date: number | null; // absolute ms, from response Date header
  age: number | null; // seconds, from Age header at store time
  noCache: boolean; // Cache-Control: no-cache (store but always revalidate)
  mustRevalidate: boolean;
  etag: string | null;
  lastModified: string | null;
}

// baseKey ("GET https://host/path") -> variants, one per Vary tuple
const httpCacheStore: Map<string, CacheEntry[]> = new Map();

function headerValue(
  headersList: [string, string][],
  name: string,
): string | null {
  const lower = name.toLowerCase();
  for (const [n, v] of headersList) {
    if (n.toLowerCase() === lower) return v;
  }
  return null;
}

// Parse the Cache-Control header(s) into directives
function parseCacheControl(headersList: [string, string][]): {
  noStore: boolean;
  noCache: boolean;
  maxAge: number | null;
  mustRevalidate: boolean;
} {
  let combined = "";
  for (const [n, v] of headersList) {
    if (n.toLowerCase() === "cache-control") {
      combined += (combined ? "," : "") + v;
    }
  }
  const directives = combined
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  let maxAge: number | null = null;
  for (const d of directives) {
    if (d.startsWith("max-age=")) {
      const n = parseInt(d.slice("max-age=".length), 10);
      if (Number.isFinite(n) && n >= 0) maxAge = n;
    }
  }
  return {
    noStore: directives.includes("no-store"),
    noCache: directives.includes("no-cache"),
    maxAge,
    mustRevalidate: directives.includes("must-revalidate"),
  };
}

function normalizeUrl(url: string): string {
  // Drop the fragment, it's never sent and must not split keys
  const hash = url.indexOf("#");
  return hash >= 0 ? url.slice(0, hash) : url;
}

function cacheKey(request: any): string {
  const method = (request.method || "GET").toUpperCase();
  const url = request.currentURL?.href ||
    (request.currentURL ? String(request.currentURL) : request.url);
  return method + " " + normalizeUrl(url);
}

// Header names from the response's Vary. null for `Vary: *` (uncacheable), [] without Vary.
function varyNames(headersList: [string, string][]): string[] | null {
  const vary = headerValue(headersList, "vary");
  if (vary === null) return [];
  const names = vary.split(",").map((s) => s.trim().toLowerCase()).filter((s) =>
    s.length > 0
  );
  if (names.includes("*")) return null;
  return names;
}

function requestHeadersList(request: any): [string, string][] {
  if (Array.isArray(request.headersList)) return request.headersList;
  return [];
}

// Whether this request/response pair may be stored.
function isCacheable(request: any, response: any): boolean {
  const method = (request.method || "GET").toUpperCase();
  if (method !== "GET") return false;
  const cacheableStatus = new Set([200, 203, 300, 301, 308, 410]);
  if (!cacheableStatus.has(response.status)) return false;
  const headersList: [string, string][] = response.headersList || [];
  const cc = parseCacheControl(headersList);
  if (cc.noStore) return false;
  if (varyNames(headersList) === null) return false; // Vary: *
  // Only cache when there's something to judge freshness or revalidate with
  const hasFreshness = cc.maxAge !== null ||
    headerValue(headersList, "expires") !== null || cc.noCache;
  const hasValidator = headerValue(headersList, "etag") !== null ||
    headerValue(headersList, "last-modified") !== null;
  return hasFreshness || hasValidator;
}

function httpDateToMs(value: string | null): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// Store (or refresh) a cacheable response for the request.
function cacheStore(request: any, response: any): void {
  if (!isCacheable(request, response)) return;
  const headersList: [string, string][] = (response.headersList || []).map((
    p: [string, string],
  ) => [p[0], p[1]] as [string, string]);
  const cc = parseCacheControl(headersList);
  const names = varyNames(headersList);
  if (names === null) return;
  const reqHeaders = requestHeadersList(request);
  const vary: [string, string][] = names.map((
    n,
  ) => [n, headerValue(reqHeaders, n) || ""] as [string, string]);

  const ageHeader = headerValue(headersList, "age");
  const ageVal = ageHeader !== null ? parseInt(ageHeader, 10) : null;

  const entry: CacheEntry = {
    response: {
      status: response.status,
      statusText: response.statusText,
      headersList,
      body: response.body instanceof Uint8Array
        ? new Uint8Array(response.body)
        : null,
    },
    vary,
    storedAt: Date.now(),
    maxAge: cc.maxAge,
    expires: httpDateToMs(headerValue(headersList, "expires")),
    date: httpDateToMs(headerValue(headersList, "date")),
    age: ageVal !== null && Number.isFinite(ageVal) ? ageVal : null,
    noCache: cc.noCache,
    mustRevalidate: cc.mustRevalidate,
    etag: headerValue(headersList, "etag"),
    lastModified: headerValue(headersList, "last-modified"),
  };

  const key = cacheKey(request);
  const variants = httpCacheStore.get(key) || [];
  // Replace a variant with the same Vary tuple, else append
  const idx = variants.findIndex((e) => varyMatches(e, reqHeaders));
  if (idx >= 0) variants[idx] = entry;
  else variants.push(entry);
  httpCacheStore.set(key, variants);
}

function varyMatches(entry: CacheEntry, reqHeaders: [string, string][]): boolean {
  for (const [name, storedValue] of entry.vary) {
    if ((headerValue(reqHeaders, name) || "") !== storedValue) return false;
  }
  return true;
}

// Look up a stored variant matching the request, or null.
function cacheGet(request: any): CacheEntry | null {
  const variants = httpCacheStore.get(cacheKey(request));
  if (!variants || variants.length === 0) return null;
  const reqHeaders = requestHeadersList(request);
  for (const e of variants) {
    if (varyMatches(e, reqHeaders)) return e;
  }
  return null;
}

// Current age of a stored entry, in seconds.
function entryAgeSeconds(entry: CacheEntry, now: number): number {
  const residingSeconds = Math.max(0, (now - entry.storedAt) / 1000);
  const initialAge = entry.age !== null ? entry.age : 0;
  return initialAge + residingSeconds;
}

// Whether a stored entry is still fresh (usable without revalidation).
function isFresh(entry: CacheEntry, now: number): boolean {
  if (entry.noCache) return false; // must always revalidate
  const age = entryAgeSeconds(entry, now);
  if (entry.maxAge !== null) return age < entry.maxAge;
  if (entry.expires !== null) {
    // Freshness lifetime = Expires - Date (or storedAt without a Date header)
    const baseline = entry.date !== null ? entry.date : entry.storedAt;
    const lifetimeSeconds = (entry.expires - baseline) / 1000;
    return age < lifetimeSeconds;
  }
  return false;
}

// Whether a stale entry can be revalidated conditionally.
function isRevalidatable(entry: CacheEntry): boolean {
  return entry.etag !== null || entry.lastModified !== null;
}

// Conditional request headers to revalidate a stale entry, or null.
function buildConditionalHeaders(entry: CacheEntry): [string, string][] | null {
  const headers: [string, string][] = [];
  if (entry.etag !== null) headers.push(["If-None-Match", entry.etag]);
  if (entry.lastModified !== null) {
    headers.push(["If-Modified-Since", entry.lastModified]);
  }
  return headers.length > 0 ? headers : null;
}

// On a 304, merge headers into the stored entry, reset its freshness and return it with the original body
function updateOnNotModified(
  entry: CacheEntry,
  response304: any,
): CachedResponse {
  const incoming: [string, string][] = response304.headersList || [];
  // Take the 304's headers (Date, Cache-Control, ETag...), except hop-by-hop/framing ones
  const skip = new Set(["content-length", "transfer-encoding", "connection"]);
  for (const [n, v] of incoming) {
    const lower = n.toLowerCase();
    if (skip.has(lower)) continue;
    const i = entry.response.headersList.findIndex(([hn]) =>
      hn.toLowerCase() === lower
    );
    if (i >= 0) entry.response.headersList[i] = [n, v];
    else entry.response.headersList.push([n, v]);
  }
  // Recompute freshness from the merged headers
  const cc = parseCacheControl(entry.response.headersList);
  entry.maxAge = cc.maxAge;
  entry.noCache = cc.noCache;
  entry.mustRevalidate = cc.mustRevalidate;
  entry.expires = httpDateToMs(headerValue(entry.response.headersList, "expires"));
  entry.date = httpDateToMs(headerValue(entry.response.headersList, "date"));
  entry.age = null;
  entry.etag = headerValue(entry.response.headersList, "etag");
  entry.lastModified = headerValue(entry.response.headersList, "last-modified");
  entry.storedAt = Date.now();
  return entry.response;
}

function invalidateCache(url: string): void {
  httpCacheStore.delete("GET " + normalizeUrl(url));
}

function clearCache(): void {
  httpCacheStore.clear();
}

// Exports for fetch.ts
(globalThis as any).__cacheKey = cacheKey;
(globalThis as any).__cacheGet = cacheGet;
(globalThis as any).__cacheStore = cacheStore;
// Whether a response would be stored. Cached bodies must be buffered, so they can't stream.
(globalThis as any).__cacheIsCacheable = isCacheable;
(globalThis as any).__cacheIsFresh = isFresh;
(globalThis as any).__cacheIsRevalidatable = isRevalidatable;
(globalThis as any).__cacheBuildConditionalHeaders = buildConditionalHeaders;
(globalThis as any).__cacheUpdateOnNotModified = updateOnNotModified;
(globalThis as any).__cacheInvalidate = invalidateCache;
(globalThis as any).__cacheClear = clearCache;
