import { exit } from "andromeda:process";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
function throws(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    assert(error instanceof TypeError, "Expected TypeError");
    return;
  }
  throw new Error("Expected an exception");
}
const watchdog = setTimeout(() => {
  console.error("URL tests timed out");
  exit(1);
}, 10000);
try {
  const pattern = new URLPattern("https://:sub.example.test/users/:id");
  const match = pattern.exec("https://api.example.test/users/42?x=1");
  assert(
    match?.hostname.groups.sub === "api" && match.pathname.groups.id === "42",
    "Named groups were lost",
  );
  assert(
    !pattern.test("http://api.example.test/users/42"),
    "Protocol mismatch was accepted",
  );
  assert(
    pattern.protocol === "https" && pattern.pathname === "/users/:id",
    "Pattern getters were not canonical",
  );
  assert(
    new URLPattern("../users/:id", "https://example.test/app/base").test(
      "https://example.test/users/5",
    ),
    "Relative pattern failed",
  );
  assert(
    new URLPattern({ pathname: "/Users/:id" }, { ignoreCase: true }).test(
      "https://x.test/users/5",
    ),
    "ignoreCase failed",
  );
  assert(
    new URLPattern({ hostname: "münich.example" }).test(
      "https://xn--mnich-kva.example/",
    ),
    "IDNA canonicalization failed",
  );
  const optional = new URLPattern({ pathname: "/x/:id?" }).exec(
    "https://x.test/x",
  );
  assert(
    optional !== null && optional.pathname.groups.id === undefined,
    "Optional group did not remain unset",
  );
  const emptyOptional = new URLPattern({ pathname: "*{}**?" }).exec({
    pathname: "foobar",
  });
  assert(
    emptyOptional?.pathname.groups["1"] === undefined,
    "Empty optional capture was not unset",
  );
  const explicitEmpty = new URLPattern({ pathname: "/:id(.*)?" }).exec({
    pathname: "/",
  });
  assert(
    explicitEmpty?.pathname.groups.id === "",
    "Consumed prefix lost its empty capture",
  );
  const lookahead = new URLPattern({ pathname: "/:id((?=foo)[a-z]+)" });
  assert(
    lookahead.test({ pathname: "/foo" }) &&
      !lookahead.test({ pathname: "/bar" }),
    "Lookahead expression failed",
  );
  const lookbehind = new URLPattern({ pathname: "/:id((?<=/)foo)" });
  assert(
    lookbehind.exec({ pathname: "/foo" })?.pathname.groups.id === "foo",
    "Lookbehind expression failed",
  );
  const protocolExpression = new URLPattern(
    "(ht(?=tps)tps)://example.test/:id",
  );
  assert(
    protocolExpression.exec("https://example.test/5")?.pathname.groups.id ===
      "5",
    "Protocol regex was not used for URL parsing",
  );
  const setPattern = new URLPattern({ pathname: "/([[a-z]--a])" });
  assert(
    !setPattern.test({ pathname: "/a" }) && setPattern.test({ pathname: "/z" }),
    "Unicode set subtraction failed",
  );
  const dangerousName = new URLPattern({ pathname: "/:__proto__" }).exec({
    pathname: "/safe",
  })!;
  assert(
    Object.getPrototypeOf(dangerousName.pathname.groups) === Object.prototype &&
      dangerousName.pathname.groups["__proto__"] === "safe",
    "Capture name changed the result prototype",
  );
  assert(
    new URLPattern({ pathname: "/x/:id([0-9]+)" }).hasRegExpGroups,
    "Custom regex was not reported",
  );
  assert(
    !new URLPattern({ pathname: "/x/:id" }).hasRegExpGroups,
    "Wildcard was reported as a custom regex",
  );
  assert(
    new URLPattern().exec("invalid") === null,
    "Invalid match URL did not return null",
  );
  throws(() => new URLPattern("/relative"));
  throws(() => new URLPattern({ pathname: "/x" }, "https://x.test/"));
  throws(() => new URLPattern({ pathname: "(" }));
  throws(() => URLPattern.prototype.test.call({}, "https://x.test/"));
  throws(() => new URLPattern({}, undefined as any, { ignoreCase: true }));
  const worker = new Worker(new URL("./pattern.worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    const result = await new Promise<any>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent) => resolve(event.data);
      worker.onerror = (event: ErrorEvent) => reject(new Error(event.message));
    });
    assert(
      result.sub === "api" && result.id === "42",
      "URLPattern failed in worker",
    );
  } finally {
    worker.terminate();
  }
  console.log("URL checks passed");
} finally {
  clearTimeout(watchdog);
}
