import {
  dlopen,
  DynamicLibrary,
  UnsafeCallback,
  UnsafeFnPointer,
  UnsafePointer,
  UnsafePointerView,
} from "andromeda:ffi";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

// 1. UnsafePointer basics
assert(UnsafePointer.create(0n) === null, "create(0n) should return null");
const p1 = UnsafePointer.create(0x1234n);
assert(p1 !== null && typeof p1 === "object", "create(0x1234n) should return PointerObject");
assert(UnsafePointer.value(p1) === 0x1234n, "value(p1) should equal 0x1234n");
assert(UnsafePointer.value(null) === 0n, "value(null) should equal 0n");

const p2 = UnsafePointer.offset(p1, 16);
assert(UnsafePointer.value(p2) === 0x1244n, "offset(p1, 16) should equal 0x1244n");
assert(UnsafePointer.equals(p1, UnsafePointer.create(0x1234n)), "equals should be true");
assert(!UnsafePointer.equals(p1, p2), "equals should be false for different addresses");

// 2. UnsafePointer.of + UnsafePointerView
const textBytes = new TextEncoder().encode("Hello Andromeda FFI!\0");
const bufPtr = UnsafePointer.of(textBytes);
assert(bufPtr !== null, "UnsafePointer.of(Uint8Array) should return non-null pointer");

const view = new UnsafePointerView(bufPtr);
assert(UnsafePointer.equals(view.pointer, bufPtr), "view.pointer should match bufPtr");
assert(view.getUint8(0) === 72, "first byte should be 'H' (72)");
assert(view.getCString() === "Hello Andromeda FFI!", "getCString should decode C string");
assert(
  UnsafePointerView.getCString(bufPtr) === "Hello Andromeda FFI!",
  "static UnsafePointerView.getCString should decode C string",
);

const copyBuf = new Uint8Array(5);
view.copyInto(copyBuf);
assert(new TextDecoder().decode(copyBuf) === "Hello", "copyInto should copy first 5 bytes");

const ab = view.getArrayBuffer(5);
assert(
  new TextDecoder().decode(new Uint8Array(ab)) === "Hello",
  "getArrayBuffer should copy first 5 bytes",
);

// 3. dlopen against system libc
const libcPath = "/usr/lib/libSystem.B.dylib";
const lib = dlopen(libcPath, {
  abs: { parameters: ["i32"], result: "i32" },
  strlen: { parameters: ["buffer"], result: "usize" },
  atoi: { parameters: ["buffer"], result: "i32" },
  missing_symbol_xyz: { parameters: [], result: "void", optional: true },
});

assert(lib instanceof DynamicLibrary, "lib should be instanceof DynamicLibrary");
assert(lib.symbols.missing_symbol_xyz === null, "optional missing symbol should be null");

// Direct call and destructured call
const { abs, strlen, atoi } = lib.symbols;
assert(lib.symbols.abs(-42) === 42, "lib.symbols.abs(-42) === 42");
assert(abs(-1337) === 1337, "destructured abs(-1337) === 1337");
assert(strlen(textBytes) === 20n, "strlen('Hello Andromeda FFI!') === 20n");

const numBytes = new TextEncoder().encode("12345\0");
assert(atoi(numBytes) === 12345, "atoi('12345') === 12345");

// 4. Close library and confirm calls throw
lib.close();
let closedThrew = false;
try {
  abs(-1);
} catch {
  closedThrew = true;
}
assert(closedThrew, "calling a symbol after lib.close() should throw");

// 5. UnsafeCallback & UnsafeFnPointer class checks
assert(typeof UnsafeFnPointer === "function", "UnsafeFnPointer should be exported");
const cb = new UnsafeCallback({ parameters: ["i32"], result: "i32" }, (x: number) => x);
assert(cb.pointer !== null, "UnsafeCallback.pointer should be non-null");
cb.close();
assert(cb.pointer === null, "UnsafeCallback.pointer should be null after close()");

console.log("All pure-Rust andromeda:ffi (Deno FFI API) tests passed!");
