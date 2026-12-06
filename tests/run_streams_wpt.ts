// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  existsSync,
  mkdirSync,
  readDirSync,
  readFileSync,
  readTextFileSync,
  realPathSync,
  removeSync,
  writeTextFileSync,
} from "andromeda:fs";
import { args as hostArgs, env, execPath, exit } from "andromeda:process";
import { Command } from "andromeda:command";

type Result = {
  file: string;
  status: number | string;
  total: number;
  passed: number;
  failures: { name: string; status: number; message: string }[];
};

const args = hostArgs;
if (!args[0]) {
  console.error(
    "Usage: andromeda run tests/run_streams_wpt.ts WPT_ROOT [FILTER] [--structured-clone-detach]",
  );
  exit(1);
}
const root = realPathSync(args[0]).replace(/\\/g, "/").replace(
  /\/$/,
  "",
);
const filter = args[1] && !args[1].startsWith("--")
  ? new RegExp(args[1])
  : undefined;
const excluded = args.find((argument) => argument.startsWith("--exclude="));
const exclude = excluded
  ? new RegExp(excluded.slice("--exclude=".length))
  : undefined;
const cloneDetach = args.includes("--structured-clone-detach");
const transferFixtures = args.includes("--transfer-fixtures");
const codecFixtures = args.includes("--codec-fixtures");
const urlFixtures = args.includes("--url-fixtures");
function adaptCodecFixture(source: string): string {
  if (!codecFixtures) return source;
  source = source.replaceAll(
    "new WebAssembly.Memory({ shared:true, initial:0, maximum:0 }).buffer.constructor",
    "SharedArrayBuffer",
  )
    .replaceAll(
      "new WebAssembly.Memory({ shared:true, initial:1, maximum:1 }).buffer",
      "new SharedArrayBuffer(65536)",
    );
  return source;
}
const temporary =
  (env.get("TMPDIR") ?? env.get("TEMP") ?? ".") +
  "/andromeda-streams-wpt-" + crypto.randomUUID();
mkdirSync(temporary);

function files(directory: string): string[] {
  return readDirSync(directory).flatMap((entry) => {
    const path = directory + "/" + entry.name;
    return entry.isDirectory ? files(path) : [path];
  });
}

let harness = readTextFileSync(root + "/resources/testharness.js");
const start = harness.indexOf(
  "    function sanitize_unpaired_surrogates(str) {",
);
const end = harness.indexOf(
  "    function sanitize_all_unpaired_surrogates",
  start,
);
if (start < 0 || end < 0) throw new Error("Unrecognized WPT harness version");
// Nova cannot parse surrogate ranges in regular expressions.
harness = harness.slice(0, start) + `
function sanitize_unpaired_surrogates(str) {
  let result = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    const next = str.charCodeAt(i + 1);
    if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      result += str[i] + str[++i];
    } else if (code >= 0xd800 && code <= 0xdfff) {
      result += "U+" + code.toString(16);
    } else result += str[i];
  }
  return result;
}
` + harness.slice(end);
harness = harness.replace("(?:{(.*)}", "(?:\\{(.*)\\}");

async function run(file: string, index: number): Promise<Result> {
  let content = adaptCodecFixture(readTextFileSync(file));
  const relative = file.slice(root.length + 1);
  if (
    cloneDetach &&
    relative === "streams/readable-byte-streams/bad-buffers-and-views.any.js"
  ) {
    // Change only buffer-detachment setup, leaving the stream assertions intact.
    content = content.replace(
      /([\w.]+)\.transfer\(\)/g,
      (_match, buffer) =>
        "structuredClone(" + buffer + ", { transfer: [" + buffer + "] })",
    );
  }
  let fixtureAdapter = codecFixtures
    ? `
if (typeof Array.fromAsync !== "function") {
  Array.fromAsync = async (items) => {
    const result = [];
    for await (const item of items) result.push(item);
    return result;
  };
}
if (typeof Blob.prototype.bytes !== "function") {
  Blob.prototype.bytes = async function() { return new Uint8Array(await this.arrayBuffer()); };
}
const nativeFixtureFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (typeof input === "string" && input.startsWith("/media/")) {
    return Promise.resolve(new Response(readFileSync(${
      JSON.stringify(root)
    } + input)));
  }
  return nativeFixtureFetch(input, init);
};
`
    : "";
  if (urlFixtures) {
    fixtureAdapter += `
const urlFixtureFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (typeof input === "string") {
    const path = new URL(input, ${JSON.stringify("file://" + file)}).pathname;
    if (path.startsWith(${
      JSON.stringify(root + "/")
    }) && existsSync(path)) {
      const bytes = readFileSync(path);
      const response = new Response(bytes);
      if (path.endsWith("/urlpatterntestdata.json")) {
        response.json = async () => Function("return (" + new TextDecoder().decode(bytes) + ");")();
      }
      return Promise.resolve(response);
    }
  }
  return urlFixtureFetch(input, init);
};
`;
  }
  if (file.endsWith(".html")) {
    const scripts = Array.from(
      content.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g),
    );
    content = scripts.map((match) => {
      const source = /src="([^"]+)"/.exec(match[1])?.[1];
      if (!source) return match[2];
      if (source.includes("testharness")) return "";
      const path = source.startsWith("/")
        ? root + source
        : new URL(source, "file://" + file).pathname;
      return adaptCodecFixture(readTextFileSync(path));
    }).join("\n");
    // These fixtures exercise local transfers through an asynchronous message adapter.
    fixtureAdapter = `
const fixtureEvents = new EventTarget();
globalThis.addEventListener = fixtureEvents.addEventListener.bind(fixtureEvents);
globalThis.removeEventListener = fixtureEvents.removeEventListener.bind(fixtureEvents);
globalThis.postMessage = (value, _origin, transfer) => {
  const data = structuredClone(value, { transfer });
  setTimeout(() => {
    const event = new Event("message");
    Object.defineProperty(event, "data", { value: data });
    Object.defineProperty(event, "ports", { value: [] });
    fixtureEvents.dispatchEvent(event);
  }, 0);
};
`;
  }
  const helpers = content.split("\n").filter((line) =>
    line.startsWith("// META: script=")
  ).map(
    (line) => {
      const script = line.slice("// META: script=".length).trim();
      const url = script.startsWith("/")
        ? new URL("file://" + root + script)
        : new URL(script, "file://" + file);
      let path = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
      return adaptCodecFixture(readTextFileSync(path));
    },
  ).join("\n");
  const script = temporary + "/" + index + ".js";
  const source = `
var self = globalThis;
var location = { search: "", href: ${JSON.stringify("file://" + file)} };
${harness}
setup({ explicit_done: true, output: false });
const deadline = setTimeout(() => { console.error("WPT timed out"); exit(124); }, 10000);
add_completion_callback((tests, status) => {
  clearTimeout(deadline);
  const result = {
    status: status.status,
    total: tests.length,
    passed: tests.filter(test => test.status === 0).length,
    failures: tests.filter(test => test.status !== 0).map(test => ({ name: test.name, status: test.status, message: test.message }))
  };
  console.log("WPT_RESULT " + JSON.stringify(result));
  exit(status.status || result.failures.length ? 1 : 0);
});
${fixtureAdapter}
${helpers}
${content}
done();
`;
  writeTextFileSync(script, source);
  const child = new Command(execPath(), {
    args: ["run", script],
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const deadline = setTimeout(() => child.kill(), 15000);
  try {
    const output = await child.output();
    const line = output.stdout.split("\n").find((line) =>
      line.startsWith("WPT_RESULT ")
    );
    if (!line) {
      return {
        file: relative,
        status: "ERROR",
        total: 0,
        passed: 0,
        failures: [{
          name: "harness",
          status: 1,
          message: output.stdout + output.stderr,
        }],
      };
    }
    const result: Result = { file: relative, ...JSON.parse(line.slice(11)) };
    if (output.code !== 0 && !result.failures.length && result.status === 0) {
      result.status = "ERROR";
    }
    return result;
  } finally {
    clearTimeout(deadline);
    removeSync(script);
  }
}

const suiteFiles = [
  "streams",
  "encoding/streams",
  "compression",
  ...(urlFixtures ? ["url", "urlpattern"] : []),
]
  .filter((suite) => existsSync(root + "/" + suite))
  .flatMap((suite) => files(root + "/" + suite));
const selected = suiteFiles.filter((file) => {
  const relative = file.slice(root.length + 1);
  if (
    relative.startsWith("url/") &&
    !/^url\/(url-searchparams|urlsearchparams-[^/]+)\.any\.js$/.test(relative)
  ) return false;
  const transferableHTML = transferFixtures &&
    /^streams\/transferable\/(readable-stream|writable-stream|transform-stream|reason)\.html$/
      .test(relative);
  return (file.endsWith(".any.js") || transferableHTML) &&
    !relative.includes("/idlharness.") &&
    (!filter || filter.test(relative)) && (!exclude || !exclude.test(relative));
}).sort();
const results: Result[] = [];
let next = 0;
let exitCode = 1;
try {
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < selected.length) {
      const index = next++;
      const result = await run(selected[index], index);
      results.push(result);
      console.log(result.file + " " + result.passed + "/" + result.total);
      for (const failure of result.failures) {
        console.error(failure.name + "\n" + failure.message);
      }
    }
  }));
  const passed = results.reduce((sum, result) => sum + result.passed, 0);
  const total = results.reduce((sum, result) => sum + result.total, 0);
  console.log(
    "Streams WPT results " + passed + "/" + total + " across " +
      selected.length + " files",
  );
  exitCode = !selected.length || results.some((result) =>
      result.status !== 0 || result.failures.length || !result.total
    )
    ? 1
    : 0;
} finally {
  removeSync(temporary, { recursive: true });
}

exit(exitCode);
