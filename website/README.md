# Andromeda website

The Fresh and Deno website, documentation, and blog for
[Andromeda](https://tryandromeda.dev). Imported from
[tryandromeda/website](https://github.com/tryandromeda/website) at
`0e00b21d11c356baca3f671a5d5ae473881290ee` without a nested Git repository.

## Development

Use Deno 2 or newer. From the runtime repository root, run the following
commands.

```sh
cd website
deno task dev
```

Open `http://localhost:8000`. The landing page uses a compact, dark, monospace
layout with a feature comparison, WPT results table, and benchmark plot. The
plot compares Andromeda, Node, Deno, and Bun, with category filters, runtime
visibility toggles, and logarithmic or linear scales. Exact statistics,
individual samples, errors, and reproduction commands accompany it. A compact
performance evolution overview shows every benchmark at once, with compact trend
rows and latest changes for each runtime. Baseline selection and runtime toggles
apply to all rows. Click a row for its detailed history, switch to millisecond
views, or expand exact medians for every run. Documentation, search, blog,
installation, and other existing routes are retained.

```sh
deno task build
deno task start
```

## Results data

The homepage renders recorded JSON snapshots, including their runtime versions
and measurement configuration. No synthetic benchmark values or live
compatibility claims are used. WPT metrics come from the project's harness and
are not directly comparable to other runtimes' harnesses.

Refresh the data from the parent runtime repository with the following commands.

```sh
node benchmarks/run.mjs --samples 10 --warmup 2
cd website
deno task sync-data
```

`sync-data` copies `../tests/metrics.json` and `../benchmarks/results.json` into
`static/data/`. It also discovers all standard JSON reports recursively under
`../benchmarks/results/`, deduplicates the latest snapshot, and writes
`static/data/benchmark-history.json`. It copies the shared history client to
`static/data/benchmark-history.mjs`. The build task runs this automatically.
Missing source files leave the checked-in snapshots intact, so the website can
still build on its own.

History comparisons keep different machines and measurement configurations in
separate groups. Individual workloads must match their baseline hash and
checksum, so changed or failed results remain gaps without hiding other
benchmarks. Detailed charts can inspect changed workload versions separately.
Incompatible diagnostic files are listed as skipped. Runtime version changes
remain visible within a group. The benchmark runner uses Andromeda, Deno, and
Bun from `PATH` unless `--andromeda`, `--deno`, or `--bun` is supplied. Only
rerunning the benchmark runner performs measurements.

The homepage is in `routes/index.tsx`, shared visual styling is in
`static/site.css`, and the benchmark chart is in `islands/BenchmarkResults.tsx`.
`components/BenchmarkHistory.tsx` loads the shared, dependency-free history view
from the synchronized snapshot. Its source is `../benchmarks/history-view.mjs`.
Existing Tailwind styles remain available to the documentation and other routes.

## Documentation content

- API documentation lives in `static/content/docs/api/`.
- Examples live in `static/content/docs/examples/`.
- Guides live in `static/content/docs/`.
- Posts live in `static/content/blog/`.
