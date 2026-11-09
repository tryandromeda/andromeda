let checksum = 0;
for (let iteration = 0; iteration < 1000; iteration += 1) {
  const record = { id: iteration, name: `record-${iteration}`, active: true };
  record.score = iteration * 3;
  const copy = { ...record, active: false };
  checksum += copy.score + Object.keys(copy).length;
}
console.log(checksum);
