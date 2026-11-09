import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test(
  "paired builds preserve source, alternate order, and reject mismatched checksums",
  { skip: process.platform === "win32" },
  () => {
    const temporary = mkdtempSync(join(tmpdir(), "paired-builds-fixture-"));
    try {
      const script = join(temporary, "compare-builds.mjs");
      copyFileSync(new URL("./compare-builds.mjs", import.meta.url), script);
      mkdirSync(join(temporary, "workloads"));
      const workload = join(temporary, "workloads", "fixture.js");
      const source = "console.log(17);\n";
      writeFileSync(workload, source);
      const trace = join(temporary, "order.jsonl");
      const executable = (name, checksum) => {
        const path = join(temporary, `${name}.mjs`);
        writeFileSync(
          path,
          `#!${process.execPath}\nimport {appendFileSync} from "node:fs";\nif(process.argv.includes("--version")){console.log("fixture 1");}else{appendFileSync(${
            JSON.stringify(trace)
          },JSON.stringify({name:${
            JSON.stringify(name)
          },path:process.argv.at(-1)})+"\\n");console.log(${checksum});}\n`,
          { mode: 0o755 },
        );
        return path;
      };
      const baseline = executable("baseline", 17);
      const candidate = executable("candidate", 17);
      const output = join(temporary, "report.json");
      const run = (candidatePath, extraArguments = []) =>
        spawnSync(process.execPath, [
          script,
          "--baseline",
          baseline,
          "--candidate",
          candidatePath,
          "--samples",
          "3",
          "--warmup",
          "1",
          "--workloads",
          "fixture",
          "--output",
          output,
          ...extraArguments,
        ], { encoding: "utf8", timeout: 30000 });
      const result = run(candidate);
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(readFileSync(output, "utf8"));
      const entry = report.workloads[0];
      assert.equal(entry.checksum, "17");
      assert.equal(
        entry.workload_sha256,
        createHash("sha256").update(source).digest("hex"),
      );
      assert.equal(readFileSync(workload, "utf8"), source);
      for (const build of ["baseline", "candidate"]) {
        const samples = entry.results[build].samples_ms;
        assert.equal(samples.length, 3);
        assert.ok(
          samples.every((value) => Number.isFinite(value) && value > 0),
        );
        assert.equal(
          entry.results[build].median_ms,
          [...samples].sort((left, right) => left - right)[1],
        );
      }
      assert.equal(
        entry.change_percent,
        (entry.results.candidate.median_ms / entry.results.baseline.median_ms -
          1) * 100,
      );
      const paired = entry.results.candidate.samples_ms.map((value, index) =>
        (value / entry.results.baseline.samples_ms[index] - 1) * 100
      ).sort((left, right) => left - right);
      assert.equal(entry.paired_change_percent, paired[1]);
      const order = readFileSync(trace, "utf8").trim().split("\n").map((line) =>
        JSON.parse(line)
      );
      assert.deepEqual(order.map((entry) => entry.name), [
        "baseline",
        "candidate",
        "candidate",
        "baseline",
        "baseline",
        "candidate",
        "candidate",
        "baseline",
      ]);
      assert.ok(order.every((entry) => entry.path === workload));
      const mismatch = run(executable("mismatch", 18));
      assert.equal(mismatch.status, 1);
      const failed = JSON.parse(readFileSync(output, "utf8")).workloads[0];
      assert.match(failed.results.candidate.error, /Checksum mismatch/);
      assert.equal(failed.change_percent, undefined);
      assert.equal(failed.paired_change_percent, undefined);
      const customDirectory = join(temporary, "custom-workloads");
      mkdirSync(customDirectory);
      writeFileSync(
        join(customDirectory, "fixture.js"),
        "console.log(17 + 0);\n",
      );
      const custom = run(candidate, ["--workload-directory", customDirectory]);
      assert.equal(custom.status, 0, custom.stderr);
      const customReport = JSON.parse(readFileSync(output, "utf8"));
      assert.equal(
        customReport.configuration.workload_directory,
        customDirectory,
      );
      assert.notEqual(
        customReport.workloads[0].workload_sha256,
        entry.workload_sha256,
      );
      const lastCall = JSON.parse(
        readFileSync(trace, "utf8").trim().split("\n").at(-1),
      );
      assert.equal(lastCall.path, join(customDirectory, "fixture.js"));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
