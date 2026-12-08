# FFI callbacks and synthesizer

Finish the existing UnsafeCallback API, then add an SDL3 synthesizer example controlled from a terminal interface.

## Requirements

- Create real libffi callback pointers for every supported scalar, pointer, and void signature.
- Invoke JavaScript only on its owning runtime thread, including native callbacks arriving on other threads.
- Support synchronous callback results, nested native calls, exceptions, garbage collection, close, and event-loop ref/unref accounting.
- Make nonblocking foreign calls run away from the runtime thread so native code can synchronously request JavaScript work without blocking the owner.
- Keep dynamic libraries, callbacks, and input buffers alive through native operations and clean up on runtime destruction.
- Exercise callbacks using a small compiled native test fixture, including foreign-thread delivery.
- Build a small keyboard-controlled synthesizer with waveform choices and a text waveform visualization. Use SDL3 audio through andromeda:ffi and raw terminal input.
- Document installation, library discovery, controls, and a headless audio verification mode.
- Preserve unrelated work. Do not commit, stage, publish, or deploy.

## Verification

Run native callback regressions through the real CLI, check the FFI crate with strict Clippy, and build the runtime. Verify synthesis with SDL's dummy audio driver and exercise the terminal example through a pseudo-terminal. Document any remaining platform or manual audio verification limits.
