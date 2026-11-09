# Runtime benchmarks

Build an optimized Andromeda binary and run the comparison with Node.js 18 or
newer. Install Deno and Bun on PATH as well. The runner compares all four
runtimes and requires no npm dependencies.

```sh
cargo build --release -p andromeda --bin andromeda
node benchmarks/run.mjs --andromeda "${CARGO_TARGET_DIR:-target}/release/andromeda"
```

To use an installed Andromeda instead, run `node benchmarks/run.mjs`. The runner
resolves workload paths independently of the current directory.

```sh
node benchmarks/run.mjs --samples 15 --warmup 3 --timeout 60000 --label baseline
```

Use `--node /path/to/node`, `--deno /path/to/deno`, or `--bun /path/to/bun` to
select executables. All runtimes except Node default to PATH. Node defaults to
the executable running the script. Use `--help` to list options. Executable
options accept a path or executable name, not a shell command. Deno runs with
`--no-config --no-lock` and no additional permissions.

## Workloads

- `startup` measures the baseline cost of launching a runtime and printing a
  value.
- `arithmetic` exercises integer arithmetic and a tight loop.
- `arrays` exercises allocation, numeric sorting, filtering, mapping, and
  reduction.
- `strings` exercises interpolation, case conversion, splitting, joining, and
  replacement.
- `json` exercises serialization and parsing of object arrays.
- `maps` exercises string-keyed insertion, lookup, and deletion.
- `objects` exercises object allocation, property access, spread, and key
  enumeration.
- `sets` exercises deduplication, membership checks, and deletion.
- `typed-arrays` exercises numeric buffers, slicing, and indexed access.
- `recursion` exercises recursive function calls.
- `regexp` exercises repeated regular expression matching and capture groups.
- `encoding` exercises UTF-8 encoding and decoding with round-trip validation.
- `url` exercises URL parsing and query parameter mutation.
- `promises` exercises Promise resolution, chaining, aggregation, and async
  continuations.

`categories.json` groups workloads into Startup, Core language, Collections,
Text, Serialization, Web APIs, and Async. Categories appear in the JSON and can
be filtered in the website's benchmark section.

Each workload prints a deterministic integer checksum. The runner checks that
every successful invocation produces the same checksum across all four runtimes.

## Measurement and output

Every sample launches a fresh process. Timing includes process startup, parsing,
execution, console output, and shutdown. These are small end-to-end workloads,
not isolated operation timings or steady-state JIT throughput measurements.
Discarded warmup processes can warm filesystem caches but do not warm the next
process's JIT. Runtime starting order rotates between rounds to reduce ordering
bias. Run on an otherwise idle machine with equivalent optimized runtime builds.

Every default run saves `benchmarks/results/<timestamp>.json` and a matching
HTML report. The UTC timestamp includes milliseconds and is safe in filenames.
Earlier runs are retained. `benchmarks/results.json` and
`benchmarks/results.html` are also refreshed as the latest snapshots for the
website.

JSON reports contain system information, labels, workload hashes, runtime
versions, configuration, checksums, raw millisecond samples, minimum, maximum,
mean, median, and population standard deviation. `andromeda_over_node` is
Andromeda's median divided by Node's median. Values above one mean Andromeda
took longer. `relative_to_node` records the same ratio for every successful
runtime. No startup baseline is subtracted.

Open any generated HTML file directly in a browser to view median timing bars,
runtime versions, comparisons, failures, and expandable statistics and raw
samples. The report is self-contained and needs no server or internet access.
`--output PATH` overrides the timestamped destination and leaves the latest
snapshots alone. The HTML uses the same path with `.json` replaced by `.html`,
or `.html` appended if the output path does not end in `.json`.

## Comparing runs

Record a baseline before editing Nova, rebuild the same release configuration,
and pass the baseline's timestamped path to the next run.

```sh
node benchmarks/run.mjs --samples 15 --warmup 3 --label baseline
node benchmarks/run.mjs --samples 15 --warmup 3 --label optimized --compare benchmarks/results/2026-11-05T13-42-57-616Z.json
```

Replace the example timestamp with the path printed by your baseline run. Use
`--andromeda` to point at the rebuilt executable rather than an older installed
binary. Preserve the baseline executable if you want to alternate both builds in
additional measurements.

The terminal, JSON, and HTML report show per-runtime median changes. Negative
percentages mean less wall time. JSON retains the previous median and baseline
metadata. Comparisons are omitted when a workload hash or checksum changes.
Warnings flag different machines or sample configurations. Absolute executable
paths also record binary hashes to distinguish builds with identical versions.
Small differences can be noise, especially in workloads dominated by startup.

## Performance evolution

Every run also regenerates `benchmarks/history.json` and the self-contained
`benchmarks/history.html`. The latest `benchmarks/results.html` embeds the same
interactive history. It discovers all standard report JSON files recursively
under `benchmarks/results/` and includes the latest snapshot. Copies of the same
measurements are deduplicated and runs are ordered by their recorded timestamps.
Archived HTML files retain the history available when they were generated.

The default overview shows all benchmarks together in compact rows. Each row
plots every visible runtime across the recorded runs, with its latest percentage
change alongside it. All rows share a percentage scale centered on the selected
baseline. Runtime toggles and baseline selection apply to the whole overview.

Click a row or select a workload for a detailed chart. Switch to milliseconds
for absolute medians. Absolute overview rows use independent time scales. Expand
the exact results to see every workload and recorded run. Tooltips include
labels, timestamps, runtime versions, failures, and binary hashes.

Comparison groups separate machines, measurement methods, and sample
configurations. Each workload must match its comparison source hash and checksum
to be plotted. Missing, failed, or changed workloads leave gaps. Normalized
views also leave gaps for added workloads without a baseline. Detailed charts
group by workload version so changed workloads can be inspected separately.
Runtime versions may differ because tracking version changes is the purpose of
the chart. Legacy reports without workload hashes cannot confirm identical
source code. Invalid JSON and diagnostic files with other schemas are skipped
with visible warnings.

Regenerate the history without running any benchmarks.

```sh
node benchmarks/history.mjs
```

To collect reports from another directory and write the generated pages
elsewhere, use the following command. Put custom `--output` reports under the
scanned input directory to keep them in subsequent history generations.

```sh
node benchmarks/history.mjs --input /path/to/reports --output /path/to/site
```

The main website also discovers the saved reports during `deno task sync-data`
or `deno task build`. Its checked-in snapshots keep history available when
building the website without the parent runtime repository.

Run the report-generation regression checks with
`node --test benchmarks/run.test.mjs benchmarks/history.test.mjs`.

## Paired build comparisons

Compare two Andromeda builds using the original workload files and an external
clock. Each baseline and candidate process runs adjacent to its partner, with
build order alternating between rounds. No timing wrappers or extra bindings are
added to the workload.

```sh
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --workloads arithmetic,arrays,strings --samples 31
```

Omit `--workloads` to measure every workload. Use `--workload-directory PATH` to
compare diagnostic workloads without changing the official suite. The candidate
defaults to Andromeda on PATH. Use `--warmup`, `--timeout`, `--label`, and
`--output` as needed. Reports under `benchmarks/diagnostics/` contain raw
samples, checksums, executable hashes for explicit executable paths, workload
hashes, median time changes, and median paired changes. Negative changes mean
less wall time. Errors or mismatched checksums do not receive comparison
percentages. A same-executable comparison is useful as a noise control.

This is preferable to separate full runs when evaluating a small optimization.
Instrumented diagnostics are useful for hypotheses but do not replace
measurements of the original workload. Match build provenance and verify
representative workloads before retaining a change.

Run its regression check with `node --test benchmarks/compare-builds.test.mjs`.

See [the structural investigation](nova-structural-investigation.md) for shared
function bytecode, inline call arguments, allocation measurements, and the next
architectural targets. Its closure diagnostics live in
`benchmarks/structural-workloads/` and have independent checksum checks in
`benchmarks/structural-workloads.test.mjs`.

## Array diagnostics

`array-stages.js` reports in-program times for input construction, sorting,
filtering, mapping, and reduction. It counts comparator calls in a separate
untimed sort. These instrumented regions are not the official benchmark.

```sh
andromeda run benchmarks/array-stages.js
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --workload-directory benchmarks/array-workloads
```

The additional controls cover sorted, reversed, random, duplicate-heavy, and
small inputs. See [the array investigation](array-investigation.md) for measured
improvements, the duplicate-heavy tradeoff, and correctness coverage. Run its
checks with `node --test benchmarks/array-stages.test.mjs`.

## Arithmetic diagnostics

`investigate-arithmetic.mjs` separates fresh-process wall time from an
in-program timed region. It compares equivalent arithmetic variants, empty-loop
controls, Node CommonJS and ESM, Node without environment-proxy startup, and
Node with JIT disabled, alongside Andromeda, Deno, and Bun.

```sh
node benchmarks/investigate-arithmetic.mjs --andromeda "${CARGO_TARGET_DIR:-target}/release/andromeda"
```

Use `--iterations 1000000` for a longer loop, `--samples` and `--warmup` to
control measurements, and `--node`, `--deno`, or `--bun` to select executables.
`--baseline PATH` compares adjacent Andromeda processes in alternating build
order and records execution and process time changes. Both builds must have
working performance clocks. Timed wrappers can change module binding layout, so
confirm speedup claims with `compare-builds.mjs`. Raw samples are saved in
`benchmarks/diagnostics/` and are not mixed into the standard history. The
harness checks checksums and rejects an in-program clock exceeding external wall
time. Use a rebuilt Andromeda with the corrected performance clock.

See [the arithmetic investigation](arithmetic-investigation.md) for the sampled
hotspots, cache fix, rejected experiment, clock defect, and measured results.
The [follow-up investigation](arithmetic-follow-up.md) records the additional
rejected candidates and rebuilt-baseline control results. Run its checksum,
bounds, and baseline-pairing checks with
`node --test benchmarks/investigate-arithmetic.test.mjs`.

Failed launches, timeouts, and checksum mismatches are recorded as errors. The
runner continues with other workloads, writes the report, and exits nonzero if
any runtime or workload failed. Option errors fail before running workloads.
