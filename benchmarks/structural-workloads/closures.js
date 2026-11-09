let checksum = 0;
for (let iteration = 0; iteration < 100000; iteration += 1) {
  const offset = iteration;
  const transform = (value) => {
    const doubled = value * 2;
    const shifted = doubled + offset;
    return (shifted ^ 12345) & 65535;
  };
  checksum += transform(iteration);
}
console.log(checksum);
