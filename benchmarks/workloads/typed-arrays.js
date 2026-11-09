const values = new Uint32Array(4096);
let checksum = 0;
for (let iteration = 0; iteration < 20; iteration += 1) {
  for (let index = 0; index < values.length; index += 1) {
    values[index] = index * 31 + iteration;
  }
  const copy = values.slice(1024, 3072);
  for (let index = 0; index < copy.length; index += 1) {
    checksum = (checksum + copy[index]) | 0;
  }
}
console.log(checksum);
