# Array performance investigation

## Result

The unchanged official array workload improved from 114.275 ms to 93.653 ms in
the complete four-runtime benchmark, an 18.0% reduction in median process time.
Both runs used 15 samples and three warmups. All 14 workloads passed with
matching checksums.

A separate comparison of 21 adjacent baseline/candidate pairs measured 109.736
ms versus 90.488 ms, a 17.5% reduction. This is the stronger control against
changing machine conditions. The official workload was not edited.

The latest standard report is `results/2026-11-05T21-54-13-816Z.json`. Its
baseline is `results/2026-11-05T21-53-38-466Z.json`.

## Where the time went

The diagnostic in `array-stages.js` separates construction, sorting, filtering,
mapping, and reduction. Initial Andromeda stage medians were the following.

| Stage                       |      Time |
| --------------------------- | --------: |
| Push and input construction | 12.576 ms |
| Sort                        | 65.336 ms |
| Filter                      |  5.379 ms |
| Map                         |  2.377 ms |
| Reduce                      |  5.358 ms |

Sorting accounted for roughly 72% of those measured regions. For the first input
permutation, a separate untimed sort counted 10,528 comparator calls in Nova,
8,525 in Node, 8,536 in Deno, and 7,637 in Bun.

The diagnostic adds timing calls and bindings, so it is not the official
benchmark. GC can also move between stages when earlier stages allocate less.
Per-stage changes must not be read as isolated speedups for methods that were
not modified.

## Retained changes

### Stable sorting with fewer JavaScript calls

Nova previously used Rust's general-purpose stable `sort_by`. That routine's
tradeoffs are not necessarily appropriate when a comparison executes a complete
JavaScript function call.

The replacement identifies ascending and strictly descending runs, reverses the
strictly descending ones, and merges adjacent runs stably. It uses a reusable
scratch vector and returns comparator errors directly. Sorted, reversed, and
all-equal inputs need only a linear scan. Equal elements are never reversed, and
a merge takes the left item on equality.

On the official first permutation, comparator calls fell from 10,528 to 7,601.
An isolated comparison measured 110.310 ms versus 93.294 ms before the
additional dense-array paths were introduced. That is a 15.4% process-time
reduction from the sorting changes alone.

The implementation remains bounded for inconsistent comparators and stops making
comparisons immediately on an exception. It does not depend on pretending later
comparisons are equal after a stored error.

### Guarded dense-array collection and writeback

Arrays without holes or element descriptors can be collected directly rather
than going through generic property lookup for each element.

After sorting, the destination is checked again. Direct writeback requires a
dense, descriptor-free array with all original indices still present. If a
comparator shortens the array, creates holes, or installs accessors or read-only
properties, the generic Set and Delete path remains responsible for observable
semantics. Inherited setters and proxy receivers are not bypassed.

The isolated dense-path comparison measured a further 1.9% lower process time.
No direct-write optimization was applied to arbitrary array-like objects.

### Sorting correctness

The previous comparator handling classified results by sign bit, including
signed zero. It now treats both zeros and NaN as equality while preserving
numeric coercion and exceptions.

Default sorting no longer compares numbers numerically. It performs string
conversion and compares UTF-16 code units, including supplementary characters
and lone surrogates. The previous default path used numeric shortcuts and UTF-8
ordering. These corrections also apply through `toSorted`'s shared helper.

## Distribution controls and limitation

Additional controls exercise other inputs rather than only the official
permutation. These include construction and order validation in their process
timings and are not interchangeable workloads.

| Control                                 | Median time change |
| --------------------------------------- | -----------------: |
| Ascending, 1,000 elements               |              -7.9% |
| Descending, 1,000 elements              |              -4.8% |
| Pseudorandom numbers, 1,000 elements    |              -9.4% |
| Small arrays, 16 elements               |             -18.1% |
| Duplicate-heavy objects, 1,000 elements |              +2.2% |

The first four controls used 15 pairs. The duplicate-heavy slowdown was
confirmed with 31 pairs. Its first permutation needed 5,662 comparisons before
and 6,807 after. This is a real limitation of the selected algorithm, not a
universal sorting speedup. Better duplicate handling is a useful next target.

The other official workloads mostly moved by small amounts in paired runs. An
8.9% object slowdown in separate full-suite runs did not reproduce in a later
41-pair control. That control measured objects 3.3% faster and promises nearly
unchanged. No unrelated workload improvement is attributed to this array change.

## Allocation evidence

Separate whole-process Linux glibc interposition runs recorded the following
counts for the unchanged official array workload.

| Build                            | malloc/calloc calls | realloc calls | Cumulative requested bytes |
| -------------------------------- | ------------------: | ------------: | -------------------------: |
| Before                           |             548,685 |         4,491 |                115,791,032 |
| Natural-run sort                 |             419,734 |         4,125 |                 93,464,456 |
| Natural-run sort and dense paths |             419,748 |         4,125 |                 93,471,812 |

Fewer comparator invocations also avoid their per-call VM allocations. The final
build made about 23.5% fewer malloc/calloc calls. Requested bytes include
reallocation requests and are not peak memory. Instrumented runs were not used
as timing samples.

## Verification

Seven JavaScript integration tests cover stable ordering, signed zero and NaN,
result coercion, default number ordering, UTF-16 ordering, holes, inherited
properties, generic receivers, accessors, mutations during comparisons,
exceptions, inconsistent comparators, nested sorts, and GC stress.

Three private sorter tests compare against Rust's stable reference across many
sizes, check linear comparisons for ordered inputs, and verify immediate error
propagation without losing elements. Six diagnostic tests check stage output and
workload checksums. Release compilation, a final Andromeda compilation check,
formatting, lint, and website build passed. Broader test262 coverage was not
run.

Production changes are limited to
`nova_vm/src/ecmascript/builtins/indexed_collections/array_objects/array_prototype.rs`
in the local Nova checkout. Earlier map/filter changes were preserved.

## Reproduce

```sh
andromeda run benchmarks/array-stages.js
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --workloads arrays --samples 31
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --workload-directory benchmarks/array-workloads --samples 15
node --test benchmarks/array-stages.test.mjs
```

Use an explicit rebuilt executable rather than the installed Andromeda when
comparing engine changes. Both release builds used the locked Andromeda
workspace and the real Cargo executable. Existing dependency artifacts were
reused.

Saved diagnostic evidence includes the following files under
`benchmarks/diagnostics/`.

- `array-stages-before.json` contains the initial cross-runtime stage samples.
- `array-stages-natural-sort.json` contains paired stage samples.
- `array-sort-comparison-counts.json` contains counts for the distribution
  controls.
- `array-sort-allocations.json` contains allocation counts, binary hashes, and
  the official workload hash.
- `paired-builds-2026-11-05T21-39-31-386Z.json` isolates the sorting change.
- `paired-builds-2026-11-05T21-49-36-405Z.json` isolates dense-array paths.
- `paired-builds-2026-11-05T21-49-43-055Z.json` records distribution controls.
- `paired-builds-2026-11-05T21-52-25-500Z.json` records the full-suite paired
  run.
- `paired-builds-2026-11-05T21-52-59-794Z.json` confirms the duplicate-heavy
  tradeoff.
- `paired-builds-2026-11-05T21-55-43-246Z.json` records the unrelated-workload
  repeat.
