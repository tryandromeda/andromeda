import { readFile, remove, writeFile } from "andromeda:fs";

const ops: any = (globalThis as any).__andromeda__;
const path = `andromeda-file-read-${Date.now()}-${Math.random()}.bin`;
const expected = Uint8Array.from({ length: 8193 }, (_, index) => index % 256);

await writeFile(path, expected);
try {
  const asyncRaw = await ops.fs_op("readFile", path);
  const syncRaw = ops.fs_op_sync("readFile", path);
  const publicBytes = await readFile(path);

  for (const result of [asyncRaw, syncRaw, publicBytes]) {
    if (!(result instanceof Uint8Array) || result.length !== expected.length) {
      throw new Error("file reads must return the complete Uint8Array");
    }
    for (const index of [0, 1, 4095, 4096, expected.length - 1]) {
      if (result[index] !== expected[index]) {
        throw new Error(`file-read byte ${index} mismatch`);
      }
    }
  }
} finally {
  await remove(path);
}

console.log("read_file_bytes.test: all checks passed");
