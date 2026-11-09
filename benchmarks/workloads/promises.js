async function run() {
  let checksum = 0;
  for (let iteration = 0; iteration < 200; iteration += 1) {
    const values = await Promise.all([
      Promise.resolve(iteration),
      Promise.resolve(iteration + 1).then((value) => value * 2),
      Promise.resolve(iteration + 2),
    ]);
    checksum += values[0] + values[1] + values[2];
  }
  console.log(checksum);
}
run().catch((error) => {
  console.log(`Failed: ${error.message}`);
});
