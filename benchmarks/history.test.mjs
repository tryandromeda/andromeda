import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateHistory, loadHistory } from "./history.mjs";
import {
  groupHistory,
  historyValue,
  renderHistoryPage,
} from "./history-view.mjs";

function report(generatedAt, median = 10) {
  return {
    schema_version: 1,
    generated_at: generatedAt,
    label: "fixture",
    measurement: "Fresh-process wall time",
    system: { platform: "linux", architecture: "x64", cpu: "Fixture CPU" },
    configuration: { samples: 5, warmup: 1, timeout_ms: 30000 },
    runtimes: { andromeda: { executable: "andromeda", version: "1" } },
    benchmarks: [{
      name: "arrays",
      checksum: "17",
      workload_sha256: "fixture-hash",
      results: { andromeda: { median_ms: median } },
    }],
  };
}

test("history discovers nested reports, sorts runs, deduplicates aliases, and records skipped files", () => {
  const temporary = mkdtempSync(join(tmpdir(), "benchmark-history-"));
  try {
    const nested = join(temporary, "nested");
    mkdirSync(nested);
    const earlier = report("2026-01-01T00:00:00.000Z");
    const later = report("2026-01-02T00:00:00.000Z", 8);
    writeFileSync(join(temporary, "a-later.json"), JSON.stringify(later));
    writeFileSync(join(nested, "z-earlier.json"), JSON.stringify(earlier));
    const alias = join(temporary, "alias.json");
    writeFileSync(
      alias,
      JSON.stringify({ ...later, comparison: { label: "extra metadata" } }),
    );
    writeFileSync(join(temporary, "broken.json"), "{");
    writeFileSync(
      join(temporary, "paired.json"),
      JSON.stringify({ generated_at: later.generated_at, benchmarks: [] }),
    );
    writeFileSync(
      join(temporary, "invalid.json"),
      JSON.stringify({ ...earlier, benchmarks: [null] }),
    );
    writeFileSync(join(temporary, "ignored.txt"), "not JSON");
    const history = loadHistory({
      inputDirectory: temporary,
      additionalPaths: [alias],
    });
    assert.deepEqual(history.runs.map((run) => run.generated_at), [
      earlier.generated_at,
      later.generated_at,
    ]);
    assert.equal(history.runs[1].sources.length, 2);
    assert.equal(history.warnings.length, 3);
    assert.ok(
      history.warnings.some((warning) => warning.includes("paired.json")),
    );
    assert.equal(history.runs[0].benchmarks[0].results.andromeda.median_ms, 10);
    const output = join(temporary, "output");
    generateHistory({
      inputDirectory: temporary,
      additionalPaths: [],
      outputDirectory: output,
    });
    assert.equal(
      JSON.parse(readFileSync(join(output, "history.json"), "utf8")).runs
        .length,
      2,
    );
    assert.match(
      readFileSync(join(output, "history.html"), "utf8"),
      /Evolution baseline/,
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("history groups only matching machines, configurations, workloads, and checksums", () => {
  const baseline = report("2026-01-01T00:00:00.000Z");
  const optimized = structuredClone(baseline);
  optimized.runtimes.andromeda.version = "2";
  optimized.benchmarks[0].results.andromeda = { error: "Timed out" };
  const changedMachine = structuredClone(baseline);
  changedMachine.system.cpu = "Other CPU";
  const changedWorkload = structuredClone(baseline);
  changedWorkload.benchmarks[0].workload_sha256 = "other-hash";
  const changedSamples = structuredClone(baseline);
  changedSamples.configuration.samples = 10;
  const changedChecksum = structuredClone(baseline);
  changedChecksum.benchmarks[0].checksum = "19";
  const legacy = structuredClone(baseline);
  delete legacy.benchmarks[0].workload_sha256;
  const history = {
    runs: [
      baseline,
      optimized,
      changedMachine,
      changedWorkload,
      changedSamples,
      changedChecksum,
      legacy,
    ],
  };
  const groups = groupHistory(history, "arrays");
  assert.equal(groups.length, 6);
  assert.deepEqual(groups[0].runs, [baseline, optimized]);
  assert.deepEqual(groupHistory(history, "missing"), []);
});

test("the overview groups machines without splitting on individual workload changes", () => {
  const baseline = report("2026-01-01T00:00:00.000Z");
  const changed = structuredClone(baseline);
  changed.benchmarks[0].workload_sha256 = "changed-array-source";
  changed.benchmarks.push({
    name: "strings",
    checksum: "20",
    workload_sha256: "string-source",
    results: { andromeda: { median_ms: 6 } },
  });
  const otherMachine = structuredClone(changed);
  otherMachine.system.cpu = "Other CPU";
  const history = { runs: [baseline, changed, otherMachine] };
  const groups = groupHistory(history);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].runs, [baseline, changed]);
  assert.equal(groupHistory(history, "arrays").length, 3);
});

test("overview values leave gaps for incompatible, missing, failed, and invalid results", () => {
  const baseline = report("2026-01-01T00:00:00.000Z");
  const optimized = report("2026-01-02T00:00:00.000Z", 8);
  assert.equal(historyValue(optimized, "arrays", "andromeda", baseline), 8);
  assert.equal(historyValue(optimized, "missing", "andromeda", baseline), null);
  assert.equal(historyValue(optimized, "arrays", "node", baseline), null);
  const changedSource = structuredClone(optimized);
  changedSource.benchmarks[0].workload_sha256 = "changed";
  assert.equal(
    historyValue(changedSource, "arrays", "andromeda", baseline),
    null,
  );
  const changedChecksum = structuredClone(optimized);
  changedChecksum.benchmarks[0].checksum = "99";
  assert.equal(
    historyValue(changedChecksum, "arrays", "andromeda", baseline),
    null,
  );
  for (const value of [0, -1, NaN, Infinity]) {
    const invalid = structuredClone(optimized);
    invalid.benchmarks[0].results.andromeda.median_ms = value;
    assert.equal(historyValue(invalid, "arrays", "andromeda", baseline), null);
  }
  const failed = structuredClone(optimized);
  failed.benchmarks[0].results.andromeda.error = "Timed out";
  assert.equal(historyValue(failed, "arrays", "andromeda", baseline), null);
  const added = structuredClone(optimized);
  added.benchmarks.push({
    name: "strings",
    checksum: "20",
    workload_sha256: "string-source",
    results: { andromeda: { median_ms: 6 } },
  });
  assert.equal(historyValue(baseline, "strings", "andromeda"), null);
  assert.equal(historyValue(added, "strings", "andromeda", baseline), 6);
});

test("history handles an absent directory and escapes embedded report data", () => {
  const history = loadHistory({
    inputDirectory: join(tmpdir(), "nonexistent-history-fixture", "results"),
    additionalPaths: [],
  });
  assert.deepEqual(history.runs, []);
  const malicious = report("2026-01-01T00:00:00.000Z");
  malicious.label = "</script><script>alert('untrusted')</script>";
  const html = renderHistoryPage({ runs: [malicious], warnings: [] });
  assert.ok(!html.includes(malicious.label));
  assert.ok(html.includes("\\u003c/script>"));
});
