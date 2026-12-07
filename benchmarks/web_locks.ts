// W3C Web Locks exclusive, shared, and query benchmark.
for (let i = 0; i < 300; i++) {
  const result = await navigator.locks.request("hotpath-bench-lock", () => i);
  if (result !== i) throw new Error("lock result mismatch");
}
for (let i = 0; i < 100; i++) {
  await Promise.all([
    navigator.locks.request("hotpath-shared", { mode: "shared" }, () => 1),
    navigator.locks.request("hotpath-shared", { mode: "shared" }, () => 2),
  ]);
  const snap = await navigator.locks.query();
  if (!Array.isArray(snap.held)) throw new Error("query mismatch");
}
