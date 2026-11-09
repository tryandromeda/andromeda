import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderHistoryPage } from "./history-view.mjs";
import { renderReport } from "./visualize.mjs";

const directory = dirname(fileURLToPath(import.meta.url));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function isReport(report) {
  return report?.schema_version === 1 &&
    typeof report.generated_at === "string" &&
    Number.isFinite(Date.parse(report.generated_at)) &&
    typeof report.measurement === "string" &&
    [report.system?.platform, report.system?.architecture, report.system?.cpu]
      .every((value) => typeof value === "string") &&
    Number.isSafeInteger(report.configuration?.samples) &&
    report.configuration.samples > 0 &&
    Number.isSafeInteger(report.configuration?.warmup) &&
    report.configuration.warmup >= 0 &&
    Number.isSafeInteger(report.configuration?.timeout_ms) &&
    report.configuration.timeout_ms > 0 &&
    report.runtimes && typeof report.runtimes === "object" &&
    !Array.isArray(report.runtimes) &&
    Object.keys(report.runtimes).length > 0 &&
    Array.isArray(report.benchmarks) && report.benchmarks.length > 0 &&
    report.benchmarks.every((benchmark) =>
      typeof benchmark?.name === "string" && benchmark.name.length > 0 &&
      benchmark.results && typeof benchmark.results === "object" &&
      !Array.isArray(benchmark.results)
    );
}

export function loadHistory(
  {
    inputDirectory = join(directory, "results"),
    additionalPaths = [join(directory, "results.json")],
  } = {},
) {
  const paths = new Set(additionalPaths.map((path) => resolve(path)));
  const warnings = [];
  function visit(path) {
    let entries;
    try {
      entries = readdirSync(path, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (
      const entry of entries.sort((left, right) =>
        left.name.localeCompare(right.name)
      )
    ) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && entry.name.endsWith(".json")) {
        paths.add(resolve(child));
      }
    }
  }
  visit(inputDirectory);
  const runs = new Map();
  for (const path of paths) {
    let report;
    try {
      report = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      warnings.push(`${relative(directory, path)} could not be read as JSON`);
      continue;
    }
    if (!isReport(report)) {
      warnings.push(
        `${
          relative(directory, path)
        } is not a standard benchmark report and was skipped`,
      );
      continue;
    }
    const identity = {
      generated_at: report.generated_at,
      label: report.label ?? "",
      measurement: report.measurement,
      configuration: report.configuration,
      system: report.system,
      runtimes: report.runtimes,
      benchmarks: report.benchmarks.map((
        { comparison: _comparison, ...benchmark },
      ) => benchmark),
    };
    const id = createHash("sha256").update(JSON.stringify(canonical(identity)))
      .digest("hex").slice(0, 16);
    const source = relative(directory, path).replaceAll("\\", "/");
    if (runs.has(id)) {
      runs.get(id).sources.push(source);
    } else {
      runs.set(id, { ...report, id, sources: [source] });
    }
  }
  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    runs: [...runs.values()].sort((left, right) =>
      Date.parse(left.generated_at) - Date.parse(right.generated_at) ||
      left.id.localeCompare(right.id)
    ),
    warnings,
  };
}

export function generateHistory(options = {}) {
  const history = loadHistory(options);
  const outputDirectory = options.outputDirectory ?? directory;
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(
    join(outputDirectory, "history.json"),
    `${JSON.stringify(history, null, 2)}\n`,
  );
  writeFileSync(
    join(outputDirectory, "history.html"),
    renderHistoryPage(history),
  );
  return history;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const options = {};
    for (let index = 2; index < process.argv.length; index += 1) {
      const name = process.argv[index];
      const value = process.argv[++index];
      if (!value || !["--input", "--output"].includes(name)) {
        throw new Error(
          "Usage: node benchmarks/history.mjs [--input DIRECTORY] [--output DIRECTORY]",
        );
      }
      options[name === "--input" ? "inputDirectory" : "outputDirectory"] =
        resolve(value);
    }
    if (options.inputDirectory) options.additionalPaths = [];
    const history = generateHistory(options);
    const outputDirectory = options.outputDirectory ?? directory;
    const latest = history.runs.at(-1);
    if (latest) {
      writeFileSync(
        join(outputDirectory, "results.html"),
        renderReport(latest, history),
      );
    }
    console.log(
      `Loaded ${history.runs.length} recorded run(s). History written to ${outputDirectory}`,
    );
    for (const warning of history.warnings) console.warn(warning);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
