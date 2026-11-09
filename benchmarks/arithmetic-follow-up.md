# Arithmetic follow-up

## Outcome

No additional production VM shortcut was retained. The earlier property-cache
and performance-clock fixes remain in place. Decoder inlining, integer
comparison specialization, and an integer-only `Math.imul` path were
investigated, measured, and removed because the complete release results were
not convincing enough.

The useful retained changes are stronger paired-build tooling and additional
`Math.imul` conformance coverage. The final rebuilt baseline passed all 14
standard workloads with matching checksums.

## Screening experiments

A temporary native Nova executable measured module evaluation with Rust's
`Instant`, using a fresh agent and realm per sample. Root parsing and runtime
initialization were outside the measured region. The build used release
optimization, debug level 1, and no LTO. It was a quick screening tool, not a
replacement for the production Andromeda build.

Seventeen measured pairs alternated old/new order, following two discarded
pairs. JavaScript assertions checked each workload's checksum.

- Forcing instruction-decoder inlining left the original arithmetic loop
  essentially unchanged. The annotation was removed.
- A guarded integer `<` comparison avoided VM rooting and generic coercion. It
  improved the empty-loop control by about 15% and several other controls by 7%
  to 12%, but only improved the original by about 1% in that screen.
- Combining that comparison path with integer-only `Math.imul` processing
  improved the screened original by about 5%.
- Forcing the comparison handler out of line lost much of the screened gain.
  That annotation was also removed.

All primitive shortcuts retained the original fallback for other input types.
Tests covered safe-integer boundaries, negative zero, NaN, infinities, strings,
BigInts, object coercion order, wrapping multiplication, and exceptions. Correct
results alone were not sufficient grounds to retain the shortcuts.

## Release results did not match the screen

The production release profile uses LTO. The combined candidate improved the
instrumented original by about 7% at 100,000 iterations, but the separate full
standard runs showed essentially no arithmetic improvement.

Alternating the actual unmodified files gave the following results.

| Combined candidate               | Baseline process median | Candidate process median | Change |
| -------------------------------- | ----------------------: | -----------------------: | -----: |
| Arithmetic, 100,000 iterations   |               74.307 ms |                71.426 ms |  -3.9% |
| Arithmetic, 1,000,000 iterations |              562.296 ms |               527.910 ms |  -6.1% |
| Arrays                           |              111.051 ms |               120.562 ms |  +8.6% |
| Strings                          |               26.270 ms |                26.837 ms |  +2.2% |

The arithmetic case used 41 measured pairs. The other cases used 21. All had
three discarded pairs. Only the longer arithmetic control changed the iteration
count. The standard arithmetic, arrays, and strings files were not wrapped or
modified.

That tradeoff was not acceptable. The comparison shortcut was removed, leaving
only the `Math.imul` experiment. It did not show a dependable improvement in the
untouched original, while arrays still measured slower. It was removed too.

## The rebuilt control is an important limitation

After restoring all three experimental VM source files, a fresh release build
still differed from the preserved executable. An alternating comparison recorded
about 3% slower arithmetic and 6% slower arrays even with no new VM shortcut.

A later repeat with the retained paired-build tool measured the following
values.

| Control                                                 | Median time change | Median paired change |
| ------------------------------------------------------- | -----------------: | -------------------: |
| Same executable against itself, arithmetic              |              -0.8% |                -0.7% |
| Same executable against itself, arrays                  |              -2.1% |                -0.1% |
| Same executable against itself, strings                 |              -1.2% |                +0.4% |
| Rebuilt baseline against preserved baseline, arithmetic |              +4.3% |                +3.9% |
| Rebuilt baseline against preserved baseline, arrays     |              +5.2% |                +4.9% |
| Rebuilt baseline against preserved baseline, strings    |              +3.1% |                +1.7% |

The restored production logic was the same, but the binaries were not identical.
Disassembly also showed different VM handler sizes. This is a build-provenance
and code-generation control problem, not proof of a compiler or cache bug. The
older executable predates some test-only source additions, and not every
historical build input has been reconstructed. The array difference cannot be
confidently attributed to the numeric shortcuts alone.

The next experiment needs fully recorded source snapshots, compiler and linker
settings, dependency locks, build configuration, and a reproducible clean
baseline before further small optimizer changes can be judged reliably.

## Measurement improvements

`compare-builds.mjs` measures the original workload files without adding clocks,
locals, wrappers, or console formatting. It alternates adjacent baseline and
candidate processes, checks checksums, records executable and workload hashes,
and saves the raw samples. It reports both the percentage change in medians and
the median of the per-pair changes. Mismatches produce an error instead of a
speedup number.

```sh
node benchmarks/compare-builds.mjs --baseline /path/to/before --candidate /path/to/after --workloads arithmetic,arrays,strings --samples 31
```

`investigate-arithmetic.mjs` now also accepts `--baseline`. It alternates
adjacent Andromeda builds while retaining the other runtime controls. Its timed
wrappers can affect module binding layout, so those diagnostic results must be
confirmed with the unmodified files.

## Saved measurements

All diagnostic files are under the ignored `benchmarks/diagnostics/` directory.

- Screening original and numeric-path results use `dispatch-inline-decode-`,
  `dispatch-integer-less-than-`, and `dispatch-combined-integer-paths-`
  prefixes.
- Combined production diagnostics use `arithmetic-2026-11-05T17-23-07-555Z.json`
  and `arithmetic-2026-11-05T17-25-24-902Z.json`.
- Unmodified combined-candidate measurements are in
  `integer-paths-bare-paired-2026-11-05T17-28-07-456Z.json`.
- The rejected multiplication-only measurements are in
  `integer-paths-bare-paired-imul-only-2026-11-05T17-42-05-827Z.json`.
- The first rebuilt-baseline control is in
  `integer-paths-bare-paired-rebuilt-baseline-2026-11-05T17-51-18-936Z.json`.
- Same-executable and rebuilt-baseline repeat controls are in
  `paired-builds-2026-11-05T18-00-44-419Z.json` and
  `paired-builds-2026-11-05T18-00-55-007Z.json`.

The standard full-suite reports are retained under `benchmarks/results/`.

- Preserved baseline run uses `2026-11-05T17-14-28-560Z`.
- Rejected combined candidate uses `2026-11-05T17-24-47-161Z`.
- Restored production baseline uses `2026-11-05T18-02-56-171Z`.

These historical records include experimental candidates. They are not all
retained optimizations or release versions.
