export function groupHistory(history, workload) {
  const groups = new Map();
  for (const run of history.runs) {
    const benchmark = run.benchmarks.find((entry) => entry.name === workload);
    if (workload && !benchmark) continue;
    const key = JSON.stringify([
      run.measurement,
      run.system.platform,
      run.system.architecture,
      run.system.cpu,
      run.configuration.samples,
      run.configuration.warmup,
      run.configuration.timeout_ms,
      ...(workload
        ? [benchmark.workload_sha256 ?? "unversioned", benchmark.checksum]
        : []),
    ]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  return [...groups].map(([key, runs]) => ({ key, runs }));
}

export function historyValue(run, workload, runtime, reference) {
  const benchmark = run.benchmarks.find((entry) => entry.name === workload);
  const initial = reference?.benchmarks.find((entry) =>
    entry.name === workload
  );
  if (
    !benchmark || (initial && (
      benchmark.workload_sha256 !== initial.workload_sha256 ||
      benchmark.checksum !== initial.checksum
    ))
  ) return null;
  const result = benchmark.results[runtime];
  return result && !result.error && Number.isFinite(result.median_ms) &&
      result.median_ms > 0
    ? result.median_ms
    : null;
}

export function mountHistory(
  container,
  history,
  groupRuns,
  readValue = historyValue,
) {
  const escape = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
  const date = (value) =>
    new Date(value).toISOString().replace("T", " ").slice(0, 19);
  const milliseconds = (value) =>
    Number.isFinite(value) ? `${value.toFixed(2)} ms` : "N/A";
  const percentage = (value) =>
    Number.isFinite(value)
      ? `${value > 0 ? "+" : ""}${value.toFixed(1)}%`
      : "N/A";
  const runtimes = {
    andromeda: { label: "Andromeda", color: "#e7bc62" },
    node: { label: "Node", color: "#67c8b2" },
    deno: { label: "Deno", color: "#88b6e8" },
    bun: { label: "Bun", color: "#d3a4c9" },
  };
  const allNames = [
    ...new Set(history.runs.flatMap((run) => Object.keys(run.runtimes))),
  ];
  const visible = new Set(allNames);
  container.classList.add("performance-history");
  container.innerHTML = `<style>
    .performance-history { font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; color: #c4c4bf; margin: 12px 0 24px; }
    .performance-history * { box-sizing: border-box; }
    .performance-history .history-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
    .performance-history label { display: flex; align-items: center; gap: 7px; color: #aaa9a2; }
    .performance-history select, .performance-history button { border: 1px solid #30302d; background: #151515; color: #c4c4bf; font: inherit; padding: 4px 7px; border-radius: 2px; max-width: 100%; }
    .performance-history select[data-history-baseline] { max-width: 330px; }
    .performance-history .history-context { flex-basis: 100%; }
    .performance-history .history-context select { max-width: min(100%, 520px); min-width: 0; }
    .performance-history .history-legend { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
    .performance-history button { cursor: pointer; }
    .performance-history button[aria-pressed="false"] { opacity: .45; }
    .performance-history .history-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; }
    .performance-history .history-chart { border: 1px solid #30302d; background: #101010; overflow-x: auto; }
    .performance-history svg { display: block; width: 100%; min-width: 560px; }
    .performance-history svg text { fill: #aaa9a2; font: 10px ui-monospace, SFMono-Regular, Consolas, monospace; }
    .performance-history .history-overview svg { min-width: 820px; }
    .performance-history .history-overview-row { cursor: pointer; outline: none; }
    .performance-history .history-overview-row:hover .history-row-background,
    .performance-history .history-overview-row:focus .history-row-background { fill: #242420; }
    .performance-history .history-overview-row .history-workload-name { fill: #c4c4bf; font-size: 11px; }
    .performance-history .history-note { color: #91918b; margin: 8px 0; overflow-wrap: anywhere; }
    .performance-history details { margin-top: 10px; border: 0; padding: 0; }
    .performance-history summary { cursor: pointer; color: #aaa9a2; }
    .performance-history .history-table-scroll { overflow-x: auto; max-height: 280px; }
    .performance-history table { border-collapse: collapse; width: 100%; font: inherit; white-space: nowrap; margin: 8px 0; }
    .performance-history th, .performance-history td { padding: 4px 8px; border-bottom: 1px solid #262623; text-align: right; font-weight: 400; vertical-align: top; }
    .performance-history th:first-child { text-align: left; padding-left: 0; }
    .performance-history thead th { color: #91918b; font-size: 11px; }
    .performance-history .history-baseline { background: #1c1b16; }
    .performance-history .history-run-label { max-width: 280px; display: block; overflow: hidden; text-overflow: ellipsis; }
    .performance-history .history-change { color: #91918b; font-size: 11px; }
    .performance-history .history-warnings { color: #cbb57e; }
    @media (max-width: 640px) { .performance-history label { flex-wrap: wrap; } .performance-history .history-context select { width: 100%; } }
  </style>
  <div class="history-controls">
    <label>Workload <select aria-label="Evolution workload" data-history-workload></select></label>
    <label>View <select aria-label="Evolution view" data-history-mode><option value="relative">Baseline = 100</option><option value="absolute">Milliseconds</option></select></label>
    <label>Baseline <select aria-label="Evolution baseline" data-history-baseline></select></label>
    <label class="history-context">Comparable runs <select aria-label="Evolution comparison group" data-history-group></select></label>
  </div>
  <div class="history-legend" role="group" aria-label="Evolution runtimes"></div>
  <div class="history-chart"></div>
  <p class="history-note" role="status" data-history-summary></p>
  <p class="history-note" data-history-plot-note></p>
  <details><summary data-history-run-count></summary><div class="history-table-scroll"></div></details>
  <p class="history-note history-warnings" data-history-warnings></p>`;
  if (!history.runs.length) {
    container.replaceChildren(
      document.createTextNode("No recorded benchmark runs yet."),
    );
    return;
  }
  const workloadSelect = container.querySelector("[data-history-workload]");
  const groupSelect = container.querySelector("[data-history-group]");
  const baselineSelect = container.querySelector("[data-history-baseline]");
  const modeSelect = container.querySelector("[data-history-mode]");
  const workloadNames = [
    ...new Set(
      history.runs.flatMap((run) =>
        run.benchmarks.map((benchmark) => benchmark.name)
      ),
    ),
  ].sort();
  workloadSelect.add(new Option("All benchmarks", ""));
  for (const name of workloadNames) workloadSelect.add(new Option(name, name));
  workloadSelect.value = "";
  let groups = [];
  let runs = [];
  const optionsFor = (select, options) => {
    select.replaceChildren(
      ...options.map(([label, value]) => new Option(label, value)),
    );
  };
  const resultFor = (run, name, workload = workloadSelect.value, reference) => {
    const comparableReference = reference &&
        !reference.benchmarks.some((entry) => entry.name === workload)
      ? runs.find((entry) =>
        entry.benchmarks.some((benchmark) => benchmark.name === workload)
      )
      : reference;
    return readValue(run, workload, name, comparableReference);
  };
  function drawOverview(workloads, baseline, shown, relative, seriesFor) {
    const rows = workloads.map((workload) => ({
      workload,
      series: seriesFor(workload),
    }));
    const deviations = rows.flatMap((row) =>
      row.series.flatMap((series) =>
        series.points.flatMap((point) =>
          point.value === null ? [] : [Math.abs(point.value - 100)]
        )
      )
    );
    const extent = Math.max(5, ...deviations) * 1.1;
    const rowHeight = 64;
    const height = 74 + rows.length * rowHeight;
    const chartLeft = 174;
    const chartRight = 820 - shown.length * 76 - 24;
    const horizontal = (index) =>
      runs.length === 1
        ? (chartLeft + chartRight) / 2
        : chartLeft + index / (runs.length - 1) * (chartRight - chartLeft);
    const columnPosition = (index) => chartRight + 24 + index * 76 + 38;
    let svg =
      `<svg viewBox="0 0 860 ${height}" role="group" aria-label="Performance evolution of all benchmarks"><title>All benchmark trends and latest results</title><text x="10" y="18">Workload</text><text x="${
        (chartLeft + chartRight) / 2
      }" y="18" text-anchor="middle">${
        relative
          ? `Baseline = 100 · ±${extent.toFixed(1)}%`
          : "Median time · scale per row"
      }</text>`;
    shown.forEach((name, index) => {
      const runtime = runtimes[name] ?? { label: name, color: "#bbb" };
      svg += `<text x="${
        columnPosition(index)
      }" y="18" text-anchor="middle" style="fill:${runtime.color}">${
        escape(runtime.label)
      }</text>`;
    });
    rows.forEach(({ workload, series }, rowIndex) => {
      const top = 42 + rowIndex * rowHeight;
      const center = top + rowHeight / 2;
      const maximum = Math.max(
        1,
        ...series.flatMap((entry) =>
          entry.points.flatMap((point) =>
            point.value === null ? [] : [point.value]
          )
        ),
      );
      const vertical = (value) =>
        relative
          ? center - (value - 100) / extent * (rowHeight / 2 - 4)
          : top + rowHeight - 5 - value / maximum * (rowHeight - 10);
      svg += `<g class="history-overview-row" data-history-detail="${
        escape(workload)
      }" tabindex="0" role="button" aria-label="Inspect ${
        escape(workload)
      } history"><rect class="history-row-background" x="0" y="${top}" width="860" height="${rowHeight}" fill="${
        rowIndex % 2 ? "#101010" : "#151515"
      }"/><text class="history-workload-name" x="10" y="${center + 4}">${
        escape(workload)
      }</text><line x1="${chartLeft}" x2="${chartRight}" y1="${
        relative ? center : top + rowHeight - 5
      }" y2="${
        relative ? center : top + rowHeight - 5
      }" stroke="#34342e" stroke-dasharray="3 3"/>`;
      series.forEach(({ name, points }, runtimeIndex) => {
        const runtime = runtimes[name] ?? { label: name, color: "#bbb" };
        let path = "";
        let connected = false;
        for (const point of points) {
          if (point.value === null) {
            connected = false;
            continue;
          }
          path += `${connected ? "L" : "M"}${horizontal(point.index)},${
            vertical(point.value)
          } `;
          connected = true;
        }
        svg += `<path data-history-series="${
          escape(name)
        }" d="${path}" fill="none" stroke="${runtime.color}" stroke-width="1.5"/>`;
        for (const point of points) {
          if (point.value === null) continue;
          svg += `<circle cx="${horizontal(point.index)}" cy="${
            vertical(point.value)
          }" r="2.5" fill="${runtime.color}"><title>${escape(workload)} · ${
            escape(runtime.label)
          } · ${date(point.run.generated_at)} UTC · ${
            escape(point.run.label || "Unlabelled run")
          } · ${milliseconds(point.median)}</title></circle>`;
        }
        const latest = points.at(-1);
        const initial = resultFor(baseline, name, workload);
        const change = latest.median && initial
          ? (latest.median / initial - 1) * 100
          : null;
        const title = `${runtime.label} · latest ${
          milliseconds(latest.median)
        } · baseline ${
          milliseconds(initial)
        } · missing, failed, or changed workloads show N/A`;
        svg += `<text x="${columnPosition(runtimeIndex)}" y="${
          center + 4
        }" text-anchor="middle" style="fill:${runtime.color}"><title>${
          escape(title)
        }</title>${
          relative ? percentage(change) : milliseconds(latest.median)
        }</text>`;
      });
      svg += "</g>";
    });
    runs.forEach((run, index) => {
      if (
        index % Math.max(1, Math.ceil((runs.length - 1) / 3)) === 0 ||
        index === runs.length - 1
      ) {
        svg += `<text x="${horizontal(index)}" y="${
          height - 12
        }" text-anchor="middle">${date(run.generated_at).slice(5, 16)}</text>`;
      }
    });
    svg += "</svg>";
    const chart = container.querySelector(".history-chart");
    chart.innerHTML = svg;
    for (const row of chart.querySelectorAll("[data-history-detail]")) {
      const inspect = () => {
        const latestId = runs.at(-1).id;
        workloadSelect.value = row.dataset.historyDetail;
        chooseWorkload(latestId);
        workloadSelect.focus();
      };
      row.onclick = inspect;
      row.onkeydown = (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          inspect();
        }
      };
    }
  }
  function draw() {
    const baseline = runs.find((run) => run.id === baselineSelect.value);
    const latest = runs.at(-1);
    const overview = workloadSelect.value === "";
    const selectedWorkloads = overview
      ? [
        ...new Set(runs.flatMap((run) =>
          run.benchmarks.map((benchmark) => benchmark.name)
        )),
      ].sort()
      : [workloadSelect.value];
    const names = [...new Set(runs.flatMap((run) => Object.keys(run.runtimes)))]
      .sort((left, right) => {
        const order = ["andromeda", "node", "deno", "bun"];
        return (order.indexOf(left) < 0 ? 4 : order.indexOf(left)) -
          (order.indexOf(right) < 0 ? 4 : order.indexOf(right));
      });
    if (!names.some((name) => visible.has(name))) visible.add(names[0]);
    const shown = names.filter((name) => visible.has(name));
    const legend = container.querySelector(".history-legend");
    legend.replaceChildren();
    for (const name of names) {
      const runtime = runtimes[name] ?? { label: name, color: "#bbb" };
      const before = resultFor(baseline, name);
      const after = resultFor(latest, name, workloadSelect.value, baseline);
      const change = before && after ? (after / before - 1) * 100 : null;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-pressed", String(visible.has(name)));
      button.setAttribute("aria-label", `Evolution ${runtime.label}`);
      button.innerHTML =
        `<span class="history-dot" style="background:${runtime.color}"></span>${
          escape(runtime.label)
        }${
          overview
            ? ""
            : ` <span class="history-change">${percentage(change)}</span>`
        }`;
      button.title = overview
        ? `Show ${runtime.label} across all benchmarks`
        : `Latest ${milliseconds(after)} compared with baseline ${
          milliseconds(before)
        }`;
      button.onclick = () => {
        if (visible.has(name) && shown.length > 1) visible.delete(name);
        else visible.add(name);
        draw();
      };
      legend.append(button);
    }
    const relative = modeSelect.value === "relative";
    const seriesFor = (workload) =>
      shown.map((name) => {
        const initial = resultFor(baseline, name, workload);
        return {
          name,
          points: runs.map((run, index) => {
            const median = resultFor(run, name, workload, baseline);
            return {
              run,
              index,
              median,
              value: median && (!relative || initial)
                ? relative ? median / initial * 100 : median
                : null,
            };
          }),
        };
      });
    const chart = container.querySelector(".history-chart");
    chart.classList.toggle("history-overview", overview);
    if (overview) {
      drawOverview(selectedWorkloads, baseline, shown, relative, seriesFor);
    } else {
      const series = seriesFor(workloadSelect.value);
      const values = series.flatMap((entry) =>
        entry.points.flatMap((point) =>
          point.value === null ? [] : [point.value]
        )
      );
      const minimum = values.length ? Math.min(...values) : 100;
      const maximum = values.length ? Math.max(...values) : 100;
      const padding = Math.max(5, (maximum - minimum) * .15);
      const lower = relative ? Math.max(0, minimum - padding) : 0;
      const upper = relative ? maximum + padding : Math.max(1, maximum * 1.12);
      const horizontal = (index) =>
        runs.length === 1 ? 442 : 66 + index / (runs.length - 1) * 752;
      const vertical = (value) => 174 - (value - lower) / (upper - lower) * 150;
      const ticks = Array.from(
        { length: 4 },
        (_, index) => lower + (upper - lower) * index / 3,
      );
      let svg =
        `<svg viewBox="0 0 860 214" role="img" aria-label="Performance evolution for ${
          escape(workloadSelect.value)
        }"><title>${
          escape(workloadSelect.value)
        } performance evolution</title>`;
      for (const value of ticks) {
        svg += `<line x1="66" x2="818" y1="${vertical(value)}" y2="${
          vertical(value)
        }" stroke="#292926"/><text x="56" y="${
          vertical(value) + 4
        }" text-anchor="end">${value.toFixed(1)}${
          relative ? "" : " ms"
        }</text>`;
      }
      if (relative && lower <= 100 && upper >= 100) {
        svg += `<line x1="66" x2="818" y1="${vertical(100)}" y2="${
          vertical(100)
        }" stroke="#666052" stroke-dasharray="4 4"/>`;
      }
      for (const { name, points } of series) {
        const runtime = runtimes[name] ?? { label: name, color: "#bbb" };
        let path = "";
        let connected = false;
        for (const point of points) {
          if (point.value === null) {
            connected = false;
            continue;
          }
          path += `${connected ? "L" : "M"}${horizontal(point.index)},${
            vertical(point.value)
          } `;
          connected = true;
        }
        svg += `<path data-history-series="${
          escape(name)
        }" d="${path}" fill="none" stroke="${runtime.color}" stroke-width="1.5"/>`;
        for (const point of points) {
          if (point.value === null) continue;
          svg += `<circle cx="${horizontal(point.index)}" cy="${
            vertical(point.value)
          }" r="${
            point.run.id === baseline.id ? 4 : 3
          }" fill="${runtime.color}"><title>${escape(runtime.label)} · ${
            date(point.run.generated_at)
          } UTC · ${escape(point.run.label || "Unlabelled run")} · ${
            milliseconds(point.median)
          } · ${
            escape(point.run.runtimes[name]?.version ?? "Unknown version")
          }</title></circle>`;
        }
      }
      runs.forEach((run, index) => {
        if (
          index % Math.max(1, Math.ceil((runs.length - 1) / 4)) === 0 ||
          index === runs.length - 1
        ) {
          svg += `<text x="${horizontal(index)}" y="196" text-anchor="middle">${
            date(run.generated_at).slice(5, 16)
          }</text>`;
        }
      });
      svg += "</svg>";
      chart.innerHTML = svg;
    }
    container.querySelector("[data-history-plot-note]").textContent = overview
      ? `All ${selectedWorkloads.length} benchmarks. ${
        relative
          ? "Shared percentage scale. Columns show the latest change from baseline."
          : "Each row uses its own time scale. Columns show the latest medians."
      } Click a row for details. Gaps mark missing, failed, or changed workloads. Lower is better. Small changes can be noise. Runs are evenly spaced (UTC).`
      : "Lower is better. Runs are chronological, evenly spaced, and timestamped in UTC. Gaps indicate missing or failed results. Small changes can be noise.";
    const first = runs[0];
    const benchmark = first.benchmarks.find((entry) =>
      entry.name === workloadSelect.value
    );
    const metadata =
      `${runs.length} comparable run(s) of ${history.runs.length} recorded · ${first.system.cpu} · ${first.system.platform}/${first.system.architecture} · ${first.configuration.samples} samples, ${first.configuration.warmup} warmups · ${
        overview
          ? `${selectedWorkloads.length} benchmarks`
          : `workload ${
            benchmark.workload_sha256?.slice(0, 12) ?? "unversioned"
          }`
      }`;
    container.querySelector("[data-history-summary]").textContent = metadata;
    container.querySelector("[data-history-run-count]").textContent =
      `${runs.length} recorded runs${
        overview ? ` across ${selectedWorkloads.length} benchmarks` : ""
      } and exact medians`;
    const tableRows = selectedWorkloads.flatMap((workload) =>
      runs.map((run) => {
        const runLabel = `<time>${
          date(run.generated_at)
        }</time><span class="history-run-label" title="${
          escape(`${run.label || "Unlabelled run"} · ${run.sources.join(", ")}`)
        }">${escape(run.label || "Unlabelled run")}${
          run.id === baseline.id ? " (baseline)" : ""
        }</span>`;
        return `<tr${
          run.id === baseline.id ? ' class="history-baseline"' : ""
        }>${
          overview
            ? `<th scope="row">${escape(workload)}</th><td>${runLabel}</td>`
            : `<th scope="row">${runLabel}</th>`
        }${
          shown.map((name) => {
            const value = resultFor(run, name, workload, baseline);
            const initial = resultFor(baseline, name, workload);
            const change = value && initial
              ? (value / initial - 1) * 100
              : null;
            const result = run.benchmarks.find((entry) =>
              entry.name === workload
            )?.results[name];
            const title = result?.error ??
              `${run.runtimes[name]?.version ?? "Unknown version"} · binary ${
                run.runtimes[name]?.executable_sha256?.slice(0, 12) ??
                  "unrecorded"
              }`;
            return `<td title="${escape(title)}">${
              milliseconds(value)
            } <span class="history-change">${percentage(change)}</span></td>`;
          }).join("")
        }</tr>`;
      })
    );
    container.querySelector(".history-table-scroll").innerHTML =
      `<table><caption style="text-align:left">Median wall time and change against the selected baseline</caption><thead><tr>${
        overview ? '<th scope="col">Workload</th>' : ""
      }<th scope="col">Recorded run (UTC)</th>${
        shown.map((name) =>
          `<th scope="col">${escape(runtimes[name]?.label ?? name)}</th>`
        ).join("")
      }</tr></thead><tbody>${tableRows.join("")}</tbody></table>`;
    const warnings = [...(history.warnings ?? [])];
    if (
      overview
        ? runs.some((run) =>
          run.benchmarks.some((entry) => !entry.workload_sha256)
        )
        : !benchmark.workload_sha256
    ) {
      warnings.unshift(
        "Legacy runs have no workload hash and cannot confirm identical source code.",
      );
    }
    container.querySelector("[data-history-warnings]").textContent = warnings
      .join(". ");
  }
  function chooseGroup() {
    runs = groups.find((group) => group.key === groupSelect.value)?.runs ?? [];
    optionsFor(
      baselineSelect,
      runs.map((
        run,
      ) => [
        `${date(run.generated_at).slice(5, 16)} · ${
          run.label || "Unlabelled run"
        }`,
        run.id,
      ]),
    );
    baselineSelect.value = runs[0].id;
    draw();
  }
  function chooseWorkload(preferredRunId) {
    groups = groupRuns(history, workloadSelect.value);
    optionsFor(
      groupSelect,
      groups.map((
        group,
        index,
      ) => [
        `Group ${index + 1} · ${group.runs.length} runs · ${
          group.runs[0].configuration.samples
        } samples · ${group.runs[0].system.platform}/${
          group.runs[0].system.architecture
        }`,
        group.key,
      ]),
    );
    groupSelect.value =
      (groups.find((group) =>
        group.runs.some((run) => run.id === preferredRunId)
      ) ?? groups.at(-1)).key;
    chooseGroup();
  }
  workloadSelect.onchange = () => chooseWorkload();
  groupSelect.onchange = chooseGroup;
  baselineSelect.onchange = draw;
  modeSelect.onchange = draw;
  chooseWorkload();
}

export function renderHistory(history) {
  const json = JSON.stringify(history).replaceAll("<", "\\u003c");
  return `<div data-benchmark-history></div><script type="module">(${mountHistory.toString()})(document.querySelector("[data-benchmark-history]"),${json},${groupHistory.toString()},${historyValue.toString()});</script>`;
}

export function renderHistoryPage(history) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Runtime performance evolution</title><style>html{color-scheme:dark;background:#101010;color:#e5e5e2;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}body{max-width:960px;margin:32px auto;padding:0 16px}h1{font-size:20px}p{color:#91918b;font-size:12px}a{color:#c4c4bf}</style></head><body><h1>Performance evolution</h1><p>All benchmark trends at a glance. Select comparable runs and a baseline, or inspect a workload.</p>${
    renderHistory(history)
  }<noscript>Enable JavaScript to explore the recorded runs.</noscript></body></html>\n`;
}

if (typeof document !== "undefined") {
  for (
    const container of document.querySelectorAll(
      "[data-benchmark-history][data-source]",
    )
  ) {
    fetch(container.dataset.source).then((response) => {
      if (!response.ok) throw new Error("History request failed");
      return response.json();
    }).then((history) => mountHistory(container, history, groupHistory)).catch(
      () => {
        container.textContent =
          "Recorded history could not be loaded. The raw history JSON is available above.";
      },
    );
  }
}
