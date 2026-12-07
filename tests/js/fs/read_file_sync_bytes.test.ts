// Sync, since throws before the first await aren't reported.

import { readFileSync } from "andromeda:fs";

const result = readFileSync("tests/js/fs/read_file_sync_bytes.test.ts");

if (!(result instanceof Uint8Array)) {
  throw new Error("readFileSync must return Uint8Array");
}

console.log("read_file_sync_bytes.test: all checks passed");
