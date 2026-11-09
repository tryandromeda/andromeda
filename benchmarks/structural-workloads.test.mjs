import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

for (const name of ["closures", "closure-factory", "reused-function"]) {
  test(`${name} preserves the structural workload checksum`, () => {
    const path = fileURLToPath(
      new URL(`./structural-workloads/${name}.js`, import.meta.url),
    );
    const result = spawnSync(process.execPath, [path], {
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "3120254288");
  });
}
