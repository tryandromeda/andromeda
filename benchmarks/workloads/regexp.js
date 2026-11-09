let checksum = 0;
const pattern = /([a-z]+)-(\d+)/g;
for (let iteration = 0; iteration < 1000; iteration += 1) {
  const text = `record-${iteration} item-${iteration + 1} entry-${iteration + 2}`;
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    checksum += match[1].length + Number(match[2]);
  }
}
console.log(checksum);
