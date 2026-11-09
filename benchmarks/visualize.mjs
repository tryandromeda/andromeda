import { renderHistory } from "./history-view.mjs";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[character]);
}

function milliseconds(value) {
  return Number.isFinite(value) ? `${value.toFixed(2)} ms` : "Unavailable";
}

export function renderReport(report, history) {
  const runtimeNames = Object.keys(report.runtimes);
  const runtimeLabels = {
    node: "Node",
    andromeda: "Andromeda",
    deno: "Deno",
    bun: "Bun",
  };
  const failures =
    report.benchmarks.filter((benchmark) =>
      runtimeNames.some((name) => benchmark.results[name].error)
    ).length;
  const cards = report.benchmarks.map((benchmark) => {
    const maximum = Math.max(
      0,
      ...runtimeNames.map((name) => benchmark.results[name].median_ms ?? 0),
    );
    const bars = runtimeNames.map((name) => {
      const result = benchmark.results[name];
      if (result.error) {
        return `<div class="error"><strong>${
          runtimeLabels[name]
        } failed</strong><pre>${escapeHtml(result.error)}</pre></div>`;
      }
      const width = maximum > 0 ? result.median_ms / maximum * 100 : 0;
      return `<div class="bar-row">
        <div class="bar-label"><span>${runtimeLabels[name]}</span><strong>${
        milliseconds(result.median_ms)
      }</strong></div>
        <div class="track"><div class="bar ${name}" style="width: ${width}%"></div></div>
      </div>`;
    }).join("");
    const ratio = benchmark.andromeda_over_node;
    const comparison = Number.isFinite(ratio) && ratio > 0
      ? ratio >= 1
        ? `Andromeda takes ${ratio.toFixed(2)}× Node's time`
        : `Node takes ${(1 / ratio).toFixed(2)}× Andromeda's time`
      : "Comparison unavailable";
    const rows = runtimeNames.map((name) => {
      const result = benchmark.results[name];
      if (result.error) return "";
      return `<tr><th scope="row">${runtimeLabels[name]}</th>
        <td>${milliseconds(result.min_ms)}</td><td>${
        milliseconds(result.mean_ms)
      }</td>
        <td>${milliseconds(result.max_ms)}</td><td>${
        milliseconds(result.standard_deviation_ms)
      }</td></tr>`;
    }).join("");
    const samples = runtimeNames.map((name) => {
      const result = benchmark.results[name];
      if (result.error) return "";
      return `<p><strong>${runtimeLabels[name]}</strong> ${
        result.samples_ms.map(milliseconds).join(", ")
      }</p>`;
    }).join("");
    return `<article class="card">
      <h2>${escapeHtml(benchmark.name)}</h2><p class="comparison">${
      escapeHtml(benchmark.category ?? "Other")
    } · ${comparison}</p>
      ${bars}
      <details><summary>Statistics and samples</summary>
        <div class="table-scroll"><table><thead><tr><th scope="col">Runtime</th><th scope="col">Min</th><th scope="col">Mean</th><th scope="col">Max</th><th scope="col">Std dev</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
        <div class="samples">${samples}</div>
        <p>Checksum <code>${
      escapeHtml(benchmark.checksum ?? "Unavailable")
    }</code></p>
      </details>
    </article>`;
  }).join("\n");
  const versions = runtimeNames.map((name) => {
    const runtime = report.runtimes[name];
    return `<div><dt>${runtimeLabels[name]}</dt><dd>${
      escapeHtml(runtime.version ?? runtime.error)
    }</dd></div>`;
  }).join("");

  const changes = report.comparison
    ? `<section aria-label="Comparison with previous run">
    <h2>Change from ${
      escapeHtml(report.comparison.label || report.comparison.generated_at)
    }</h2>
    <p class="muted">Median wall time change. Negative is faster. Small changes can be measurement noise.</p>
    ${
      report.comparison.warnings.map((warning) =>
        `<p class="error">${escapeHtml(warning)}</p>`
      ).join("")
    }
    <div class="table-scroll"><table><thead><tr><th>Workload</th>${
      runtimeNames.map((name) => `<th>${runtimeLabels[name]}</th>`).join("")
    }</tr></thead>
    <tbody>${
      report.benchmarks.map((benchmark) =>
        `<tr><th>${escapeHtml(benchmark.name)}</th>${
          runtimeNames.map((name) => {
            const change = benchmark.comparison?.[name]?.change_percent;
            const baseline = benchmark.comparison?.[name]?.previous_median_ms;
            return `<td title="Previous median ${milliseconds(baseline)}">${
              Number.isFinite(change)
                ? `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`
                : "N/A"
            }</td>`;
          }).join("")
        }</tr>`
      ).join("")
    }</tbody></table></div>
  </section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>JavaScript runtime benchmarks</title>
<style>
  :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #0e111b; color: #e9edf7; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 48px 24px; }
  main { max-width: 1100px; margin: auto; }
  h1 { font-size: clamp(2rem, 5vw, 3.2rem); letter-spacing: -.045em; margin: 8px 0 16px; }
  h2 { font-size: 1.25rem; margin: 0; }
  p { line-height: 1.6; }
  .eyebrow { color: #b7a5ff; text-transform: uppercase; letter-spacing: .14em; font-size: .75rem; font-weight: 700; }
  .muted, dt, .comparison { color: #aab5cd; }
  .metadata { display: flex; flex-wrap: wrap; gap: 20px 40px; margin: 28px 0; }
  .metadata div { min-width: 120px; max-width: 100%; }
  dt { font-size: .8rem; margin-bottom: 6px; }
  dd { margin: 0; overflow-wrap: anywhere; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); gap: 20px; }
  .card { background: #171c2b; border: 1px solid #2b344c; border-radius: 16px; padding: 24px; min-width: 0; }
  .comparison { font-size: .9rem; margin: 8px 0 24px; }
  .bar-row { margin: 18px 0; }
  .bar-label { display: flex; justify-content: space-between; gap: 12px; font-size: .9rem; margin-bottom: 8px; }
  .track { background: #252d42; border-radius: 5px; height: 12px; overflow: hidden; }
  .bar { height: 100%; border-radius: 5px; }
  .node { background: #68d6ab; }
  .andromeda { background: #af95ff; }
  .deno { background: #71b9f5; }
  .bun { background: #e9b582; }
  details { margin-top: 24px; border-top: 1px solid #2b344c; padding-top: 16px; font-size: .8rem; }
  summary { cursor: pointer; color: #bdc8e0; }
  .table-scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; white-space: nowrap; }
  th, td { padding: 8px; text-align: left; border-bottom: 1px solid #2b344c; }
  .samples { color: #aab5cd; overflow-wrap: anywhere; }
  .error { background: #3a202b; color: #ffc1cd; padding: 12px; border-radius: 8px; margin: 12px 0; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: .8rem; }
  footer { margin-top: 28px; font-size: .85rem; color: #aab5cd; }
</style>
</head>
<body><main>
<header>
  <div class="eyebrow">Runtime benchmark report</div>
  <h1>Andromeda / Node / Deno / Bun</h1>
  <p class="muted">Fresh processes. Identical workloads. Lower median time is better.</p>
  ${report.label ? `<p>${escapeHtml(report.label)}</p>` : ""}
  <dl class="metadata">
    ${versions}
    <div><dt>Measured samples per runtime</dt><dd>${
    escapeHtml(report.configuration.samples)
  }</dd></div>
    <div><dt>Discarded warmup processes</dt><dd>${
    escapeHtml(report.configuration.warmup)
  }</dd></div>
    <div><dt>Workloads with failures</dt><dd>${failures} / ${report.benchmarks.length}</dd></div>
  </dl>
</header>
${
    history
      ? `<section aria-label="Performance evolution"><h2>Performance evolution</h2>${
        renderHistory(history)
      }</section>`
      : ""
  }
${changes}
<section class="grid" aria-label="Benchmark comparisons">${cards}</section>
<footer>
  <p>${
    escapeHtml(report.measurement)
  }. Bars are scaled independently within each workload. Standard deviation describes the population of measured samples. Expand each card for raw samples.</p>
  <p>${escapeHtml(report.system.cpu)} · ${
    escapeHtml(report.system.platform)
  } / ${escapeHtml(report.system.architecture)}<br>
  Generated ${escapeHtml(report.generated_at)}</p>
</footer>
</main></body>
</html>\n`;
}
