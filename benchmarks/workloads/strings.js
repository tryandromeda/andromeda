let checksum = 0;
for (let iteration = 0; iteration < 1000; iteration += 1) {
  const text = `andromeda,node,javascript,runtime,benchmark,${iteration}`;
  const words = text.toUpperCase().split(",");
  const result = words.join("|").replace(/RUNTIME/g, "ENGINE");
  checksum += result.length + result.indexOf("JAVASCRIPT");
}
console.log(checksum);
