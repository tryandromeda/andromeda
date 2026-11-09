# Arithmetic investigation

## Result

The original workload is slow mostly because it repeatedly executes generic
interpreter, binding, property lookup, and call machinery. It is not spending
most of its time performing the integer multiplication itself.

A missing cache-population step in Nova's `OrdinaryHasProperty` was a concrete
contributor. Fixing it reduced the unchanged arithmetic benchmark's median
fresh-process wall time from 83.436 ms to 77.123 ms, an observed 7.6% reduction.
Both complete runs used 15 measured processes and 3 discarded warmup processes
for all four runtimes. Every workload kept its original checksum.

An alternating-build confirmation gave the following results. Its in-program
measurements use `Date.now()` because the old build has a separate performance
clock bug. Millisecond quantization is visible in the loop medians.

| Workload                                          | Measured pairs | Before loop | After loop | Before process | After process |
| ------------------------------------------------- | -------------: | ----------: | ---------: | -------------: | ------------: |
| Original, 100,000 iterations                      |             31 |       59 ms |      54 ms |      78.726 ms |     73.895 ms |
| Original, 1,000,000 iterations                    |             15 |      587 ms |     544 ms |     605.562 ms |    564.875 ms |
| Function-local hoisted call, 1,000,000 iterations |             15 |      259 ms |     265 ms |     279.269 ms |    285.441 ms |

Build order alternated between pairs, with 3 discarded pairs per case. The
original improved by roughly 6% in process time and 7% to 8% in loop time. The
already-hoisted control did not improve and measured about 2% slower. These are
observed medians, not a claim that every workload improves or a guarantee of
statistical significance.

## What the workload actually executes

`workloads/arithmetic.js` performs 100,000 iterations of the following
expression.

```js
checksum = (checksum + Math.imul(index, index + 1)) | 0;
```

Nova emits 42 bytecode instructions per complete loop iteration. That is about
4.2 million dispatches, not 100,000 direct multiply instructions.

Each iteration includes all of the following work.

- Two resolutions of the module-level `checksum` binding, followed by its read
  and write.
- Resolution and retrieval of global `Math`, then lookup of its `imul` property.
- A generic built-in call. `Vm::get_call_args` uses `Vec::split_off`, allocating
  an argument vector for every call. The call also roots VM state, switches
  execution contexts, and performs argument conversion.
- Three additions, including the index increment, and a signed 32-bit coercion.
- Instruction decoding, dispatch, a GC threshold check, and scoped-root cleanup
  for every bytecode instruction.

The index is already stack-local. The emitted loop does not allocate a new
lexical environment for each iteration. The verbose trace was used only for
opcode inspection, never for timing.

## Actual stack samples

Linux `perf` is unavailable in this environment because `perf_event_paranoid`
is 4. GDB was used instead to collect 400 stopped-stack samples per build, with
randomized sampling delays between 2 ms and 5 ms. A five-million-iteration copy
of the original workload kept the interpreter busy. This is an approximate
sampled breakdown, not a hardware-cycle profile.

Before the fix, exclusive leaf samples included the following locations.

| Location                             | Samples | Share |
| ------------------------------------ | ------: | ----: |
| VM execution loop                    |     104 | 26.0% |
| Instruction decoder                  |      43 | 10.8% |
| Ordinary property existence lookup   |      42 | 10.5% |
| Declarative binding existence lookup |      24 |  6.0% |
| Secondary instruction dispatch       |      18 |  4.5% |

After the fix, `ordinary_try_has_property` fell from 42 to 4 leaf samples out
of 400. VM dispatch and decoding remained prominent. The multiply routine itself
accounted for very few leaf samples.

## The cache bug

In `/home/marc/Projects/nova/nova_vm/src/ecmascript/builtins/ordinary.rs`,
`ordinary_try_has_property` consulted an existing cache but did not prepare a
miss for insertion. Its insertion code depended on a pending population request
that this path never created.

Global environment resolution and reads both use this property-existence path.
Consequently, a supplied `Math` lookup cache could remain empty, repeating the
property scan on subsequent iterations.

The fix calls `set_current_cache` after a cache miss, matching the existing
ordinary-get caching design. Regression coverage checks cache insertion for
present and missing properties, plus global value changes, getters, deletion,
inherited properties, prototype mutation, and proxy traps.

## Remaining interpreter cost

The diagnostic harness measures the region around each workload using
`performance.now()` after correcting the runtime clock. Parsing the root module,
runtime startup, console output, and shutdown are outside that region. Lazy
compilation of a called function remains inside it. These are fresh-process
measurements rather than warmed steady-state throughput.

| Variant, 100,000 iterations                        | Andromeda region median |
| -------------------------------------------------- | ----------------------: |
| Empty loop                                         |               10.610 ms |
| Addition without `Math.imul`                       |               25.198 ms |
| Original workload                                  |               55.420 ms |
| Hoisted `Math.imul`                                |               40.538 ms |
| Function-local accumulator                         |               47.213 ms |
| Function-local accumulator and hoisted `Math.imul` |               27.505 ms |
| Direct multiplication                              |               30.406 ms |
| Function-local direct multiplication               |               22.438 ms |
| `var` loop counter                                 |               72.539 ms |

The direct-multiplication variant is checksum-equivalent only for this bounded
input range. It is not a general replacement for `Math.imul`. The
transformations change multiple bytecode paths, so their differences are not
additive estimates of individual functions' cost. None of these variants
replaces the official workload.

The remaining gap is not explained solely by the absence of JIT compilation. At
one million iterations, observed region medians were the following values.

| Runtime mode             | Region median |
| ------------------------ | ------------: |
| Andromeda with cache fix |    550.302 ms |
| Node                     |      4.775 ms |
| Node ESM                 |      5.146 ms |
| Node with JIT disabled   |     22.464 ms |
| Deno                     |      1.829 ms |
| Bun                      |      1.590 ms |

Nova's duration grows approximately linearly with iteration count. Its current
high-level stack bytecode and generic dispatch remain much more expensive than
V8's interpreter even with JIT disabled. Node ESM also remains fast, so changing
Node's module format does not explain away the gap.

The next priorities are reducing repeated binding resolution, specializing
common numeric and built-in-call instruction paths, avoiding per-call argument
vector allocation, and reducing dispatch work. These require semantic coverage
for coercion, getters, reentrancy, mutations, closures, and GC safety.

## Rejected arithmetic fast path

An integer-only shortcut in `Number::add` was tested and removed. It passed
numeric edge-case tests, but alternating builds made the million-iteration
original about 4% slower and the function-local hoisted variant about 6% slower.
The final Nova changes do not include that shortcut.

## Separate performance clock defect

Andromeda's `performance.now()` previously used both
`elapsed.as_secs_f64() * 1000` and an additional fractional-nanosecond term.
`as_secs_f64()` already includes the fractional seconds. This doubled the
subsecond portion and caused a backwards jump at integer-second boundaries.

A manual clock probe recorded the following results.

| Probe                                  |       Before |        After |
| -------------------------------------- | -----------: | -----------: |
| Reported duration after about 250 ms   |   499.388 ms |   249.787 ms |
| Reported duration after about 1,200 ms | 1,399.397 ms | 1,199.792 ms |
| Backwards jumps                        |            1 |            0 |

`crates/runtime/src/ext/web/mod.rs` now converts the duration exactly once.
Deterministic unit tests cover fractional durations and second boundaries. The
official benchmark runner uses Node's external clock, so this defect did not
inflate the screenshot's process timings. The diagnostic harness now rejects
in-program durations that exceed the containing process's wall time.

## Node startup caveat

This environment sets `NODE_USE_ENV_PROXY=1`. On this Node build, proxy setup
adds appreciable startup cost even to a local arithmetic program. With that flag
inherited, the diagnostic startup median was 42.705 ms. Without it, the median
was 25.093 ms. The arithmetic region itself remained around 1.6 ms.

The JIT-disabled control clears that flag because the proxy implementation
requires WebAssembly, which `--jitless` disables. The harness also includes a
normal Node control with the flag cleared. No network operations are performed.
The official before/after suite inherited the same environment in both runs.

## Reproducing the diagnostics

```sh
node benchmarks/investigate-arithmetic.mjs --andromeda "${CARGO_TARGET_DIR:-target}/release/andromeda"
node benchmarks/investigate-arithmetic.mjs --andromeda "${CARGO_TARGET_DIR:-target}/release/andromeda" --iterations 1000000 --samples 5 --warmup 1
```

Use `--deno`, `--bun`, and `--node` when those executables are not on PATH. Use
the rebuilt Andromeda executable, since an older installed binary still has the
broken performance clock. Raw diagnostics are ignored by Git and kept under
`benchmarks/diagnostics/`.

The relevant saved artifacts are the following files.

- Full suite baseline `results/2026-11-05T16-05-57-874Z.json`.
- Full suite with cache fix `results/2026-11-05T16-29-03-220Z.json`.
- Corrected-clock 100,000-iteration diagnostics
  `diagnostics/arithmetic-2026-11-05T16-31-15-289Z.json`.
- Million-iteration diagnostics
  `diagnostics/arithmetic-2026-11-05T16-31-49-417Z.json`.
- Final alternating-build confirmation and clock probe
  `diagnostics/arithmetic-cache-paired-2026-11-05T16-33-03-254Z.json`.
- Rejected integer-addition experiment
  `diagnostics/arithmetic-paired-2026-11-05T16-17-26-976Z.json`.
- Before and after stack samples in `arithmetic-sampled-stacks.json` and
  `arithmetic-cache-sampled-stacks.json` under `diagnostics/`.
- Opcode inspection in `diagnostics/arithmetic-bytecode.json`.

Initial exploratory diagnostics taken before the clock correction have invalid
Andromeda `execution` values and must not be used as loop-time measurements.
Their external process times remain valid.

## Follow-up

See [the follow-up investigation](arithmetic-follow-up.md) for additional
dispatch and numeric-path experiments, unmodified paired-build measurements, and
the rebuilt-baseline control limitation. No additional VM shortcut from that
follow-up was retained.
