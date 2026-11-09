let checksum = 0;
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = [];
  for (let index = 0; index < 1000; index += 1) {
    values.push({ key: (index * 7919 + iteration) % 16, index });
  }
  values.sort((left, right) => left.key - right.key);
  for (let index = 1; index < values.length; index += 1) {
    const left = values[index - 1];
    const right = values[index];
    if (
      left.key > right.key ||
      (left.key === right.key && left.index > right.index)
    ) {
      throw new Error("Unstable result");
    }
  }
  checksum += values[0].index + values[999].index;
}
console.log(checksum);
