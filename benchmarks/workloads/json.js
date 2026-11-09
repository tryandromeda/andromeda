const records = [];
for (let index = 0; index < 100; index += 1) {
  records.push({ id: index, name: `record-${index}`, active: index % 2 === 0, values: [index, index + 1] });
}
let checksum = 0;
for (let iteration = 0; iteration < 100; iteration += 1) {
  const encoded = JSON.stringify(records);
  const decoded = JSON.parse(encoded);
  checksum += encoded.length + decoded[iteration].values[1];
}
console.log(checksum);
