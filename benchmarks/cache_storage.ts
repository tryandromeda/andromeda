// CacheStorage and Cache put, match, and delete benchmark.
await caches.delete("hotpath-bench-cache");
const cache = await caches.open("hotpath-bench-cache");

for (let i = 0; i < 40; i++) {
  const url = `https://example.com/item/${i % 10}`;
  await cache.put(
    url,
    new Response(`cached payload ${i}`, {
      headers: { "Content-Type": "text/plain" },
    }),
  );
  const hit = await cache.match(url);
  if (!hit || (await hit.text()) !== `cached payload ${i}`) {
    throw new Error("cache mismatch");
  }
  await cache.delete(url);
}

await caches.delete("hotpath-bench-cache");
