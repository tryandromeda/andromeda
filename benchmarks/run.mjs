import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { renderReport } from "./visualize.mjs";
import { generateHistory } from "./history.mjs";

const directory = dirname(fileURLToPath(import.meta.url));
const options = {
  andromeda: "andromeda",
  node: process.execPath,
  deno: "deno",
  bun: "bun",
  samples: 5,
  warmup: 1,
  timeout: 30000,
  output: "",
  compare: "",
  label: "",
};

function parseOptions() {
  const argumentsList = process.argv.slice(2);
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--help") {
      console.log(`Usage: node benchmarks/run.mjs [options]
  --andromeda PATH   Andromeda executable (default: andromeda on PATH)
  --node PATH        Node executable (default: current Node)
  --deno PATH        Deno executable (default: deno on PATH)
  --bun PATH         Bun executable (default: bun on PATH)
  --samples NUMBER   Measured processes per workload and runtime (default: 5)
  --warmup NUMBER    Discarded processes per workload and runtime (default: 1)
  --timeout NUMBER   Timeout per process in milliseconds (default: 30000)
  --output PATH      Override the timestamped JSON destination
  --compare PATH     Compare with an earlier JSON report
  --label TEXT       Description recorded in the report
                     Defaults to benchmarks/results/<timestamp>.json and .html
                     Also refreshes benchmarks/results.json and .html
                     Generates benchmarks/history.html from all recorded JSON reports`);
      process.exit(0);
    }
    const name = argument.slice(2);
    if (!argument.startsWith("--") || !Object.hasOwn(options, name)) {
      throw new Error(`Unknown option ${argument}`);
    }
    const value = argumentsList[++index];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${argument}`);
    }
    if (["samples", "warmup", "timeout"].includes(name)) {
      const number = Number(value);
      const minimum = name === "warmup" ? 0 : 1;
      if (!Number.isSafeInteger(number) || number < minimum) {
        throw new Error(
          `${argument} must be an integer of at least ${minimum}`,
        );
      }
      options[name] = number;
    } else {
      options[name] = value;
    }
  }
}

function execute(executable, argumentsList) {
  const start = performance.now();
  const result = spawnSync(executable, argumentsList, {
    cwd: directory,
    encoding: "utf8",
    timeout: options.timeout,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1" },
  });
  const duration = performance.now() - start;
  if (result.error || result.status !== 0) {
    throw new Error(
      `${executable} failed: ${
        result.error?.message ?? result.signal ?? `exit ${result.status}`
      }\n${result.stderr ?? ""}`,
    );
  }
  return { duration, output: result.stdout.trim() };
}

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const mean = samples.reduce((total, sample) => total + sample, 0) /
    samples.length;
  return {
    samples_ms: samples,
    min_ms: sorted[0],
    max_ms: sorted[sorted.length - 1],
    mean_ms: mean,
    median_ms: sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2,
    standard_deviation_ms: Math.sqrt(
      samples.reduce((total, sample) => total + (sample - mean) ** 2, 0) /
        samples.length,
    ),
  };
}

function main() {
  parseOptions();
  for (const name of ["node", "andromeda", "deno", "bun"]) {
    if (options[name].includes("/") || options[name].includes("\\")) {
      options[name] = resolve(options[name]);
    }
  }
  const previous = options.compare
    ? JSON.parse(readFileSync(resolve(options.compare), "utf8"))
    : null;
  if (
    previous &&
    (!Array.isArray(previous.benchmarks) || !previous.runtimes ||
      !previous.system)
  ) {
    throw new Error("The comparison file must be a benchmark report");
  }
  const runtimes = [
    { name: "node", executable: options.node, arguments: [] },
    { name: "andromeda", executable: options.andromeda, arguments: ["run"] },
    {
      name: "deno",
      executable: options.deno,
      arguments: ["run", "--no-config", "--no-lock"],
    },
    { name: "bun", executable: options.bun, arguments: ["run"] },
  ];
  const categories = JSON.parse(
    readFileSync(join(directory, "categories.json"), "utf8"),
  );
  const report = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    label: options.label,
    runner_sha256: createHash("sha256").update(
      readFileSync(fileURLToPath(import.meta.url)),
    ).digest("hex"),
    measurement:
      "Fresh-process wall time including startup, parsing, execution, output and shutdown",
    configuration: {
      samples: options.samples,
      warmup: options.warmup,
      timeout_ms: options.timeout,
    },
    system: {
      platform: platform(),
      architecture: arch(),
      cpu: cpus()[0]?.model ?? "unknown",
    },
    runtimes: {},
    benchmarks: [],
  };
  if (previous) {
    report.comparison = {
      path: resolve(options.compare),
      generated_at: previous.generated_at,
      label: previous.label ?? "",
      warnings: [],
    };
    if (JSON.stringify(previous.system) !== JSON.stringify(report.system)) {
      report.comparison.warnings.push(
        "System information differs between runs",
      );
    }
    if (
      JSON.stringify(previous.configuration) !==
        JSON.stringify(report.configuration)
    ) {
      report.comparison.warnings.push(
        "Measurement configuration differs between runs",
      );
    }
  }
  let failed = false;
  for (const runtime of runtimes) {
    try {
      report.runtimes[runtime.name] = {
        executable: runtime.executable,
        ...(runtime.executable.includes("/")
          ? {
            executable_sha256: createHash("sha256").update(
              readFileSync(runtime.executable),
            ).digest("hex"),
          }
          : {}),
        version:
          execute(runtime.executable, ["--version"]).output.split(/\r?\n/)[0],
      };
    } catch (error) {
      report.runtimes[runtime.name] = {
        executable: runtime.executable,
        error: error.message,
      };
      failed = true;
    }
  }

  const workloads = readdirSync(join(directory, "workloads")).filter((file) =>
    file.endsWith(".js")
  ).sort();
  for (const workload of workloads) {
    const name = workload.slice(0, -3);
    const benchmark = {
      name,
      category: categories[name] ?? "Other",
      workload_sha256: createHash("sha256").update(
        readFileSync(join(directory, "workloads", workload)),
      ).digest("hex"),
      results: {},
    };
    const samples = Object.fromEntries(
      runtimes.map((runtime) => [runtime.name, []]),
    );
    let expectedOutput;
    for (
      let iteration = 0;
      iteration < options.warmup + options.samples;
      iteration += 1
    ) {
      const start = iteration % runtimes.length;
      const order = [...runtimes.slice(start), ...runtimes.slice(0, start)];
      for (const runtime of order) {
        if (
          report.runtimes[runtime.name].error ||
          benchmark.results[runtime.name]?.error
        ) continue;
        try {
          const result = execute(runtime.executable, [
            ...runtime.arguments,
            join(directory, "workloads", workload),
          ]);
          if (!/^-?\d+$/.test(result.output)) {
            throw new Error(
              `Expected an integer checksum, received ${
                JSON.stringify(result.output)
              }`,
            );
          }
          if (expectedOutput === undefined) expectedOutput = result.output;
          if (result.output !== expectedOutput) {
            throw new Error(
              `Checksum mismatch: expected ${expectedOutput}, received ${result.output}`,
            );
          }
          if (iteration >= options.warmup) {
            samples[runtime.name].push(result.duration);
          }
        } catch (error) {
          benchmark.results[runtime.name] = { error: error.message };
          failed = true;
        }
      }
    }
    benchmark.checksum = expectedOutput ?? null;
    for (const runtime of runtimes) {
      if (report.runtimes[runtime.name].error) {
        benchmark.results[runtime.name] = {
          error: report.runtimes[runtime.name].error,
        };
      } else if (!benchmark.results[runtime.name]?.error) {
        benchmark.results[runtime.name] = summarize(samples[runtime.name]);
      }
    }
    const nodeMedian = benchmark.results.node.median_ms;
    const andromedaMedian = benchmark.results.andromeda.median_ms;
    if (nodeMedian > 0 && andromedaMedian > 0) {
      benchmark.andromeda_over_node = andromedaMedian / nodeMedian;
    }
    benchmark.relative_to_node = {};
    for (const runtime of runtimes) {
      const median = benchmark.results[runtime.name].median_ms;
      if (nodeMedian > 0 && median > 0) {
        benchmark.relative_to_node[runtime.name] = median / nodeMedian;
      }
    }
    const baseline = previous?.benchmarks.find((entry) => entry.name === name);
    if (baseline) {
      if (
        baseline.checksum !== benchmark.checksum ||
        (baseline.workload_sha256 &&
          baseline.workload_sha256 !== benchmark.workload_sha256)
      ) {
        report.comparison.warnings.push(
          `${name}: workload or checksum changed, comparison omitted`,
        );
      } else {
        benchmark.comparison = {};
        for (const runtime of runtimes) {
          const before = baseline.results[runtime.name]?.median_ms;
          const after = benchmark.results[runtime.name]?.median_ms;
          if (
            Number.isFinite(before) && before > 0 && Number.isFinite(after) &&
            after > 0
          ) {
            benchmark.comparison[runtime.name] = {
              previous_median_ms: before,
              change_percent: (after / before - 1) * 100,
            };
          }
        }
      }
    }
    report.benchmarks.push(benchmark);
    console.log(
      `${benchmark.name}: ${
        Object.values(benchmark.results).some((result) => result.error)
          ? "failed"
          : "done"
      }`,
    );
  }
  const timestamp = report.generated_at.replace(/[:.]/g, "-");
  const output = resolve(
    options.output || join(directory, "results", `${timestamp}.json`),
  );
  const json = `${JSON.stringify(report, null, 2)}\n`;
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, json, { flag: options.output ? "w" : "wx" });
  if (!options.output) writeFileSync(join(directory, "results.json"), json);
  const history = generateHistory({
    additionalPaths: [join(directory, "results.json"), output],
  });
  const html = renderReport(report, history);
  console.log(`Results written to ${output}`);
  const htmlOutput = /\.json$/i.test(output)
    ? output.replace(/\.json$/i, ".html")
    : `${output}.html`;
  writeFileSync(htmlOutput, html);
  console.log(`HTML report written to ${htmlOutput}`);
  console.log(
    `Performance evolution includes ${history.runs.length} recorded run(s). Open ${
      join(directory, "history.html")
    }`,
  );
  if (!options.output) {
    writeFileSync(join(directory, "results.html"), html);
  }
  if (previous) {
    for (const warning of report.comparison.warnings) console.warn(warning);
    console.table(report.benchmarks.map((benchmark) => ({
      workload: benchmark.name,
      ...Object.fromEntries(runtimes.map((runtime) => {
        const change = benchmark.comparison?.[runtime.name]?.change_percent;
        return [
          runtime.name,
          Number.isFinite(change)
            ? `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`
            : "N/A",
        ];
      })),
    })));
    console.log(
      "Changes are median wall time relative to the previous run. Negative is faster.",
    );
  }
  if (failed) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
