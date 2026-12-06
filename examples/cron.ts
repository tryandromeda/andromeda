import { exit } from "andromeda:process";
import { cron } from "andromeda:cron";

let executionCount = 0;
const maxExecutions = 3;

cron("simple-test", "* * * * *", () => {
  executionCount++;
  console.log(
    `Cron job executed ${executionCount}/${maxExecutions} at:`,
    new Date().toISOString(),
  );

  if (executionCount >= maxExecutions) {
    console.log("Test completed - stopping runtime");
    exit(0);
  }
});

console.log("Cron job registered successfully!");
console.log("Waiting for cron executions (every minute)...");

console.log("Starting cron monitoring...");
