let checksum = 0;
for (let index = 0; index < 100000; index += 1) {
  checksum = (checksum + Math.imul(index, index + 1)) | 0;
}
console.log(checksum);
