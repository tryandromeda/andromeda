const encoder = new TextEncoder();
const decoder = new TextDecoder();
let checksum = 0;
for (let iteration = 0; iteration < 500; iteration += 1) {
  const text = `Andromeda café 日本語 🚀 ${iteration}`;
  const bytes = encoder.encode(text);
  const decoded = decoder.decode(bytes);
  if (decoded !== text) throw new Error("UTF-8 round trip failed");
  checksum += bytes.length + decoded.length;
}
console.log(checksum);
