let checksum = 0;
let comparisons = 0;
const milliseconds = { push: 0, sort: 0, filter: 0, map: 0, reduce: 0 };
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = [];
  let started = performance.now();
  for (let index = 0; index < 1000; index += 1) {
    values.push((index * 7919 + iteration) % 1000);
  }
  milliseconds.push += performance.now() - started;
  started = performance.now();
  values.sort((left, right) => left - right);
  milliseconds.sort += performance.now() - started;
  started = performance.now();
  const filtered = values.filter((value) => value % 2 === 0);
  milliseconds.filter += performance.now() - started;
  started = performance.now();
  const selected = filtered.map((value) => value * 3);
  milliseconds.map += performance.now() - started;
  started = performance.now();
  checksum += selected.reduce((total, value) => total + value, 0);
  milliseconds.reduce += performance.now() - started;
}
const counted = [];
for (let index = 0; index < 1000; index += 1) {
  counted.push((index * 7919) % 1000);
}
counted.sort((left, right) => {
  comparisons += 1;
  return left - right;
});
console.log(JSON.stringify({ checksum, milliseconds, comparisons }));
