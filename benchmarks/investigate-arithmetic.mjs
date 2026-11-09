import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));

export function arithmeticCases(iterations) {
  if (
    !Number.isSafeInteger(iterations) || iterations < 1 ||
    iterations > 1_000_000
  ) {
    throw new Error("Iterations must be between 1 and 1000000");
  }
  const original =
    `let checksum = 0; for (let index = 0; index < ${iterations}; index += 1) { checksum = (checksum + Math.imul(index, index + 1)) | 0; }`;
  const local = original.replaceAll("checksum", "localChecksum");
  const hoisted = original.replaceAll("Math.imul(", "imul(");
  const multiply = original.replace(
    "Math.imul(index, index + 1)",
    "index * (index + 1)",
  );
  return [
    { name: "startup", group: "zero", source: "let checksum = 0;" },
    {
      name: "empty-loop",
      group: "count",
      source:
        `for (let index = 0; index < ${iterations}; index += 1) {} let checksum = ${iterations};`,
    },
    {
      name: "add-only",
      group: "sum",
      source: original.replace("Math.imul(index, index + 1)", "index"),
    },
    { name: "original", group: "arithmetic", source: original },
    {
      name: "hoisted-imul",
      group: "arithmetic",
      source: `const imul = Math.imul; ${hoisted}`,
    },
    {
      name: "block-local",
      group: "arithmetic",
      source: `let checksum; { ${local} checksum = localChecksum; }`,
    },
    {
      name: "function-local",
      group: "arithmetic",
      source:
        `function arithmetic() { ${original} return checksum; } let checksum = arithmetic();`,
    },
    {
      name: "function-hoisted",
      group: "arithmetic",
      source:
        `function arithmetic() { const imul = Math.imul; ${hoisted} return checksum; } let checksum = arithmetic();`,
    },
    { name: "direct-multiply", group: "arithmetic", source: multiply },
    {
      name: "function-multiply",
      group: "arithmetic",
      source:
        `function arithmetic() { ${multiply} return checksum; } let checksum = arithmetic();`,
    },
    {
      name: "var-counter",
      group: "arithmetic",
      source: original.replace("let index", "var index"),
    },
    {
      name: "js-identity-call",
      group: "sum",
      source: `function identity(value) { return value; } ${
        original.replace("Math.imul(index, index + 1)", "identity(index)")
      }`,
    },
  ];
}

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return {
    samples_ms: samples,
    median_ms: sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2,
    min_ms: sorted[0],
    max_ms: sorted.at(-1),
  };
}

function main() {
  const options = {
    andromeda: "andromeda",
    baseline: "",
    node: process.execPath,
    deno: "deno",
    bun: "bun",
    samples: 9,
    warmup: 2,
    iterations: 100000,
    output: "",
  };
  for (let index = 2; index < process.argv.length; index += 1) {
    const name = process.argv[index];
    if (name === "--help") {
      console.log(
        "Usage: node benchmarks/investigate-arithmetic.mjs [--andromeda PATH] [--baseline PATH] [--node PATH] [--deno PATH] [--bun PATH] [--samples N] [--warmup N] [--iterations N] [--output PATH]",
      );
      return;
    }
    const key = name.slice(2);
    const value = process.argv[++index];
    if (
      !name.startsWith("--") || !Object.hasOwn(options, key) ||
      value === undefined || value.startsWith("--")
    ) throw new Error(`Invalid option ${name}`);
    if (["samples", "warmup", "iterations"].includes(key)) {
      const number = Number(value);
      if (
        !Number.isSafeInteger(number) || number < (key === "warmup" ? 0 : 1)
      ) throw new Error(`Invalid count for ${name}`);
      options[key] = number;
    } else options[key] = value;
  }
  for (const name of ["node", "andromeda", "baseline", "deno", "bun"]) {
    if (options[name].includes("/") || options[name].includes("\\")) {
      options[name] = resolve(options[name]);
    }
  }
  const runtimes = [
    {
      name: "andromeda",
      executable: options.andromeda,
      arguments: ["run"],
      extension: ".js",
    },
    { name: "node", executable: options.node, arguments: [], extension: ".js" },
    {
      name: "node_esm",
      executable: options.node,
      arguments: [],
      extension: ".mjs",
    },
    {
      name: "node_without_proxy",
      executable: options.node,
      arguments: [],
      extension: ".js",
      disableEnvProxy: true,
    },
    {
      name: "node_jitless",
      executable: options.node,
      arguments: ["--jitless"],
      extension: ".js",
      disableEnvProxy: true,
    },
    {
      name: "deno",
      executable: options.deno,
      arguments: ["run", "--no-config", "--no-lock"],
      extension: ".js",
    },
    {
      name: "bun",
      executable: options.bun,
      arguments: ["run"],
      extension: ".js",
    },
  ];
  if (options.baseline) {
    runtimes.splice(1, 0, {
      name: "andromeda_baseline",
      executable: options.baseline,
      arguments: ["run"],
      extension: ".js",
    });
  }
  const runtimeGroups = options.baseline
    ? [runtimes.slice(0, 2), ...runtimes.slice(2).map((runtime) => [runtime])]
    : runtimes.map((runtime) => [runtime]);
  const cases = arithmeticCases(options.iterations);
  const report = {
    diagnostic: "arithmetic",
    generated_at: new Date().toISOString(),
    measurement:
      "Fresh-process wall time and an in-program performance.now region around each workload, without console output or runtime startup in the timed region",
    caveats: [
      "Timed wrappers can change module binding layout and are not a substitute for unmodified workload comparisons.",
      "Discarded fresh processes do not warm JIT state in measured processes.",
    ],
    configuration: {
      iterations: options.iterations,
      samples: options.samples,
      warmup: options.warmup,
      node_env_proxy_inherited: process.env.NODE_USE_ENV_PROXY === "1",
      baseline_paired: Boolean(options.baseline),
    },
    system: {
      platform: platform(),
      architecture: arch(),
      cpu: cpus()[0]?.model ?? "unknown",
    },
    runtimes: {},
    experiments: [],
  };
  for (const runtime of runtimes) {
    const result = spawnSync(runtime.executable, ["--version"], {
      encoding: "utf8",
      timeout: 30000,
    });
    if (result.status !== 0) {
      throw new Error(
        `Cannot launch ${runtime.name}: ${
          result.error?.message ?? result.stderr
        }`,
      );
    }
    report.runtimes[runtime.name] = {
      ...runtime,
      version: result.stdout.trim().split(/\r?\n/)[0],
    };
    if (runtime.executable.includes("/")) {
      report.runtimes[runtime.name].sha256 = createHash("sha256").update(
        readFileSync(runtime.executable),
      ).digest("hex");
    }
  }
  const temporary = mkdtempSync(join(tmpdir(), "andromeda-arithmetic-"));
  try {
    const expected = new Map();
    for (const experiment of cases) {
      const entry = { ...experiment, results: {} };
      const source =
        `const measurementStart = performance.now();\n${experiment.source}\nconst execution_ms = performance.now() - measurementStart;\nconsole.log(JSON.stringify({ checksum, execution_ms }));\n`;
      for (const extension of [".js", ".mjs"]) {
        writeFileSync(
          join(temporary, `${experiment.name}${extension}`),
          source,
        );
      }
      const samples = Object.fromEntries(
        runtimes.map((
          runtime,
        ) => [runtime.name, { execution: [], process: [] }]),
      );
      for (
        let iteration = 0;
        iteration < options.samples + options.warmup;
        iteration += 1
      ) {
        const offset = iteration % runtimeGroups.length;
        const groups = [
          ...runtimeGroups.slice(offset),
          ...runtimeGroups.slice(0, offset),
        ];
        const order = groups.flatMap((group) =>
          iteration % 2 ? [...group].reverse() : group
        );
        for (const runtime of order) {
          const environment = { ...process.env, NO_COLOR: "1" };
          if (runtime.disableEnvProxy) delete environment.NODE_USE_ENV_PROXY;
          const start = performance.now();
          const result = spawnSync(runtime.executable, [
            ...runtime.arguments,
            join(temporary, `${experiment.name}${runtime.extension}`),
          ], { encoding: "utf8", timeout: 30000, env: environment });
          const elapsed = performance.now() - start;
          if (result.status !== 0) {
            throw new Error(
              `${runtime.name} failed for ${experiment.name}: ${
                result.error?.message ?? result.stderr
              }`,
            );
          }
          const measured = JSON.parse(result.stdout.trim());
          if (
            !Number.isInteger(measured.checksum) ||
            !Number.isFinite(measured.execution_ms) || measured.execution_ms < 0
          ) {
            throw new Error(
              `Invalid result for ${runtime.name} ${experiment.name}`,
            );
          }
          if (measured.execution_ms > elapsed + 1) {
            throw new Error(
              `${runtime.name} clock exceeds process wall time for ${experiment.name}. Check performance.now correctness.`,
            );
          }
          if (!expected.has(experiment.group)) {
            expected.set(experiment.group, measured.checksum);
          }
          if (expected.get(experiment.group) !== measured.checksum) {
            throw new Error(
              `Checksum mismatch for ${runtime.name} ${experiment.name}`,
            );
          }
          entry.checksum = measured.checksum;
          if (iteration >= options.warmup) {
            samples[runtime.name].execution.push(measured.execution_ms);
            samples[runtime.name].process.push(elapsed);
          }
        }
      }
      for (const runtime of runtimes) {
        entry.results[runtime.name] = {
          execution: summarize(samples[runtime.name].execution),
          process: summarize(samples[runtime.name].process),
        };
      }
      if (options.baseline) {
        entry.andromeda_change_percent = {
          execution: (entry.results.andromeda.execution.median_ms /
              entry.results.andromeda_baseline.execution.median_ms - 1) * 100,
          process: (entry.results.andromeda.process.median_ms /
              entry.results.andromeda_baseline.process.median_ms - 1) * 100,
        };
      }
      report.experiments.push(entry);
      console.log(
        `${experiment.name}: ${
          entry.results.andromeda.execution.median_ms.toFixed(3)
        } ms Andromeda execution`,
      );
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  const output = options.output ? resolve(options.output) : join(
    directory,
    "diagnostics",
    `arithmetic-${report.generated_at.replace(/[:.]/g, "-")}.json`,
  );
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.table(
    report.experiments.map((experiment) => ({
      name: experiment.name,
      ...(options.baseline
        ? {
          change: `${
            experiment.andromeda_change_percent.execution.toFixed(1)
          }%`,
        }
        : {}),
      ...Object.fromEntries(
        runtimes.map((
          runtime,
        ) => [
          runtime.name,
          experiment.results[runtime.name].execution.median_ms.toFixed(3),
        ]),
      ),
    })),
  );
  console.log(
    `Execution medians in milliseconds. Raw samples and wall times written to ${output}`,
  );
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
