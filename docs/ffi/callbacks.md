# Native callbacks

`UnsafeCallback` creates a real C ABI function pointer backed by a TypeScript
function. Its parameters and result use the same scalar types as `dlopen()`.
Native pointer arguments become `PointerObject` or `null`. A callback parameter
declared as `buffer` also becomes a pointer, since its length is not part of the
ABI. Use `pointer` for callback results that return memory. `void` is valid only
as a result.

Run the C runtime sorting example with

```sh
andromeda run examples/ffi_callback.ts
```

It passes an `Int32Array` and a TypeScript comparator to the system C runtime's
`qsort()`, then closes the callback and library. Set `LIBC_PATH` if the library
loader cannot find the system C runtime.

## Lifetime and threads

Keep the callback open until native code has finished using its pointer. The
callback function stays rooted even if its JavaScript wrapper is garbage
collected. Call `close()` explicitly to release it. Closing twice is harmless;
its `pointer` becomes `null`. Stop independently running native producers before
closing their callback or terminating its runtime.

Callbacks called synchronously from a foreign function reenter the owning
runtime directly. Callbacks arriving on native threads queue work on that
runtime and wait for the result. JavaScript never executes on a foreign thread.

Declare a foreign function with `nonblocking: true` if it waits for work on other
threads that can call JavaScript. It then runs on a native worker and returns a
Promise, leaving the runtime free to service callbacks. A blocking native call
that waits for a foreign-thread callback would deadlock the runtime.

Callbacks start with zero event-loop references. Each `ref()` increments the
reference count and keeps the runtime alive; `unref()` decrements it without
going below zero. `UnsafeCallback.threadSafe(definition, callback)` creates one
with an initial reference. `close()` releases all its event-loop references and
cancels queued callback deliveries. An already executing callback can finish.

If a callback throws, C receives the ABI default, such as zero or a null pointer.
The triggering managed foreign call throws or rejects with the original value.
An exception from an independent background producer without an identifiable
active call is reported as a runtime diagnostic instead.

## Nonblocking buffers

Nonblocking calls copy each ArrayBuffer backing store into native-owned memory
and copy writes back before settling their Promise. Views sharing the same
backing store share one copy, preserving overlaps and pointer offsets. Returned
pointers into these copies are translated back into the original buffer.
Detaching or resizing a buffer while the call is pending causes copy-back to
reject. Avoid reading or modifying these buffers before awaiting the call.
Native code must not retain the copied buffer pointers after returning.

For synchronous calls, do not resize or detach buffer arguments until native
code returns, including from inside a callback.

Raw `pointer` arguments remain unsafe native addresses. Their allocation and
lifetime must remain valid until native code finishes using them. A pointer
does not transfer ownership of its allocation.

## Verification

`cargo test -p andromeda --test ffi` compiles a small C ABI shared library with
Rust and exercises native types, synchronous and foreign-thread calls, nested
callbacks, cancellation, library closure, exceptions, overlapping buffers, and
interior pointers. The FFI crate's unit test additionally forces garbage
collection during callback execution and return-value conversion.

The [synthesizer](synthesizer.md) uses SDL3's queued audio API. This avoids putting
VM execution on the device's real-time audio thread.
