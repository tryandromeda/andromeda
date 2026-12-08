const worker = new Worker(new URL("./cache_server.worker.ts", import.meta.url), { type: "module" });
const port = await new Promise<number>((resolve, reject) => { worker.onmessage = event => resolve(event.data.port); worker.onerror = reject; });
const name = `cache-getter-${crypto.randomUUID()}`;
const cache = await caches.open(name);
const descriptor = Object.getOwnPropertyDescriptor(Request.prototype, "url")!;
try {
  Object.defineProperty(Request.prototype, "url", { get() { throw new Error("Public Request.url was invoked"); }, configurable: true });
  await cache.add(`http://127.0.0.1:${port}/url`);
} finally { Object.defineProperty(Request.prototype, "url", descriptor); worker.terminate(); await caches.delete(name); }
console.log("Cache fetch ignores public Request getters");
