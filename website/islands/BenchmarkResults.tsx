import { useState } from "preact/hooks";
import { type BenchmarkReport, formatTime } from "../utils/results.ts";

const runtimes = [
  { name: "andromeda", label: "Andromeda", color: "#e7bc62" },
  { name: "node", label: "Node", color: "#67c8b2" },
  { name: "deno", label: "Deno", color: "#88b6e8" },
  { name: "bun", label: "Bun", color: "#d3a4c9" },
];

export default function BenchmarkResults(
  { report }: { report: BenchmarkReport },
) {
  const [visible, setVisible] = useState(
    runtimes.map((runtime) => runtime.name),
  );
  const [logarithmic, setLogarithmic] = useState(true);
  const [category, setCategory] = useState("All");
  const categories = [
    ...new Set(
      report.benchmarks.map((benchmark) => benchmark.category ?? "Other"),
    ),
  ].sort();
  const benchmarks = report.benchmarks.filter((benchmark) =>
    category === "All" || (benchmark.category ?? "Other") === category
  );
  const measurements = benchmarks.flatMap((benchmark) =>
    runtimes.filter((runtime) => visible.includes(runtime.name)).flatMap(
      (runtime) => {
        const result = benchmark.results[runtime.name];
        return result && !result.error
          ? [result.min_ms, result.median_ms, result.max_ms].filter((
            value,
          ): value is number =>
            typeof value === "number" && Number.isFinite(value) && value > 0
          )
          : [];
      },
    )
  );
  const minimum = measurements.length ? Math.min(...measurements) : 1;
  const maximum = measurements.length ? Math.max(...measurements) : 10;
  const lower = logarithmic
    ? 10 ** (Math.floor(Math.log10(minimum) * 2) / 2)
    : 0;
  const upper = logarithmic
    ? Math.max(lower * 10, 10 ** (Math.ceil(Math.log10(maximum) * 2) / 2))
    : Math.max(1, maximum * 1.1);
  const chartLeft = 192;
  const chartRight = 814;
  const position = (value: number) => {
    const fraction = logarithmic
      ? (Math.log10(value) - Math.log10(lower)) /
        (Math.log10(upper) - Math.log10(lower))
      : (value - lower) / (upper - lower);
    return chartLeft +
      Math.max(0, Math.min(1, fraction)) * (chartRight - chartLeft);
  };
  const ticks = Array.from(
    { length: 6 },
    (_, index) =>
      logarithmic ? lower * (upper / lower) ** (index / 5) : upper * index / 5,
  );
  const rowHeight = 26;
  const height = 74 + benchmarks.length * rowHeight;

  function toggle(name: string) {
    setVisible((current) =>
      current.includes(name)
        ? current.filter((item) => item !== name)
        : [...current, name]
    );
  }

  return (
    <>
      <div class="section-heading">
        <h2 id="benchmarks">Benchmarks</h2>
        <a href="/data/benchmarks.json">Raw JSON ↗</a>
      </div>
      <p class="section-note">
        Median fresh-process wall time in milliseconds. Lower is better.
      </p>
      <div class="chart-toolbar">
        <div class="chart-legend" role="group" aria-label="Visible runtimes">
          {runtimes.map((runtime) => (
            <button
              type="button"
              key={runtime.name}
              aria-pressed={visible.includes(runtime.name)}
              onClick={() => toggle(runtime.name)}
            >
              <span class="legend-dot" style={{ background: runtime.color }} />
              {runtime.label}
            </button>
          ))}
        </div>
        <div class="chart-controls">
          <label>
            Category{" "}
            <select
              aria-label="Benchmark category"
              value={category}
              onChange={(event) => setCategory(event.currentTarget.value)}
            >
              <option value="All">All categories</option>
              {categories.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Scale{" "}
            <select
              aria-label="Chart scale"
              value={logarithmic ? "log" : "linear"}
              onChange={(event) =>
                setLogarithmic(event.currentTarget.value === "log")}
            >
              <option value="log">Logarithmic</option>
              <option value="linear">Linear</option>
            </select>
          </label>
        </div>
      </div>
      <div class="benchmark-chart table-scroll">
        <svg
          viewBox={`0 0 860 ${height}`}
          role="img"
          aria-labelledby="benchmark-chart-title benchmark-chart-description"
        >
          <title id="benchmark-chart-title">
            Andromeda, Node, Deno, and Bun benchmark timings
          </title>
          <desc id="benchmark-chart-description">
            Each dot is a median. Lines show minimum to maximum. All workloads
            share one scale. Exact results follow in the table.
          </desc>
          {benchmarks.map((benchmark, index) => (
            <g key={benchmark.name}>
              <rect
                x="0"
                y={42 + index * rowHeight}
                width="860"
                height={rowHeight}
                fill={index % 2 === 0 ? "#151515" : "#101010"}
              />
              <text
                x="176"
                y={46 + rowHeight / 2 + index * rowHeight}
                text-anchor="end"
                class="chart-name"
              >
                {benchmark.name}
              </text>
            </g>
          ))}
          {ticks.map((value, index) => {
            const horizontal = position(value);
            return (
              <g key={index}>
                <line
                  x1={horizontal}
                  x2={horizontal}
                  y1="34"
                  y2={height - 24}
                  stroke="#303030"
                />
                <text
                  x={horizontal}
                  y="20"
                  text-anchor="middle"
                  class="chart-tick"
                >
                  {value < 1 ? value.toPrecision(2) : value.toFixed(1)} ms
                </text>
              </g>
            );
          })}
          {benchmarks.map((benchmark, index) =>
            runtimes.map((runtime, runtimeIndex) => {
              if (!visible.includes(runtime.name)) return null;
              const result = benchmark.results[runtime.name];
              const vertical = 42 + index * rowHeight + rowHeight / 2 +
                (runtimeIndex - 1.5) * 2;
              if (
                !result || result.error || !result.median_ms ||
                result.median_ms <= 0
              ) {
                return (
                  <text
                    key={`${benchmark.name}-${runtime.name}`}
                    x={chartLeft + 8 + runtimeIndex * 14}
                    y={42 + index * rowHeight + rowHeight / 2 + 4}
                    fill={runtime.color}
                    class="chart-tick"
                  >
                    <title>
                      {runtime.label}{" "}
                      unavailable. See the data table for details.
                    </title>
                    ×
                  </text>
                );
              }
              const horizontal = position(result.median_ms);
              const labelOnLeft = horizontal > chartRight - 70;
              return (
                <g
                  key={`${benchmark.name}-${runtime.name}`}
                  fill={runtime.color}
                >
                  <title>
                    {runtime.label}: {formatTime(result.median_ms)}, min{" "}
                    {formatTime(result.min_ms)}, max {formatTime(result.max_ms)}
                  </title>
                  <line
                    x1={position(result.min_ms ?? result.median_ms)}
                    x2={position(result.max_ms ?? result.median_ms)}
                    y1={vertical}
                    y2={vertical}
                    stroke={runtime.color}
                    stroke-width="1.5"
                  />
                  <circle cx={horizontal} cy={vertical} r="3" />
                  <text
                    x={horizontal + (labelOnLeft ? -6 : 6)}
                    y={42 + index * rowHeight + rowHeight / 2 +
                      (runtimeIndex % 2 === 0 ? -5 : 10)}
                    text-anchor={labelOnLeft ? "end" : "start"}
                    font-size="9"
                    stroke="#111111"
                    stroke-width="2.5"
                    paint-order="stroke"
                  >
                    {runtime.label}
                  </text>
                </g>
              );
            })
          )}
          <text x="503" y={height - 5} text-anchor="middle" class="chart-tick">
            ← faster · median with min/max range
          </text>
        </svg>
      </div>
      <div class="table-scroll">
        <table class="results-table benchmark-table">
          <caption class="sr-only">Exact benchmark results</caption>
          <thead>
            <tr>
              <th scope="col">Workload</th>
              {runtimes.map((runtime) => (
                <th key={runtime.name} scope="col">{runtime.label}</th>
              ))}
              <th scope="col">
                <abbr title="Andromeda median divided by Node median">
                  A / N
                </abbr>
              </th>
              <th scope="col">Data</th>
            </tr>
          </thead>
          <tbody>
            {benchmarks.map((benchmark) => {
              const ratio = benchmark.andromeda_over_node;
              return (
                <tr key={benchmark.name}>
                  <th scope="row" title={benchmark.category ?? "Other"}>
                    {benchmark.name}
                  </th>
                  {runtimes.map((runtime) => (
                    <td
                      key={runtime.name}
                      style={{ color: runtime.color }}
                    >
                      {formatTime(benchmark.results[runtime.name]?.median_ms)}
                    </td>
                  ))}
                  <td>
                    {ratio !== undefined && Number.isFinite(ratio)
                      ? `${ratio.toFixed(2)}×`
                      : "N/A"}
                  </td>
                  <td>
                    <details>
                      <summary
                        aria-label={`Statistics and samples for ${benchmark.name}`}
                      >
                        View
                      </summary>
                      <div class="sample-details">
                        {runtimes.map((runtime) => {
                          const result = benchmark.results[runtime.name];
                          return (
                            <div key={runtime.name}>
                              <strong>{runtime.label}</strong>
                              {result?.error
                                ? <pre class="status-fail">{result.error}</pre>
                                : (
                                  <>
                                    <p>
                                      Min {formatTime(result?.min_ms)} · max
                                      {" "}
                                      {formatTime(result?.max_ms)}
                                      <br />
                                      Mean {formatTime(result?.mean_ms)}{" "}
                                      · std dev {formatTime(
                                        result?.standard_deviation_ms,
                                      )}
                                    </p>
                                    <p>
                                      Samples:{" "}
                                      {result?.samples_ms?.map(formatTime).join(
                                        ", ",
                                      ) ?? "Unavailable"}
                                    </p>
                                  </>
                                )}
                            </div>
                          );
                        })}
                        <p>Checksum {benchmark.checksum ?? "unavailable"}</p>
                      </div>
                    </details>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div class="benchmark-environment">
        <p>
          {runtimes.map((runtime) =>
            `${runtime.label}: ${
              report.runtimes[runtime.name]?.version ?? "unavailable"
            }`
          ).join(" · ")}
        </p>
        <p>
          {report.configuration.samples} measured sample(s) ·{" "}
          {report.configuration.warmup} discarded warmup process(es) ·{" "}
          {report.configuration.timeout_ms} ms timeout
        </p>
        <p>
          {report.system.cpu} · {report.system.platform} /{" "}
          {report.system.architecture}
        </p>
        <p>Recorded {report.generated_at}</p>
      </div>
      <p class="section-note">
        {report.measurement}. Warmup processes do not warm the next process's
        JIT. Ratios above 1 mean Andromeda took longer. This is a recorded run,
        not a live ranking or an isolated engine throughput test.
      </p>
      <details class="reproduce">
        <summary>Reproduce these benchmarks</summary>
        <pre><code>{`node benchmarks/run.mjs --samples 10 --warmup 2\ncd website && deno task sync-data`}</code></pre>
      </details>
    </>
  );
}
