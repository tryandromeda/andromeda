const prefix = `concurrent-${crypto.randomUUID()}`;
const workers = Array.from({ length: 4 }, () => new Worker(new URL("./cache_concurrent.worker.ts", import.meta.url), { type: "module" }));
try {
  await Promise.all(workers.map(worker => new Promise<void>((resolve, reject) => {
    worker.onmessage = event => event.data.error ? reject(new Error(event.data.error)) : resolve();
    worker.onerror = reject;
    worker.postMessage(prefix);
  })));
  for (let i = 0; i < 40; i++) if (!(await caches.has(`${prefix}-${i}`))) throw new Error("Shared cache is missing");
  console.log("Concurrent cache workers passed");
} finally { for (const worker of workers) worker.terminate(); for (let i = 0; i < 40; i++) await caches.delete(`${prefix}-${i}`); }
