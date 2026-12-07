// Synchronous filesystem write, read, stat, and remove benchmark.
import {
  readTextFileSync,
  removeSync,
  statSync,
  writeTextFileSync,
} from "andromeda:fs";
import { env } from "andromeda:process";

const tmpDir = env.get("TMPDIR") || env.get("TEMP") || "/tmp";
const path = `${tmpDir}/andromeda_hotpath_fs_bench.txt`;
const payload = "andromeda hotpath fs benchmark payload 0123456789\n".repeat(16);

try {
  for (let i = 0; i < 150; i++) {
    writeTextFileSync(path, payload);
    const content = readTextFileSync(path);
    if (content.length !== payload.length) throw new Error("fs length mismatch");
    const info = statSync(path);
    if (!info.isFile) throw new Error("expected file");
  }
} finally {
  try {
    removeSync(path);
  } catch {}
}
