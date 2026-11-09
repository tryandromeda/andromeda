function fibonacci(value) {
  if (value < 2) return value;
  return fibonacci(value - 1) + fibonacci(value - 2);
}
let checksum = 0;
for (let iteration = 0; iteration < 10; iteration += 1) {
  checksum += fibonacci(16);
}
console.log(checksum);
