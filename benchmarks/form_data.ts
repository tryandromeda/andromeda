// FormData append, set, getAll, delete, and iteration benchmark.
for (let i = 0; i < 400; i++) {
  const fd = new FormData();
  fd.append("a", "1");
  fd.append("b", "2");
  fd.append("a", "3");
  fd.set("b", "20");
  const all = fd.getAll("a");
  if (all.length !== 2) throw new Error("getAll mismatch");
  let count = 0;
  for (const _entry of fd.entries()) count++;
  if (count !== 3) throw new Error("entry count mismatch");
  fd.delete("a");
}
