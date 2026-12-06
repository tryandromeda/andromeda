// Sync, since throws before the first await aren't reported.

const ops: any = (globalThis as any).__andromeda__;
const result = ops.fs_op_sync("readFile", "tests/js/fs/read_file_sync_bytes.test.ts");

if (!(result instanceof Uint8Array)) {
  throw new Error("fs_op_sync readFile must return Uint8Array");
}

console.log("read_file_sync_bytes.test: all checks passed");
