const worker = new Worker(new URL("./cache_server.worker.ts", import.meta.url), { type: "module" });
const port = await new Promise<number>((resolve, reject) => { worker.onmessage = event => resolve(event.data.port); worker.onerror = reject; });
const name = `cache-abort-${crypto.randomUUID()}`;
const cache = await caches.open(name);
let stopped = false;
worker.onmessage = event => { if (event.data.canceled) stopped = true; };
try {
  try { await cache.addAll([`http://127.0.0.1:${port}/hang`, `http://127.0.0.1:${port}/missing-after-hang`]); throw new Error("Expected rejection"); }
  catch (error) { if (!(error instanceof TypeError)) throw error; }
  for (let i = 0; !stopped && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  if (!stopped) throw new Error("Cache.addAll failed to cancel the remaining response transport");
  console.log("Cache.addAll cancels remaining fetches");
} finally { worker.terminate(); await caches.delete(name); }
