import { sleep } from "andromeda:time";

const name = prompt("what is your name?");
sleep(1000)
  .then(() => {
    console.log(`Hello, ${name}`);
  });
