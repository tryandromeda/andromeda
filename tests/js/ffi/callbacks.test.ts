import { dlopen, UnsafeCallback, UnsafeFnPointer, UnsafePointer, UnsafePointerView } from "andromeda:ffi";
import type { ForeignFunction, NativeType, PointerObject } from "andromeda:ffi";
import { env } from "andromeda:process";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function equal(actual: unknown, expected: unknown, message: string): void {
  assert(Object.is(actual, expected), `${message}. Expected ${String(expected)}, received ${String(actual)}`);
}

function throwsTypeError(callback: () => unknown, message: string): void {
  let caught = false;
  try { callback(); } catch (error) { caught = error instanceof TypeError; }
  assert(caught, message);
}

const initialDefinition: ForeignFunction = { parameters: ["i32"], result: "i32" };
const initialFunction = (value: unknown) => value;
const initial = new UnsafeCallback(initialDefinition, initialFunction);
equal(initial.definition, initialDefinition, "Callback definitions retain their original object");
equal(initial.callback, initialFunction, "Callbacks expose their original JavaScript function");
assert(initial.pointer !== null, "Callbacks need a native pointer");
assert(UnsafePointer.value(initial.pointer) !== 0x1000n, "UnsafeCallback still returns its placeholder address");
equal(initial.ref(), 1, "The first ref increments the callback count");
equal(initial.ref(), 2, "Repeated ref increments the callback count");
equal(initial.unref(), 1, "Unref decrements the callback count");
equal(initial.unref(), 0, "Unref releases the last callback reference");
equal(initial.unref(), 0, "Unref saturates at zero");
initial.close();
initial.close();
equal(initial.pointer, null, "Closing clears the callback pointer");
equal(initial.definition, initialDefinition, "Closed wrappers retain their definition");
equal(initial.callback, initialFunction, "Closed wrappers retain their function");
const threadSafe = UnsafeCallback.threadSafe({ parameters: [], result: "void" }, () => {});
equal(threadSafe.ref(), 2, "Thread-safe callbacks start with one event-loop reference");
equal(threadSafe.unref(), 1, "Thread-safe callback references decrement normally");
equal(threadSafe.unref(), 0, "Thread-safe callbacks can release their initial event-loop reference");
threadSafe.close();
throwsTypeError(() => new UnsafeCallback({ parameters: [], result: "void" }, 1 as never), "Callback construction rejects non-functions");
throwsTypeError(() => new UnsafeCallback({ parameters: ["void"], result: "void" }, () => {}), "Void is not a valid callback parameter");
throwsTypeError(() => new UnsafeCallback({ parameters: [], result: "buffer" }, () => new Uint8Array()), "Callback buffers require an explicit pointer result");

const filename = env.get("ANDROMEDA_FFI_FIXTURE");
assert(filename, "ANDROMEDA_FFI_FIXTURE must identify the native fixture");
const scalarTypes: NativeType[] = ["bool", "u8", "i8", "u16", "i16", "u32", "i32", "u64", "i64", "usize", "isize", "f32", "f64", "pointer"];
const definitions: Record<string, ForeignFunction> = {};
for (const type of scalarTypes) definitions[`call_${type}`] = { parameters: ["pointer", type], result: type };
Object.assign(definitions, {
  add_i32: { parameters: ["i32", "i32"], result: "i32" },
  call_i32_record: { parameters: ["pointer", "i32"], result: "i32" },
  get_last_result: { parameters: [], result: "i32" },
  call_void: { parameters: ["pointer", "pointer"], result: "void" },
  async_i32: { name: "call_i32_delayed", parameters: ["pointer", "i32"], result: "i32", nonblocking: true },
  async_record: { name: "call_i32_record", parameters: ["pointer", "i32"], result: "i32", nonblocking: true },
  threaded_i32: { name: "call_i32_thread", parameters: ["pointer", "i32"], result: "i32", nonblocking: true },
  increment_buffer: { parameters: ["buffer", "usize", "pointer"], result: "void", nonblocking: true },
  alias_buffers: { parameters: ["buffer", "buffer"], result: "bool", nonblocking: true },
  interior_pointer: { parameters: ["buffer"], result: "pointer", nonblocking: true },
  threaded_record: { parameters: ["pointer", "i32"], result: "i32", nonblocking: true },
});
const library = dlopen(filename, definitions);
const callbacks: UnsafeCallback[] = [];
function callback(definition: ForeignFunction, fn: (...parameters: unknown[]) => unknown): UnsafeCallback {
  const instance = new UnsafeCallback(definition, fn);
  callbacks.push(instance);
  return instance;
}

try {
  const scalars: [NativeType, unknown, unknown][] = [
    ["bool", true, false], ["u8", 250, 251], ["i8", -120, -119],
    ["u16", 65000, 65001], ["i16", -32000, -31999],
    ["u32", 4000000000, 4000000001], ["i32", -2000000000, -1999999999],
    ["u64", 0xfedcba9876543210n, 0xfedcba9876543211n],
    ["i64", -0x123456789abcdefn, -0x123456789abcdeen],
    ["usize", 123456n, 123457n], ["isize", -123456n, -123455n],
    ["f32", 1.25, 2.25], ["f64", -123.125, -122.125],
  ];
  for (const [type, input, expected] of scalars) {
    const instance = callback({ parameters: [type], result: type }, value => {
      equal(value, input, `${type} arguments retain their native representation`);
      return typeof value === "boolean" ? !value : typeof value === "bigint" ? value + 1n : (value as number) + 1;
    });
    equal(library.symbols[`call_${type}`](instance.pointer, input), expected, `${type} callback results cross the native boundary`);
  }

  const bytes = new Uint8Array([4, 5, 6]);
  const pointer = UnsafePointer.of(bytes);
  assert(pointer, "Native byte buffers have a pointer");
  const pointerCallback = callback({ parameters: ["pointer"], result: "pointer" }, value => {
    assert(UnsafePointer.equals(value as PointerObject, pointer), "Pointer callback arguments retain their address");
    equal(new UnsafePointerView(value as PointerObject).getUint8(), 4, "Callback pointers can read native memory");
    return value;
  });
  assert(UnsafePointer.equals(library.symbols.call_pointer(pointerCallback.pointer, pointer) as PointerObject, pointer), "Pointer callback results retain their address");
  const nullPointer = callback({ parameters: ["pointer"], result: "pointer" }, value => {
    equal(value, null, "Null native pointers become null");
    return null;
  });
  equal(library.symbols.call_pointer(nullPointer.pointer, null), null, "Null callback results remain null");
  const voidCallback = callback({ parameters: ["buffer"], result: "void" }, value => {
    assert(UnsafePointer.equals(value as PointerObject, pointer), "Buffer callback arguments expose their pointer without an invented length");
    bytes[1] = 42;
  });
  equal(library.symbols.call_void(voidCallback.pointer, pointer), undefined, "Void callbacks return undefined to JavaScript callers");
  equal(bytes[1], 42, "Callbacks can update their retained backing buffer");

  const nested = callback({ parameters: ["i32"], result: "i32" }, value => library.symbols.add_i32(value, 9));
  equal(library.symbols.call_i32(nested.pointer, 8), 17, "A callback may reenter the same native library");
  const nestedOuter = callback({ parameters: ["i32"], result: "i32" }, value => library.symbols.call_i32(nested.pointer, value));
  equal(library.symbols.call_i32(nestedOuter.pointer, 11), 20, "Callback reentry supports nested callback frames");
  const selfClosing = callback({ parameters: ["i32"], result: "i32" }, value => {
    selfClosing.close();
    return (value as number) + 3;
  });
  equal(library.symbols.call_i32(selfClosing.pointer, 4), 7, "Self-close retains executable memory until native return");
  equal(selfClosing.pointer, null, "A self-closed callback is visibly closed");

  const reason = { callbackFailure: true };
  const throwing = callback({ parameters: ["i32"], result: "i32" }, () => { throw reason; });
  let caught: unknown;
  try { library.symbols.call_i32_record(throwing.pointer, 1); } catch (error) { caught = error; }
  equal(caught, reason, "Synchronous callback exceptions preserve the thrown value");
  equal(library.symbols.get_last_result(), 0, "C receives the ABI default before JavaScript throws");
  const conversionReason = { conversionFailure: true };
  const invalidResult = callback({ parameters: ["i32"], result: "i32" }, () => ({
    valueOf() { throw conversionReason; },
  }));
  caught = undefined;
  try { library.symbols.call_i32_record(invalidResult.pointer, 1); } catch (error) { caught = error; }
  equal(caught, conversionReason, "Callback result conversion preserves its original exception");
  equal(library.symbols.get_last_result(), 0, "Failed result conversion returns the ABI default to C");
  const fnPointer = new UnsafeFnPointer(nested.pointer!, { parameters: ["i32"], result: "i32" });
  equal(fnPointer.call(10), 19, "UnsafeFnPointer can call an UnsafeCallback pointer");

  let timerAdvanced = false;
  const timer = setTimeout(() => timerAdvanced = true, 1);
  const foreign = callback({ parameters: ["i32"], result: "i32" }, value => {
    assert(timerAdvanced, "The owner event loop continues while native code waits");
    return (value as number) * 2;
  });
  const pending = library.symbols.async_i32(foreign.pointer, 21);
  assert(pending instanceof Promise, "Nonblocking native functions return a Promise");
  equal(await pending, 42, "Foreign-thread callbacks return JavaScript results to C");
  clearTimeout(timer);
  const selfClosingForeign = callback({ parameters: ["i32"], result: "i32" }, value => {
    selfClosingForeign.close();
    return (value as number) + 5;
  });
  equal(await library.symbols.async_i32(selfClosingForeign.pointer, 3), 8, "An executing foreign callback can close itself and finish its result");

  equal(await library.symbols.threaded_i32(nested.pointer, 23), 32, "Callbacks from a native-created thread run on their owning agent");
  caught = undefined;
  try { await library.symbols.async_record(throwing.pointer, 1); } catch (error) { caught = error; }
  equal(caught, reason, "Foreign-thread callback exceptions reject with their original value");
  equal(library.symbols.get_last_result(), 0, "Foreign callbacks return the ABI default on exceptions");
  caught = undefined;
  try { await library.symbols.threaded_record(throwing.pointer, 1); } catch (error) { caught = error; }
  equal(caught, reason, "Native-created child-thread exceptions reject their owning operation");
  equal(library.symbols.get_last_result(), 0, "Child-thread callbacks return the ABI default on exceptions");

  let canceledRan = false;
  const canceled = callback({ parameters: ["i32"], result: "i32" }, () => {
    canceledRan = true;
    return 99;
  });
  equal(canceled.ref(), 1, "Pending callback owns an event-loop reference");
  const canceledCall = library.symbols.async_i32(canceled.pointer, 9);
  canceled.close();
  equal(canceled.pointer, null, "Closing clears a pending callback's public pointer");
  equal(await canceledCall, 0, "Closing cancels delivery and returns the ABI default without deadlocking");
  assert(!canceledRan, "A closed pending callback must not execute JavaScript");
  const increment = callback({ parameters: ["u32"], result: "u32" }, value => value);
  const output = new Uint8Array([99, 1, 2, 3, 88]);
  await library.symbols.increment_buffer(output.subarray(1, 4), 3n, increment.pointer);
  equal(JSON.stringify([...output]), "[99,8,9,10,88]", "Nonblocking buffer writes preserve view boundaries");
  const aliased = new Uint8Array([10, 20, 30, 40, 50]);
  const left = aliased.subarray(1, 4);
  const right = aliased.subarray(2, 5);
  equal(await library.symbols.alias_buffers(left, right), true, "Nonblocking overlapping views retain native aliasing");
  equal(JSON.stringify([...aliased]), "[10,20,77,40,50]", "Aliased native writes copy back without overwriting neighboring bytes");
  const interior = await library.symbols.interior_pointer(left) as PointerObject;
  assert(UnsafePointer.equals(interior, UnsafePointer.offset(UnsafePointer.of(left), 1)), "Native return pointers are translated back to the original buffer");
  equal(new UnsafePointerView(interior).getUint8(), 77, "Returned interior pointers remain readable after async completion");

  const closingLibrary = callback({ parameters: ["i32"], result: "i32" }, value => {
    library.close();
    return value;
  });
  equal(library.symbols.call_i32(closingLibrary.pointer, 123), 123, "Closing a library in its callback retains its active native call");
  console.log("FFI callback checks passed");
} finally {
  for (const instance of callbacks) instance.close();
  library.close();
}
