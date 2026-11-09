let checksum = 0;
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = [];
  for (let index = 0; index < 1000; index += 1) values.push(index);
  values.sort((left, right) => left - right);
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] !== index) throw new Error("Unsorted result");
  }
  checksum += values[0] + values[999];
}
console.log(checksum);
