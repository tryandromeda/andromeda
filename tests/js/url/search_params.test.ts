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
const query = new URLSearchParams({ q: "a b~*", unicode: "é💙" });
assert(
  query.toString() === "q=a+b%7E*&unicode=%C3%A9%F0%9F%92%99",
  "Incorrect form encoding",
);
assert(
  new URLSearchParams("q=é&invalid=%2s&utf8=%ff").get("q") === "é",
  "Literal Unicode was damaged",
);
assert(
  new URLSearchParams("q=%2s").get("q") === "%2s",
  "Invalid percent escape was consumed",
);
assert(
  new URLSearchParams("q=%ff").get("q") === "\ufffd",
  "Invalid UTF-8 was not replaced",
);
assert(
  new URLSearchParams(query).toString() === query.toString(),
  "Copy constructor failed",
);
assert(
  new URLSearchParams(new Map([["a", "1"]])).toString() === "a=1",
  "Iterable constructor failed",
);
assert(
  new URLSearchParams(42 as any).toString() === "42=",
  "Scalar constructor failed",
);
throws(() => new URLSearchParams(Symbol() as any));
throws(() => new URLSearchParams([["a"]] as any));
throws(() => new URLSearchParams(["ab"] as any));
const surrogates = new URLSearchParams({ ["x\ud800"]: "1", ["x\udc00"]: "2" });
assert(
  surrogates.toString() === "x%EF%BF%BD=2",
  "Record keys did not normalize or merge",
);
const sorted = new URLSearchParams("ﬃ=1&🌈=2&🌈=3");
sorted.sort();
assert(
  sorted.toString() === "%F0%9F%8C%88=2&%F0%9F%8C%88=3&%EF%AC%83=1",
  "Sort did not use stable UTF-16 order",
);
const url = new URL("https://example.test/?a=1&b=2");
const params = url.searchParams;
const iterator = params.entries();
const first = iterator.next().value!;
first[1] = "changed";
assert(params.get("a") === "1", "Iterator exposed internal pairs");
url.search = "?c=3&d=4";
assert(
  iterator.next().value![0] === "d",
  "Iterator did not observe replaced query",
);
assert(iterator.next().done, "Iterator did not finish");
params.append("e", "5");
assert(iterator.next().done, "Completed iterator resumed after append");
params.append("f", {
  toString() {
    url.search = "?live=yes";
    return "6";
  },
} as any);
assert(
  url.search === "?live=yes&f=6",
  "Argument conversion lost a live URL mutation",
);
params.toString = () => "forged";
params.append("g", "7");
assert(
  url.search === "?live=yes&f=6&g=7",
  "URL synchronization invoked a public override",
);
const opaque = new URL("data:space    ?test#hash");
opaque.searchParams.delete("test");
assert(opaque.href === "data:space   %20#hash", "Opaque URL path was damaged");
throws(() => URLSearchParams.prototype.append.call({}, "a", "b"));
throws(() => (URLSearchParams.prototype.get as any).call(params));
throws(() =>
  Object.getOwnPropertyDescriptor(URLSearchParams.prototype, "size")!.get!.call(
    {},
  )
);
let jsonHookCalled = false;
Object.defineProperty(Object.prototype, "toJSON", {
  configurable: true,
  value() {
    jsonHookCalled = true;
    return "forged";
  },
});
try {
  assert(
    new URLSearchParams("q=1").toString() === "q=1",
    "Internal form serialization used a public JSON hook",
  );
  assert(
    new URLPattern({ pathname: "/safe/:id" }).test({ pathname: "/safe/1" }),
    "Internal pattern serialization used a public JSON hook",
  );
  assert(!jsonHookCalled, "URL APIs invoked an inherited JSON hook");
} finally {
  delete (Object.prototype as any).toJSON;
}
console.log("URL checks passed");
