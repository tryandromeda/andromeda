let checksum = 0;
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = new Set();
  for (let index = 0; index < 1000; index += 1) {
    values.add(index % 500);
  }
  for (let index = 0; index < 500; index += 1) {
    if (values.has(index)) checksum += index;
    if (index % 2 === 0) values.delete(index);
  }
  checksum += values.size;
}
console.log(checksum);
