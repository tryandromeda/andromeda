// http_cache.ts helpers (no network): keying, Vary, freshness, cacheability,
// conditional headers.

const G = globalThis as any;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`http_cache.test: ${msg}`);
}

// Build a minimal request/response shaped like the internal fetch objects.
function req(url: string, headers: [string, string][] = [], method = "GET") {
  return { method, currentURL: new URL(url), url, headersList: headers };
}
function res(
  status: number,
  headers: [string, string][],
  body = "x",
) {
  return {
    status,
    statusText: "OK",
    headersList: headers,
    body: new TextEncoder().encode(body),
  };
}

G.__cacheClear();

// 1. Store + fresh hit under max-age.
{
  const r = req("http://h.test/a");
  G.__cacheStore(r, res(200, [["Cache-Control", "max-age=60"]], "hello"));
  const e = G.__cacheGet(r);
  assert(e !== null, "entry stored under max-age");
  assert(G.__cacheIsFresh(e, Date.now()), "fresh at now");
  assert(G.__cacheIsFresh(e, Date.now() + 30_000), "fresh at +30s");
  assert(!G.__cacheIsFresh(e, Date.now() + 120_000), "stale at +120s");
  assert(
    new TextDecoder().decode(e.response.body) === "hello",
    "body preserved",
  );
}

// 2. Key differs by method and URL.
{
  G.__cacheClear();
  const get = req("http://h.test/a");
  G.__cacheStore(get, res(200, [["Cache-Control", "max-age=60"]]));
  assert(G.__cacheGet(req("http://h.test/a")) !== null, "same key hits");
  assert(G.__cacheGet(req("http://h.test/b")) === null, "different URL misses");
  assert(
    G.__cacheGet(req("http://h.test/a", [], "POST")) === null,
    "different method misses",
  );
}

// 3. no-store is never stored; Expires in the past is immediately stale.
{
  G.__cacheClear();
  const r = req("http://h.test/ns");
  G.__cacheStore(r, res(200, [["Cache-Control", "no-store"]]));
  assert(G.__cacheGet(r) === null, "no-store not stored");

  const past = new Date(Date.now() - 60_000).toUTCString();
  const r2 = req("http://h.test/exp");
  G.__cacheStore(r2, res(200, [["Expires", past], ["Date", new Date().toUTCString()]]));
  const e2 = G.__cacheGet(r2);
  assert(e2 !== null, "Expires response stored");
  assert(!G.__cacheIsFresh(e2, Date.now()), "past Expires -> stale");
}

// 4. Age offsets freshness.
{
  G.__cacheClear();
  const r = req("http://h.test/age");
  // max-age=100 but Age=90 -> only ~10s of freshness left.
  G.__cacheStore(r, res(200, [["Cache-Control", "max-age=100"], ["Age", "90"]]));
  const e = G.__cacheGet(r);
  assert(G.__cacheIsFresh(e, Date.now()), "fresh just after store (age 90<100)");
  assert(
    !G.__cacheIsFresh(e, Date.now() + 20_000),
    "stale at +20s (age 110>100)",
  );
}

// 5. Vary: store under a request header value; different value misses.
{
  G.__cacheClear();
  const rGzip = req("http://h.test/v", [["Accept-Encoding", "gzip"]]);
  G.__cacheStore(
    rGzip,
    res(200, [["Cache-Control", "max-age=60"], ["Vary", "Accept-Encoding"]]),
  );
  assert(G.__cacheGet(rGzip) !== null, "matching Vary value hits");
  const rBr = req("http://h.test/v", [["Accept-Encoding", "br"]]);
  assert(G.__cacheGet(rBr) === null, "different Vary value misses");

  // Vary: * is uncacheable.
  const rStar = req("http://h.test/star");
  G.__cacheStore(rStar, res(200, [["Cache-Control", "max-age=60"], ["Vary", "*"]]));
  assert(G.__cacheGet(rStar) === null, "Vary: * not stored");
}

// 6. Conditional headers from ETag / Last-Modified; revalidatable flag.
{
  G.__cacheClear();
  const r = req("http://h.test/val");
  G.__cacheStore(
    r,
    res(200, [["ETag", '"v1"'], ["Last-Modified", "Wed, 21 Oct 2015 07:28:00 GMT"]]),
  );
  const e = G.__cacheGet(r);
  assert(e !== null, "validator-only response stored");
  assert(G.__cacheIsRevalidatable(e), "has validators");
  const cond = G.__cacheBuildConditionalHeaders(e);
  const names = cond.map(([n]: [string, string]) => n.toLowerCase());
  assert(names.includes("if-none-match"), "If-None-Match from ETag");
  assert(names.includes("if-modified-since"), "If-Modified-Since from Last-Modified");

  // An entry with neither is not revalidatable.
  G.__cacheClear();
  const r2 = req("http://h.test/noval");
  G.__cacheStore(r2, res(200, [["Cache-Control", "max-age=1"]]));
  const e2 = G.__cacheGet(r2);
  assert(!G.__cacheIsRevalidatable(e2), "no validators -> not revalidatable");
  assert(G.__cacheBuildConditionalHeaders(e2) === null, "no conditional headers");
}

// 7. updateOnNotModified merges headers and refreshes freshness.
{
  G.__cacheClear();
  const r = req("http://h.test/304");
  G.__cacheStore(r, res(200, [["ETag", '"v1"'], ["Cache-Control", "max-age=0"]], "body-v1"));
  const e = G.__cacheGet(r);
  const served = G.__cacheUpdateOnNotModified(e, {
    status: 304,
    headersList: [["Cache-Control", "max-age=300"], ["Date", new Date().toUTCString()]],
  });
  assert(
    new TextDecoder().decode(served.body) === "body-v1",
    "304 reuses stored body",
  );
  assert(G.__cacheIsFresh(G.__cacheGet(r), Date.now()), "refreshed to fresh after 304");
}

G.__cacheClear();
console.log("http_cache.test: all checks passed");
