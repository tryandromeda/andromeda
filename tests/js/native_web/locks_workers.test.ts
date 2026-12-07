const worker = new Worker(new URL("./locks.worker.ts", import.meta.url), { type: "module" });
function message(): Promise<any> {
  return new Promise((resolve, reject) => {
    worker.onmessage = event => resolve(event.data);
    worker.onerror = event => reject(new Error(event.message));
  });
}
const timeout = setTimeout(() => { throw new Error("Worker lock test timed out"); }, 10000);
try {
  const name = "native-cross-worker";
  let reply = message();
  worker.postMessage({ kind: "hold", name });
  if ((await reply).kind !== "held") throw new Error("Worker did not acquire its lock");
  await navigator.locks.request(name, { ifAvailable: true }, lock => {
    if (lock !== null) throw new Error("Exclusive worker lock must exclude the parent");
  });
  const query = await navigator.locks.query();
  if (!query.held?.some(lock => lock.name === name)) throw new Error("query must include worker-held locks");
  reply = message();
  worker.postMessage({ kind: "release" });
  if ((await reply).kind !== "released") throw new Error("Worker did not release its lock");
  await navigator.locks.request(name, lock => { if (!lock) throw new Error("Parent must acquire the released lock"); });
  reply = message();
  worker.postMessage({ kind: "hold", name });
  await reply;
  const pending = navigator.locks.request(name, () => "acquired");
  worker.terminate();
  if (await pending !== "acquired") throw new Error("Worker termination must release its locks");
  console.log("Native cross-worker Web Locks checks passed");
} finally {
  clearTimeout(timeout);
  worker.terminate();
}
