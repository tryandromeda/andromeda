import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const directory = dirname(fileURLToPath(import.meta.url));

test("timestamped reports preserve history and compare matching workloads", {
  skip: process.platform === "win32",
}, () => {
  const temporary = mkdtempSync(join(tmpdir(), "andromeda-benchmarks-"));
  try {
    for (
      const filename of [
        "run.mjs",
        "visualize.mjs",
        "history.mjs",
        "history-view.mjs",
      ]
    ) {
      copyFileSync(join(directory, filename), join(temporary, filename));
    }
    mkdirSync(join(temporary, "workloads"));
    const workload = join(temporary, "workloads", "fixture.js");
    writeFileSync(workload, "console.log(17);\n");
    writeFileSync(
      join(temporary, "categories.json"),
      JSON.stringify({ fixture: "Fixture" }),
    );
    const executable = join(temporary, "runtime.mjs");
    writeFileSync(
      executable,
      `#!${process.execPath}\nconsole.log(process.argv.includes("--version") ? "fixture-runtime 1" : "17");\n`,
      { mode: 0o755 },
    );
    const run = (...argumentsList) => {
      const result = spawnSync(process.execPath, [
        join(temporary, "run.mjs"),
        ...["andromeda", "node", "deno", "bun"].flatMap((
          name,
        ) => [`--${name}`, executable]),
        "--samples",
        "1",
        "--warmup",
        "0",
        ...argumentsList,
      ], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(readFileSync(join(temporary, "results.json"), "utf8"));
    };
    const baseline = run("--label", "baseline");
    const baselineFilename = `${
      baseline.generated_at.replace(/[:.]/g, "-")
    }.json`;
    const baselinePath = join(temporary, "results", baselineFilename);
    const baselineContents = readFileSync(baselinePath, "utf8");
    assert.deepEqual(JSON.parse(baselineContents), baseline);
    assert.match(
      readFileSync(baselinePath.replace(/\.json$/, ".html"), "utf8"),
      /baseline/,
    );

    const current = run("--label", "optimized", "--compare", baselinePath);
    assert.equal(readFileSync(baselinePath, "utf8"), baselineContents);
    assert.equal(
      readdirSync(join(temporary, "results")).filter((filename) =>
        filename.endsWith(".json")
      ).length,
      2,
    );
    const history = JSON.parse(
      readFileSync(join(temporary, "history.json"), "utf8"),
    );
    assert.equal(history.runs.length, 2);
    assert.ok(!history.runs[0].sources.includes("results.json"));
    assert.ok(history.runs[1].sources.includes("results.json"));
    assert.deepEqual(history.runs.map((run) => run.label), [
      "baseline",
      "optimized",
    ]);
    assert.match(
      readFileSync(join(temporary, "history.html"), "utf8"),
      /Performance evolution/,
    );
    assert.match(
      readFileSync(join(temporary, "results.html"), "utf8"),
      /Evolution workload/,
    );
    assert.equal(current.comparison.label, "baseline");
    assert.deepEqual(current.comparison.warnings, []);
    for (const name of ["andromeda", "node", "deno", "bun"]) {
      assert.equal(
        current.benchmarks[0].comparison[name].previous_median_ms,
        baseline.benchmarks[0].results[name].median_ms,
      );
      assert.equal(
        current.benchmarks[0].comparison[name].change_percent,
        (current.benchmarks[0].results[name].median_ms /
            baseline.benchmarks[0].results[name].median_ms - 1) * 100,
      );
    }
    assert.match(
      readFileSync(join(temporary, "results.html"), "utf8"),
      /Change from baseline/,
    );

    writeFileSync(workload, "console.log(17 + 0);\n");
    const changed = run("--compare", baselinePath);
    assert.equal(changed.benchmarks[0].comparison, undefined);
    assert.match(
      changed.comparison.warnings[0],
      /workload or checksum changed/,
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
