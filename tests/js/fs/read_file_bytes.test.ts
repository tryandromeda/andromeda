// Binary file reads should return a Uint8Array, not a hex string.

const ops: any = (globalThis as any).__andromeda__;
const path = "examples/list-app/public/style.css";

const asyncRaw = await ops.fs_op("readFile", path);
if (!(asyncRaw instanceof Uint8Array)) {
  throw new Error("fs_op readFile must resolve with Uint8Array");
}

const syncRaw = ops.fs_op_sync("readFile", path);
if (!(syncRaw instanceof Uint8Array)) {
  throw new Error("fs_op_sync readFile must return Uint8Array");
}

const publicBytes = await Andromeda.readFile(path);
if (
  publicBytes.length !== asyncRaw.length ||
  publicBytes.length !== syncRaw.length
) {
  throw new Error("native and public file-read lengths differ");
}

for (const i of [0, 1, 4095, 4096, publicBytes.length - 1]) {
  if (publicBytes[i] !== asyncRaw[i] || publicBytes[i] !== syncRaw[i]) {
    throw new Error(`file-read byte ${i} mismatch`);
  }
}

console.log("read_file_bytes.test: all checks passed");
