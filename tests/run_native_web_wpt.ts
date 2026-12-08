import { existsSync, mkdirSync, readDirSync, readTextFileSync, removeSync, realPathSync, writeTextFileSync } from "andromeda:fs";
import { args, env, execPath, exit } from "andromeda:process";
import { Command } from "andromeda:command";

if (!args[0]) throw new Error("Usage andromeda run tests/run_native_web_wpt.ts WPT_ROOT [FILTER] [--report=PATH]");
const root = realPathSync(args[0]).replace(/\\/g, "/").replace(/\/$/, "");
const filter = args[1] && !args[1].startsWith("--") ? new RegExp(args[1]) : undefined;
const report = args.find(value => value.startsWith("--report="))?.slice(9);
const temporary = `${env.get("TMPDIR") || env.get("TEMP") || "/tmp"}/andromeda-native-wpt-${crypto.randomUUID()}`;
mkdirSync(temporary, { recursive: true });
let harness = readTextFileSync(`${root}/resources/testharness.js`);
const start = harness.indexOf("    function sanitize_unpaired_surrogates(str) {");
const end = harness.indexOf("    function sanitize_all_unpaired_surrogates", start);
if (start < 0 || end < 0) throw new Error("Unrecognized testharness version");
// Nova's regular expression parser cannot represent surrogate character ranges.
harness = harness.slice(0, start) + `
function sanitize_unpaired_surrogates(str) {
  let result = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i), next = str.charCodeAt(i + 1);
    if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) result += str[i] + str[++i];
    else if (code >= 0xd800 && code <= 0xdfff) result += "U+" + code.toString(16);
    else result += str[i];
  }
  return result;
}
` + harness.slice(end);
harness = harness.replace("(?:{(.*)}", "(?:\\{(.*)\\}");
function files(directory: string): string[] {
  return readDirSync(directory).flatMap(entry => entry.isDirectory ? files(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
}
const scopes = ["url", "urlpattern", "web-locks", "FileAPI/blob", "FileAPI/file", "xhr/formdata", "console", "webstorage"];
const selected = scopes.flatMap(scope => existsSync(`${root}/${scope}`) ? files(`${root}/${scope}`) : [])
  .filter(path => {
    const relative = path.slice(root.length + 1);
    const storage = /^webstorage\/(defineProperty|missing_arguments|set|storage_(builtins|clear|enumerate|functions_not_overwritten|getitem|in|indexing|key|key_empty_string|length|removeitem|setitem))\.window\.js$/.test(relative);
    return (path.endsWith(".any.js") || storage) && !path.includes("/resources/") && !path.includes("/support/") && !path.includes("/idlharness.") && (!filter || filter.test(relative));
  }).sort();
type Result = { file: string; status: number | string; total: number; passed: number; failures: { name: string; message: string }[]; adapters?: string[] };
async function run(path: string, index: number): Promise<Result> {
  const relative = path.slice(root.length + 1);
  let content = readTextFileSync(path);
  const adapters: string[] = [];
  if (content.includes("new Worker(")) adapters.push("Run the standalone worker fixture as a module worker");
  if (content.includes("fetch(")) adapters.push("Read trusted JSON fixtures as JavaScript literals to preserve lone surrogates");
  if (relative === "web-locks/held.https.any.js") {
    content = content.replaceAll("return lock_release_promise;\n  });", "return lock_release_promise;\n  }).catch(() => {});");
    adapters.push("Handle the intentional uncaught rejection in the CLI host");
  }
  const helpers = content.split("\n").filter(line => line.startsWith("// META: script="))
    .map(line => {
      const script = line.slice(16).trim();
      const resolved = script.startsWith("/") ? `${root}${script}` : new URL(script, `file://${path}`).pathname;
      return readTextFileSync(decodeURIComponent(resolved));
    }).join("\n");
  const script = `${temporary}/${index}.js`;
  writeTextFileSync(script, `
import { readFileSync, existsSync } from "andromeda:fs";
import { exit } from "andromeda:process";
var self = globalThis;
const fixtureLocation = new URL(${JSON.stringify(`file://${path}`)});
var location = {};
for (const key of ["href", "origin", "protocol", "host", "hostname", "port", "pathname", "search", "hash"]) location[key] = fixtureLocation[key];
location.toString = () => location.href;
globalThis.self = self;
globalThis.location = location;
globalThis.window = self;
globalThis.GLOBAL = { isWindow: () => false, isWorker: () => true, isShadowRealm: () => false };
${harness}
setup({ explicit_done: true, output: false });
const deadline = setTimeout(() => { console.error("WPT timed out"); exit(124); }, 12000);
add_completion_callback((tests, status) => {
  clearTimeout(deadline);
  console.log("NATIVE_WPT_RESULT " + JSON.stringify({ status: status.status, total: tests.length,
    passed: tests.filter(test => test.status === 0).length,
    failures: tests.filter(test => test.status !== 0).map(test => ({ name: test.name, message: test.message })) }));
  exit(status.status || tests.some(test => test.status !== 0) ? 1 : 0);
});
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (typeof input === "string") {
    const url = new URL(input, location.href);
    if (url.protocol === "file:" && url.pathname.startsWith(${JSON.stringify(`${root}/`)})) {
      const bytes = readFileSync(decodeURIComponent(url.pathname));
      const response = new Response(bytes);
      if (url.pathname.endsWith(".json")) {
        response.json = async () => Function("return (" + new TextDecoder().decode(bytes) + ");")();
      }
      return Promise.resolve(response);
    }
  }
  return nativeFetch(input, init);
};
const NativeWorker = globalThis.Worker;
globalThis.Worker = class extends NativeWorker {
  constructor(url, options = {}) {
    super(new URL(url, location.href), { ...options, type: "module" });
  }
};
${helpers}
${content}
done();
`);
  const child = new Command(execPath(), { args: ["run", script], env: { ANDROMEDA_STORAGE_DIR: `${temporary}/storage-${index}` }, stdout: "piped", stderr: "piped" }).spawn();
  const timer = setTimeout(() => child.kill(), 16000);
  try {
    const output = await child.output();
    const marker = output.stdout.split("\n").find(line => line.startsWith("NATIVE_WPT_RESULT "));
    if (!marker) return { file: relative, status: "ERROR", total: 0, passed: 0, failures: [{ name: "harness", message: output.stdout + output.stderr }] };
    const result = { file: relative, ...JSON.parse(marker.slice(18)), adapters };
    if (output.code !== 0 && result.status === 0 && !result.failures.length) result.status = "ERROR";
    return result;
  } finally { clearTimeout(timer); removeSync(script); }
}
const results: Result[] = [];
let next = 0;
let exitCode = 1;
try {
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < selected.length) {
      const index = next++;
      let result: Result;
      try { result = await run(selected[index], index); }
      catch (error) { result = { file: selected[index].slice(root.length + 1), status: "ERROR", total: 0, passed: 0, failures: [{ name: "harness", message: String(error) }] }; }
      results.push(result);
      console.log(`${result.file} ${result.passed}/${result.total} ${result.status}`);
      for (const failure of result.failures.slice(0, 5)) console.error(`${failure.name}\n${failure.message}`);
    }
  }));
  const summary = { total: results.reduce((sum, r) => sum + r.total, 0), passed: results.reduce((sum, r) => sum + r.passed, 0), results };
  if (report) writeTextFileSync(report, JSON.stringify(summary, null, 2));
  console.log(`Native Web WPT results ${summary.passed}/${summary.total} across ${results.length} files`);
  exitCode = !results.length || results.some(r => r.status !== 0 || r.failures.length || !r.total) ? 1 : 0;
} finally { removeSync(temporary, { recursive: true }); }
exit(exitCode);
