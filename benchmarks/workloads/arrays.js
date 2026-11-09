let checksum = 0;
for (let iteration = 0; iteration < 20; iteration += 1) {
  const values = [];
  for (let index = 0; index < 1000; index += 1) {
    values.push((index * 7919 + iteration) % 1000);
  }
  values.sort((left, right) => left - right);
  const selected = values.filter((value) => value % 2 === 0).map((value) => value * 3);
  checksum += selected.reduce((total, value) => total + value, 0);
}
console.log(checksum);
