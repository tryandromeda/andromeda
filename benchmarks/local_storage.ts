// SQLite-backed localStorage CRUD and read cache benchmark.
localStorage.clear();
for (let i = 0; i < 60; i++) {
  const k = `ls_bench_${i % 16}`;
  localStorage.setItem(k, `value_${i}`);
  for (let r = 0; r < 5; r++) {
    const v = localStorage.getItem(k);
    if (v !== `value_${i}`) throw new Error("localStorage mismatch");
  }
}
localStorage.clear();
