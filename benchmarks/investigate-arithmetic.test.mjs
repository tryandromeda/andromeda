import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { arithmeticCases } from "./investigate-arithmetic.mjs";

test("arithmetic ablations preserve their declared checksum groups", () => {
  for (
    const [iterations, arithmeticChecksum] of [[5, 40], [100000, 921457440]]
  ) {
    const expected = {
      zero: 0,
      count: iterations,
      sum: (iterations * (iterations - 1) / 2) | 0,
      arithmetic: arithmeticChecksum,
    };
    for (const experiment of arithmeticCases(iterations)) {
      assert.equal(
        runInNewContext(`${experiment.source}\nchecksum;`),
        expected[experiment.group],
        experiment.name,
      );
    }
  }
  const original = readFileSync(
    new URL("./workloads/arithmetic.js", import.meta.url),
    "utf8",
  ).replace("console.log(checksum);", "");
  assert.equal(runInNewContext(`${original}\nchecksum;`), 921457440);
});

test("arithmetic diagnostics reject unbounded or imprecise loop counts", () => {
  for (const count of [0, -1, 1.5, 1000001, Infinity, NaN]) {
    assert.throws(() => arithmeticCases(count), /Iterations must be between/);
  }
  assert.equal(arithmeticCases(1000000).length, 12);
});

test(
  "baseline diagnostics alternate adjacent builds and report their changes",
  { skip: process.platform === "win32" },
  () => {
    const temporary = mkdtempSync(join(tmpdir(), "arithmetic-paired-fixture-"));
    try {
      const trace = join(temporary, "order.jsonl");
      const executables = {};
      for (const name of ["before", "after", "other"]) {
        const path = join(temporary, `${name}.mjs`);
        writeFileSync(
          path,
          `#!${process.execPath}\nimport {appendFileSync} from "node:fs";\nif(process.argv.includes("--version")){console.log("fixture 1");}else{if(${
            JSON.stringify(name)
          }!=="other")appendFileSync(${
            JSON.stringify(trace)
          },JSON.stringify({name:${
            JSON.stringify(name)
          },workload:process.argv.at(-1)})+"\\n");console.log(JSON.stringify({checksum:0,execution_ms:${
            name === "before" ? 2 : 1
          }}));}\n`,
          { mode: 0o755 },
        );
        executables[name] = path;
      }
      const output = join(temporary, "report.json");
      const result = spawnSync(process.execPath, [
        fileURLToPath(new URL("./investigate-arithmetic.mjs", import.meta.url)),
        "--andromeda",
        executables.after,
        "--baseline",
        executables.before,
        ...["node", "deno", "bun"].flatMap((
          name,
        ) => [`--${name}`, executables.other]),
        "--samples",
        "2",
        "--warmup",
        "0",
        "--iterations",
        "5",
        "--output",
        output,
      ], { encoding: "utf8", timeout: 30000 });
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(readFileSync(output, "utf8"));
      assert.equal(report.configuration.baseline_paired, true);
      assert.equal(
        report.runtimes.andromeda_baseline.executable,
        executables.before,
      );
      for (const experiment of report.experiments) {
        assert.deepEqual(experiment.results.andromeda.execution.samples_ms, [
          1,
          1,
        ]);
        assert.deepEqual(
          experiment.results.andromeda_baseline.execution.samples_ms,
          [2, 2],
        );
        assert.equal(experiment.andromeda_change_percent.execution, -50);
      }
      const order = readFileSync(trace, "utf8").trim().split("\n").map((line) =>
        JSON.parse(line)
      );
      assert.equal(order.length, 48);
      for (let index = 0; index < order.length; index += 4) {
        assert.deepEqual(
          order.slice(index, index + 4).map((entry) => entry.name),
          ["after", "before", "before", "after"],
        );
        assert.equal(
          new Set(order.slice(index, index + 4).map((entry) => entry.workload))
            .size,
          1,
        );
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
