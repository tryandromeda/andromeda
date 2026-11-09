# Nova structural performance investigation

## Conclusion

There was avoidable repeated work above the heap-layout layer. Function
instances compiled their own copies of the same function body, and ordinary
calls allocated a separate argument vector even for one or two arguments.

The retained changes share lazily compiled function bodies through the parsed
source and use an inline buffer for small ordinary calls. The largest confirmed
improvement is workload-specific, not a claim that Nova is globally twice as
fast.

## Confirmed release measurements

These are external process medians from adjacent baseline and candidate runs,
with alternating build order and three discarded pairs. Sources were not wrapped
with timing code. All cases below used 100,000 iterations and produced checksum
`3120254288` in both builds and Node.

| Diagnostic                        |   Baseline |  Candidate | Time change |
| --------------------------------- | ---------: | ---------: | ----------: |
| New captured arrow each iteration | 211.433 ms | 126.511 ms |      -40.2% |
| Factory returning a named closure | 318.733 ms | 226.112 ms |      -29.1% |
| Reused function control           |  96.610 ms |  97.550 ms |       +1.0% |

The diagnostics used 31 measured pairs. The median per-pair change for the
reused function was -0.2%, so it does not establish a regression or an
improvement. The arrow result is about 1.67 times as fast including runtime
startup.

A separate 21-pair comparison covered every unchanged standard workload. Most
changes were small. Arithmetic measured 73.828 ms versus 70.836 ms, arrays were
flat, and objects, promises, and typed arrays measured slightly slower. There is
no evidence here for a large general-purpose speedup. In particular, the
arithmetic workload does not repeatedly compile closures, so its small change
cannot be attributed to bytecode sharing alone.

## 1. Store function code with its source, not each closure instance

Previously, `evaluate_function_body` and the async and generator equivalents
checked only the function instance's `compiled_bytecode`. Creating a new closure
from an existing AST produced another compilation on its first call. A hot
callback-producing site could repeat parsing-tree traversal, bytecode building,
constant construction, cache creation, and vector allocation thousands of times.

The source now owns a lazily grown flat table indexed by OXC's semantic scope
ID. There is no new hash table or AST-pointer key. Entries also match Realm,
strictness, and lexical-this mode. The existing function-instance handle remains
as the fast path for subsequent calls.

Captured bindings, receiver state, private environments, and suspension state
are not shared. Only the executable is shared, including its existing guarded
property lookup caches. The table's executable and Realm handles participate in
GC marking and index compaction.

Storage is bounded by the source's semantic scopes and is allocated only when a
function body is compiled. Bodies remain reachable while their source remains
reachable. This deliberately trades longer retention of some compiled code for
avoiding repeated compilation. A test verifies that collecting an unreachable
source also releases its compiled bodies. Another checks shared executable
identity after compaction and another closure instantiation.

Implementation paths in the Nova checkout are the following.

- `nova_vm/src/ecmascript/scripts_and_modules/source_code.rs`.
- `nova_vm/src/ecmascript/syntax_directed_operations/function_definitions.rs`.
- `nova_vm/src/engine/bytecode/executable.rs`.

## 2. Avoid a heap allocation for small ordinary calls

`Vm::get_call_args` used `Vec::split_off` to allocate and copy argument values
for each nonempty call. `execute_evaluate_call` now uses a stack buffer for up
to eight statically counted arguments. Larger lists and spread calls retain the
existing heap-backed path. Constructor and direct-eval argument paths were not
changed.

The buffer uses the existing mutable `ArgumentsList` rooting mechanism. It adds
no dependency and no new unsafe code. Tests cover zero arguments, the inline
boundary, overflow, spread, receivers, exceptions, and collection during a
default-parameter evaluation before the remaining arguments are consumed.

The isolated change removed allocations but did not materially improve the
arithmetic timing. Its modest timing results should not be confused with the
much larger closure-compilation result.

## Allocation evidence

A separate Linux glibc interposition probe counted whole-process `malloc`,
`calloc`, and `realloc` calls. Instrumented executions were not timing samples.
Requested bytes are cumulative requests, not peak resident memory or unique
allocated bytes.

| Workload            | Baseline malloc/calloc calls | Final malloc/calloc calls | Baseline realloc calls | Final realloc calls |
| ------------------- | ---------------------------: | ------------------------: | ---------------------: | ------------------: |
| Captured arrows     |                    1,256,052 |                   342,057 |                605,415 |               4,458 |
| Closure factory     |                    2,190,213 |                 1,176,218 |                607,804 |               6,878 |
| Reused function     |                      326,540 |                   226,175 |                  3,369 |               3,339 |
| Standard arithmetic |                      115,062 |                    14,709 |                  2,493 |               2,463 |

The captured-arrow workload requested approximately 142.6 MB before versus 69.6
MB after, summed over allocation and reallocation requests. This gives
independent evidence that the change removed substantial work rather than only
altering instruction layout.

The reused-function size histogram still contains about 100,000 requests of 256
bytes and 100,000 requests of 96 bytes. The value-stack allocation is explicit
in `Vm::new`, and parameter handling also allocates an iterator stack. Removing
the argument vector does not remove these per-invocation stacks.

## Structural targets worth pursuing next

### Reusable VM stacks and indexed call frames

`Vm::execute` creates a new VM for each JavaScript call. `Vm::new` allocates a
32-value stack, and parameter initialization pushes a slice iterator into a
fresh vector. Even a tiny function repeatedly pays for these allocations.

The larger redesign is one agent-owned value stack with indexed frame bases and
explicit continuation records. Parameters should be a frame slice rather than a
new iterator container for every invocation. Suspendable frames need an explicit
ownership transfer on await or yield. Reentrant host calls, exception unwinding,
and compacting GC must remain correct.

Simply putting every VM vector inline would grow native stack frames and would
not solve duplicated execution-context and frame bookkeeping. Reusing the
storage addresses the underlying lifetime mismatch.

### Compile binding references to slots

`DeclarativeEnvironmentRecord` stores names and bindings in an `AHashMap`.
Module lookup also checks the indirect-binding map before looking in the
underlying declarative environment. These are repeated runtime name operations
for source bindings whose identities are usually already known to the compiler.

Use shared scope metadata for names and compact per-environment value slots.
Bytecode can carry a lexical depth and slot index rather than repeatedly hashing
an identifier. Keep dynamic handling for direct eval, with environments,
deletion, and unresolved globals. Preserve temporal dead zones, const writes,
and live module imports.

Replacing every hash map with a linearly searched vector would not solve this.
The gain comes from removing name lookup from the common execution path.

### Reduce bytecode and rooting work per operation

The earlier arithmetic investigation counted 42 instructions per loop iteration.
The dispatch loop checks GC and truncates the scoped-root stack for each
instruction. Tiny load, store, reference, and arithmetic instructions spread one
source operation over many dispatches.

Fused local-slot operations or a register-oriented bytecode could eliminate work
rather than merely inline the same work. Safepoints and root cleanup must be
specified carefully before changing their frequency. No speedup for this
redesign has been measured yet.

### Reconsider full-precision floating-point representation

`SmallF64` fits a double inline only when its bit pattern has at least eight
trailing zero bits. Numbers that fit neither that representation nor a small
integer are appended to the heap's number arena by `Number::from_f64`.

This means full-precision floating-point arithmetic can create heap entries for
intermediate results even when the JavaScript program creates no objects. These
are arena entries, not necessarily individual libc allocations, so a malloc
profile alone can miss the cost.

A full-width immediate double representation deserves dedicated numeric and GC
benchmarks. A NaN-boxed representation is one possible direction, but it changes
value tagging and integer handling throughout the VM. This was identified by
source inspection, not implemented or assigned an estimated speedup.

## Where the proposed layout techniques already apply

Nova already uses 32-bit indexed heap handles, word-sized values, structures of
arrays for several heap types, and packed GC mark bits. Typed-array offset and
length side maps are overflow storage rather than the normal path.

Further splitting structures into arrays should follow measured field access.
Binding names and values are a plausible split because names belong to shared
scope metadata. Splitting a call-frame record whose fields are consumed together
would instead add loads and make invariants harder to maintain. Bit packing
alone will not fix repeated compilation, repeated lookup, or excess dispatch.

## Verification and limitations

Ten focused integration tests and two new source/GC unit tests passed. They
cover closure isolation, recursion, eval, methods, private brands,
tagged-template identity, generator and async suspension, argument handling, and
GC lifetime. The four JavaScript harness and checksum tests passed. All 14
standard workloads passed with matching checksums. Release compilation and a
cheap final compilation check passed. Broader test262 coverage has not been run.

A class field that captures a factory parameter exposed an existing
`ReferenceError` in both the baseline and candidate. The independent
private-brand test initializes its field through a constructor parameter
instead. That separate closure-analysis defect was not fixed by this work.

Builds used the same locked Andromeda workspace and release profile through the
real Cargo executable rather than the PATH wrapper. Dependency artifacts were
reused. The final baseline was rebuilt after temporarily removing only these
production changes, then the candidate was restored and rebuilt. The initial and
reconstructed baseline binary hashes differed, so final claims use the
reconstructed baseline. Its hash also matches the preserved baseline from the
previous dispatch investigation. Source hashes and build details are saved in
the ignored provenance report.

## Reproduce

```sh
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --workload-directory benchmarks/structural-workloads --samples 31
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --samples 21
node --test benchmarks/compare-builds.test.mjs benchmarks/structural-workloads.test.mjs
```

The new structural diagnostics do not replace or modify the official workloads.
Their reports remain separate from the standard history.

Saved evidence under `benchmarks/diagnostics/` includes the following files.

- `paired-builds-2026-11-05T20-52-29-085Z.json` contains final structural pairs.
- `paired-builds-2026-11-05T20-53-06-067Z.json` contains final standard pairs.
- `paired-builds-2026-11-05T20-39-02-195Z.json` isolates inline arguments.
- `structural-allocations-final.json` contains allocation counts and size
  histograms.
- `structural-build-provenance.json` contains build inputs and binary hashes.

The all-runtime standard reports use `2026-11-05T20-56-29-112Z` for the rebuilt
baseline and `2026-11-05T20-57-05-952Z` for the final candidate. Small
differences in these separate full runs are less persuasive than the adjacent
paired runs.
