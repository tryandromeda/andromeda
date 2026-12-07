// Console formatting, counters, and timers benchmark.
const sample = { ok: true, count: 42, tags: ["alpha", "beta"] };
for (let i = 0; i < 200; i++) {
  console.log("item %s #%d score=%f", "alpha", i, 98.5, sample);
}
console.time("bench-timer");
console.timeEnd("bench-timer");
console.count("bench-counter");
console.countReset("bench-counter");
