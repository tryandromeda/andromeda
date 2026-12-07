// In-memory sessionStorage CRUD benchmark.
sessionStorage.clear();
for (let i = 0; i < 500; i++) {
  const k = `k_${i % 32}`;
  sessionStorage.setItem(k, `value_${i}`);
  const v = sessionStorage.getItem(k);
  if (v !== `value_${i}`) throw new Error("sessionStorage mismatch");
  const _len = sessionStorage.length;
  const _first = sessionStorage.key(0);
}
sessionStorage.clear();
