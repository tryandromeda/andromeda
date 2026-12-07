// Process environment and cwd benchmark.
import { cwd, env } from "andromeda:process";

for (let i = 0; i < 500; i++) {
  env.set("ANDROMEDA_HOTPATH_BENCH", `val_${i}`);
  const v = env.get("ANDROMEDA_HOTPATH_BENCH");
  if (v !== `val_${i}`) throw new Error("env mismatch");
  env.remove("ANDROMEDA_HOTPATH_BENCH");
}
for (let i = 0; i < 100; i++) {
  if (!cwd()) throw new Error("empty cwd");
}
