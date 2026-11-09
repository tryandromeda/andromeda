let checksum = 0;
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = new Map();
  for (let index = 0; index < 1000; index += 1) {
    values.set(`key-${index}`, index + iteration);
  }
  for (let index = 0; index < 1000; index += 1) {
    const key = `key-${index}`;
    checksum += values.get(key);
    if (index % 2 === 0) values.delete(key);
  }
  checksum += values.size;
}
console.log(checksum);
