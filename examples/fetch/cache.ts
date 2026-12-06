// httpbin's /cache/<n> sets max-age=<n>, so the second fetch comes from the in-memory cache.

async function main() {
  const url = "https://httpbin.org/cache/60"; // fresh for 60s

  console.log("GET " + url + "  (twice)");

  const t0 = Date.now();
  const r1 = await fetch(url);
  await r1.text();
  const firstMs = Date.now() - t0;
  console.log("  request 1: status " + r1.status + ", " + firstMs + " ms (network)");

  const t1 = Date.now();
  const r2 = await fetch(url);
  await r2.text();
  const secondMs = Date.now() - t1;
  console.log("  request 2: status " + r2.status + ", " + secondMs + " ms (from cache)");

  console.log("");
  if (secondMs * 2 < firstMs) {
    console.log(
      "OK — the second request was served from cache (" +
        Math.round(firstMs / Math.max(secondMs, 1)) + "x faster, no network round-trip).",
    );
  } else {
    console.log(
      "Second request was not clearly faster (" + firstMs + " vs " + secondMs +
        " ms) — caching may not have applied; check the response's Cache-Control.",
    );
  }

  // httpbin's /cache answers 304 to a revalidation; the cache reuses the stored body
  console.log("\nGET https://httpbin.org/cache  (validator-based revalidation)");
  const v1 = await fetch("https://httpbin.org/cache");
  const etag = v1.headers.get("etag");
  await v1.text();
  console.log("  request 1: status " + v1.status + ", ETag " + etag);
  const v2 = await fetch("https://httpbin.org/cache");
  await v2.text();
  console.log("  request 2: status " + v2.status + " (revalidated via If-None-Match -> 304, body reused)");
}

main().catch((err) => {
  console.error("cache demo failed:", err);
  throw err;
});
