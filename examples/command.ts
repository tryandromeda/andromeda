import { Command } from "andromeda:command";
import { env } from "andromeda:process";

const isWindows = env.get("OS") === "Windows_NT";
const shell = isWindows ? "cmd" : "sh";
const shellFlag = isWindows ? "/c" : "-c";

const echo = new Command(shell, {
  args: [shellFlag, "echo Hello from Command!"],
});
const syncOutput = echo.outputSync();
console.log("Sync output:", syncOutput.stdout.trim());
console.log("Exit code:", syncOutput.code);
console.log("Success:", syncOutput.success);
console.log("Signal:", syncOutput.signal);

const listCmd = new Command(shell, {
  args: [shellFlag, isWindows ? "dir ." : "ls ."],
});
const asyncOutput = await listCmd.output();
console.log("\nAsync directory listing (first 3 lines):");
console.log(asyncOutput.stdout.trim().split("\n").slice(0, 3).join("\n"));

const pwdCmd = new Command(shell, {
  args: [shellFlag, isWindows ? "cd" : "pwd"],
  cwd: isWindows ? "C:\\Windows" : "/tmp",
});
const pwdOutput = await pwdCmd.output();
console.log("Working directory:", pwdOutput.stdout.trim());

const envCmd = new Command(shell, {
  args: [shellFlag, isWindows ? "echo %MY_VAR%" : "echo $MY_VAR"],
  env: { MY_VAR: "custom_value_from_andromeda" },
});
const envOutput = await envCmd.output();
console.log("Custom env:", envOutput.stdout.trim());

const bad = new Command(shell, {
  args: [shellFlag, isWindows ? "dir nonexistent_path_12345" : "ls nonexistent_path_12345"],
});
const badOutput = await bad.output();
console.log("\nFailing command stderr:", badOutput.stderr.trim());
console.log("Failing command success:", badOutput.success);
console.log("Failing command code:", badOutput.code);

const childCmd = new Command(shell, {
  args: [shellFlag, "echo from child output"],
});
const child = childCmd.spawn();
console.log("\nSpawned process pid:", child.pid);
const childOutput = await child.output();
console.log("Child output:", childOutput.stdout.trim());
console.log("Child stderr:", childOutput.stderr.trim());

const quiet = new Command(shell, {
  args: [shellFlag, "echo you wont see this"],
  stdout: "null",
});
const quietOutput = await quiet.output();
console.log(
  "Null stdout (should be empty):",
  JSON.stringify(quietOutput.stdout),
);
