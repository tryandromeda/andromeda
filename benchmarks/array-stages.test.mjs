import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

function run(path) {
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL(path, import.meta.url)),
  ], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("array stages preserve the official checksum and report bounded timings", () => {
  const report = JSON.parse(run("./array-stages.js"));
  assert.equal(String(report.checksum), run("./workloads/arrays.js"));
  assert.deepEqual(Object.keys(report.milliseconds), [
    "push",
    "sort",
    "filter",
    "map",
    "reduce",
  ]);
  assert.ok(
    Object.values(report.milliseconds).every((value) =>
      Number.isFinite(value) && value >= 0
    ),
  );
  assert.ok(Number.isSafeInteger(report.comparisons) && report.comparisons > 0);
});

for (
  const [name, checksum] of Object.entries({
    "sort-ascending": "19980",
    "sort-descending": "19980",
    "sort-duplicates": "19968",
    "sort-random": "85944921060",
    "sort-small": "15000",
  })
) {
  test(`${name} preserves its checksum and order assertions`, () => {
    assert.equal(run(`./array-workloads/${name}.js`), checksum);
  });
}
