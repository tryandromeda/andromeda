(globalThis as any).onmessage = async (event: MessageEvent) => {
  try {
    for (let i = 0; i < 40; i++) { const cache = await caches.open(`${event.data}-${i}`); await cache.put(`https://example.test/${i}`, new Response("body")); }
    (globalThis as any).postMessage({ done: true });
  } catch (error) { (globalThis as any).postMessage({ error: String(error) }); }
};
