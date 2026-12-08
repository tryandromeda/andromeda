import { dlopen, UnsafeCallback, UnsafePointerView } from "andromeda:ffi";
import type { PointerObject } from "andromeda:ffi";
import { env } from "andromeda:process";

function openLibC() {
  const override = env.get("LIBC_PATH");
  for (const path of override ? [override] : ["/usr/lib/libSystem.B.dylib", "libc.so.6", "libc.so", "ucrtbase.dll"]) {
    try {
      return dlopen(path, {
        qsort: { parameters: ["buffer", "usize", "usize", "pointer"], result: "void" },
      });
    } catch { /* Try the next system library. */ }
  }
  throw new Error("Could not load the C runtime. Set LIBC_PATH to its shared library.");
}

const library = openLibC();
const compare = new UnsafeCallback(
  { parameters: ["pointer", "pointer"], result: "i32" },
  (left, right) => {
    const a = new UnsafePointerView(left as PointerObject).getInt32();
    const b = new UnsafePointerView(right as PointerObject).getInt32();
    return a === b ? 0 : a < b ? -1 : 1;
  },
);
try {
  const numbers = new Int32Array([9, -4, 12, 0, 7, -4, 3]);
  library.symbols.qsort(numbers, BigInt(numbers.length), 4n, compare.pointer);
  console.log(JSON.stringify([...numbers]));
} finally {
  compare.close();
  library.close();
}
