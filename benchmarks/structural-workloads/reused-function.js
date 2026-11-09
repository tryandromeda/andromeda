function transform(value, offset) {
  const doubled = value * 2;
  const shifted = doubled + offset;
  return (shifted ^ 12345) & 65535;
}
let checksum = 0;
for (let iteration = 0; iteration < 100000; iteration += 1) {
  checksum += transform(iteration, iteration);
}
console.log(checksum);
