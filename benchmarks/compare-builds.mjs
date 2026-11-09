import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function main() {
  const options = {
    baseline: "",
    candidate: "andromeda",
    workloads: "",
    "workload-directory": join(directory, "workloads"),
    samples: 15,
    warmup: 3,
    timeout: 30000,
    label: "",
    output: "",
  };
  for (let index = 2; index < process.argv.length; index += 1) {
    const argument = process.argv[index];
    if (argument === "--help") {
      console.log(
        "Usage: node benchmarks/compare-builds.mjs --baseline PATH [--candidate PATH] [--workloads arithmetic,arrays] [--workload-directory PATH] [--samples N] [--warmup N] [--timeout MS] [--label TEXT] [--output PATH]",
      );
      return;
    }
    const name = argument.slice(2);
    const value = process.argv[++index];
    if (
      !argument.startsWith("--") || !Object.hasOwn(options, name) ||
      value === undefined || value.startsWith("--")
    ) throw new Error(`Invalid option ${argument}`);
    if (["samples", "warmup", "timeout"].includes(name)) {
      const number = Number(value);
      if (
        !Number.isSafeInteger(number) || number < (name === "warmup" ? 0 : 1)
      ) throw new Error(`Invalid count for ${argument}`);
      options[name] = number;
    } else options[name] = value;
  }
  if (!options.baseline) throw new Error("--baseline is required");
  const workloadDirectory = resolve(options["workload-directory"]);
  const available = readdirSync(workloadDirectory).filter((name) =>
    name.endsWith(".js")
  ).map((name) => name.slice(0, -3)).sort();
  const workloads = options.workloads
    ? [...new Set(options.workloads.split(","))]
    : available;
  for (const name of workloads) {
    if (!available.includes(name)) {
      throw new Error(`Unknown workload ${name}`);
    }
  }
  const builds = Object.fromEntries(["baseline", "candidate"].map((name) => {
    const executable =
      options[name].includes("/") || options[name].includes("\\")
        ? resolve(options[name])
        : options[name];
    const version = spawnSync(executable, ["--version"], {
      encoding: "utf8",
      timeout: options.timeout,
    });
    if (version.status !== 0) {
      throw new Error(
        `Cannot launch ${name}: ${version.error?.message ?? version.stderr}`,
      );
    }
    return [name, {
      executable,
      version: version.stdout.trim().split(/\r?\n/)[0],
      ...(executable.includes("/")
        ? {
          executable_sha256: createHash("sha256").update(
            readFileSync(executable),
          ).digest("hex"),
        }
        : {}),
    }];
  }));
  const report = {
    diagnostic: "paired-builds",
    generated_at: new Date().toISOString(),
    label: options.label,
    measurement:
      "External fresh-process wall time. Unmodified workload files. Adjacent baseline and candidate runs with alternating build order. Negative changes are faster.",
    configuration: {
      samples: options.samples,
      warmup: options.warmup,
      timeout_ms: options.timeout,
      workload_directory: workloadDirectory,
    },
    system: {
      platform: platform(),
      architecture: arch(),
      cpu: cpus()[0]?.model ?? "unknown",
    },
    builds,
    workloads: [],
  };
  let failed = false;
  for (const name of workloads) {
    const path = join(workloadDirectory, `${name}.js`);
    const entry = {
      name,
      workload_sha256: createHash("sha256").update(readFileSync(path)).digest(
        "hex",
      ),
      results: {},
    };
    const samples = { baseline: [], candidate: [] };
    let checksum;
    for (
      let iteration = 0;
      iteration < options.warmup + options.samples;
      iteration += 1
    ) {
      const order = iteration % 2
        ? ["candidate", "baseline"]
        : ["baseline", "candidate"];
      for (const build of order) {
        if (entry.results[build]?.error) continue;
        const start = performance.now();
        const result = spawnSync(builds[build].executable, ["run", path], {
          cwd: directory,
          encoding: "utf8",
          timeout: options.timeout,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, NO_COLOR: "1" },
        });
        const elapsed = performance.now() - start;
        const output = result.stdout?.trim();
        let error;
        if (result.status !== 0) {
          error = `Process failed: ${
            result.error?.message ?? result.signal ?? result.status
          }\n${result.stderr ?? ""}`;
        } else if (!/^-?\d+$/.test(output)) {
          error = `Expected integer checksum, received ${
            JSON.stringify(output)
          }`;
        } else if (checksum !== undefined && output !== checksum) {
          error = `Checksum mismatch: expected ${checksum}, received ${output}`;
        }
        if (error) {
          entry.results[build] = { error };
          failed = true;
        } else {
          checksum ??= output;
          if (iteration >= options.warmup) samples[build].push(elapsed);
        }
      }
    }
    entry.checksum = checksum ?? null;
    for (const build of ["baseline", "candidate"]) {
      if (!entry.results[build]?.error) {
        entry.results[build] = {
          samples_ms: samples[build],
          median_ms: median(samples[build]),
        };
      }
    }
    if (!entry.results.baseline.error && !entry.results.candidate.error) {
      entry.change_percent =
        (entry.results.candidate.median_ms / entry.results.baseline.median_ms -
          1) * 100;
      entry.paired_change_percent = median(
        samples.candidate.map((value, index) =>
          (value / samples.baseline[index] - 1) * 100
        ),
      );
    }
    report.workloads.push(entry);
  }
  const output = options.output ? resolve(options.output) : join(
    directory,
    "diagnostics",
    `paired-builds-${report.generated_at.replace(/[:.]/g, "-")}.json`,
  );
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.table(report.workloads.map((entry) => ({
    workload: entry.name,
    baseline: entry.results.baseline.median_ms?.toFixed(3) ?? "failed",
    candidate: entry.results.candidate.median_ms?.toFixed(3) ?? "failed",
    change: entry.change_percent === undefined
      ? "N/A"
      : `${entry.change_percent.toFixed(1)}%`,
    paired_change: entry.paired_change_percent === undefined
      ? "N/A"
      : `${entry.paired_change_percent.toFixed(1)}%`,
  })));
  console.log(`Paired build measurements written to ${output}`);
  if (failed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
