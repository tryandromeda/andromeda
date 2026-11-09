let checksum = 0;
let state = 17;
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = [];
  for (let index = 0; index < 1000; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    values.push(state);
  }
  values.sort((left, right) => left - right);
  for (let index = 1; index < values.length; index += 1) {
    if (values[index - 1] > values[index]) throw new Error("Unsorted result");
  }
  checksum += values[0] + values[999];
}
console.log(checksum);
