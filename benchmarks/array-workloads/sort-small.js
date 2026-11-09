let checksum = 0;
for (let iteration = 0; iteration < 1000; iteration += 1) {
  const values = [];
  for (let index = 0; index < 16; index += 1) {
    values.push((index * 13 + iteration) % 16);
  }
  values.sort((left, right) => left - right);
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] !== index) throw new Error("Unsorted result");
  }
  checksum += values[0] + values[15];
}
console.log(checksum);
