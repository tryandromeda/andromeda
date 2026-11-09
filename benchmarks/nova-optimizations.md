# Local Nova optimization measurements

Andromeda uses `/home/marc/Projects/nova/nova_vm`. The baseline is Nova commit
`877ef1629c47dc4ea495335912975b271d0e3b82` before the changes below. Both
Andromeda binaries used the same release profile with LTO. The baseline
executable was preserved before rebuilding.

## Changes

- Array `map` and `filter` read present elements directly when the array has no
  element descriptors. The condition is checked again after each callback.
  Holes, inherited elements, and accessor properties retain the generic path.
- Object spread uses the destination in the existing copy fast path and copies
  the source shape rather than the empty destination shape. Sources with
  descriptors retain property-by-property copying so the destination receives
  normal writable and configurable data properties.
- String splitting creates JavaScript strings directly from borrowed substrings
  instead of allocating a separate Rust string and intermediate list for every
  substring.
- Settled promises allocate only the reaction that can run. Pending promises
  retain both reactions. Rejection tracking and job ordering are preserved.

## Results

The complete runner compared all four runtimes over all 14 unchanged workloads,
using 15 measured processes and 3 discarded warmup processes per workload and
runtime. All checksums matched, with no runtime failures.

A follow-up measurement alternated the saved baseline and optimized Andromeda
executables for 31 measured pairs and 3 warmup pairs per workload. Alternating
build order between rounds reduced drift from comparing separate full runs.

| Workload | Baseline median | Optimized median | Wall time change |
| -------- | --------------: | ---------------: | ---------------: |
| arrays   |      112.145 ms |       109.494 ms |            -2.4% |
| objects  |       20.226 ms |        19.649 ms |            -2.9% |
| strings  |       22.813 ms |        22.245 ms |            -2.5% |
| promises |       19.229 ms |        19.194 ms |            -0.2% |
| startup  |       17.773 ms |        17.867 ms |            +0.5% |

These are observed fresh-process medians, not isolated throughput measurements
or statistically established speedups. The promise workload is effectively
unchanged at this scale. Startup and machine noise account for much of these
short workloads. No startup baseline was subtracted.

Generated files are ignored by Git and retained locally under
`benchmarks/results/`.

- Baseline JSON and HTML use `2026-11-05T13-42-57-616Z`.
- Optimized JSON and HTML with per-runtime changes use
  `2026-11-05T13-56-10-043Z`.
- Alternating-pair samples, workload hashes, and executable hashes are in
  `2026-11-05T13-59-10-281Z-paired.json`.

## Verification

Four focused Nova integration tests cover callback mutations, sparse arrays,
object-spread descriptors and copy independence, string splitting, and promise
fulfillment, rejection, forwarding, pending handlers, job ordering, and garbage
collection between jobs. All four passed. The benchmark runner's timestamp,
history preservation, comparison, and changed-workload regression check passed.
The optimized Andromeda release build and Nova compilation check passed.

The local Nova checkout requires newer Sonic JSON transitive dependencies than
its existing lockfile provides. Andromeda's lockfile updates `sonic-number` to
0.1.3 and `sonic-simd` to 0.1.4. The focused Nova test invocation needed the
same temporary dependency updates. Nova's original lockfile was preserved.
