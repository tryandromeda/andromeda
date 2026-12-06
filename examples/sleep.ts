import { sleep } from "andromeda:time";

[1, 2, 3, 4].forEach(async (i) => {
  await sleep(i * 1000);
  console.log(`${i}s`);
});
