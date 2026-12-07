function assert(condition, message = "Assertion failed") { if (!condition) throw new Error(message); }
function equal(actual, expected) { assert(actual === expected, `Expected ${expected}, received ${actual}`); }
function throwsTypeError(action) {
  try { action(); } catch (error) { assert(error instanceof TypeError); return; }
  throw new Error("Expected TypeError");
}
const params = new URLSearchParams("a=1&b=2");
const visited = [];
params.forEach((value, key, parent) => {
  assert(parent === params, "forEach must pass its original receiver");
  visited.push(`${key}=${value}`);
  if (key === "a") { params.delete("b"); params.append("c", "3"); }
});
equal(visited.join("&"), "a=1&c=3");
equal(URLSearchParams.prototype[Symbol.iterator], URLSearchParams.prototype.entries);
const iterator = params.entries();
while (!iterator.next().done) {}
params.append("d", "4");
equal(iterator.next().done, true);
const overridden = new URLSearchParams("a=1");
overridden[Symbol.iterator] = function* () { yield ["custom", "yes"]; };
equal(new URLSearchParams(overridden).toString(), "custom=yes");
const order = [];
new URLSearchParams({ *[Symbol.iterator]() {
  yield ["a", { toString() { order.push("convert"); return "1"; } }];
  order.push("resume");
} });
equal(order.join(","), "convert,resume");
let closed = false;
throwsTypeError(() => new URLSearchParams({ *[Symbol.iterator]() { try { yield ["only"]; } finally { closed = true; } } }));
assert(closed, "Failed sequence conversion must close the outer iterator");
let innerClosed = false;
closed = false;
throwsTypeError(() => new URLSearchParams({ *[Symbol.iterator]() {
  try { yield { *[Symbol.iterator]() { try { yield "name"; yield Symbol(); } finally { innerClosed = true; } } }; }
  finally { closed = true; }
} }));
assert(innerClosed && closed, "A failed value conversion must close both iterators");
const nullable = new URLSearchParams("a=null&a=other");
assert(nullable.has("a", null));
nullable.delete("a", null);
equal(nullable.toString(), "a=other");
throwsTypeError(() => new URL("https://example.test/", null));
equal(URL.canParse("https://example.test/", null), false);
throwsTypeError(() => URL.revokeObjectURL());
const url = new URL("https://example.test/path");
url.search = "?";
equal(url.href, "https://example.test/path?");
url.hash = "#";
equal(url.href, "https://example.test/path?#");
url.host = "second.test:81garbage";
equal(url.host, "second.test:81");
url.hostname = "third.test:99";
equal(url.hostname, "second.test");
url.pathname = "/a\\b";
equal(url.pathname, "/a/b");
equal(decodeURI("%2f%3F%23"), "%2f%3F%23");
equal(decodeURIComponent("%2f%3F%23"), "/?#");
for (const encode of [encodeURI, encodeURIComponent]) {
  let threw = false;
  try { encode("\ud800"); } catch (error) { threw = error instanceof URIError; }
  assert(threw, "Encoding a lone surrogate must fail");
}
const blob = new Blob(["hello"], { type: "text/plain" });
throwsTypeError(() => URL.createObjectURL(Object.create(Blob.prototype)));
Object.defineProperty(blob, "arrayBuffer", { value() { throw new Error("Public method invoked"); } });
Object.defineProperty(blob, "type", { value: "forged/type" });
Object.setPrototypeOf(blob, null);
const objectUrl = URL.createObjectURL(blob);
const snapshot = globalThis.__andromeda_blob_store.get(`${objectUrl}#fragment`);
equal(snapshot.type, "text/plain");
const bytes = new Uint8Array(await snapshot.arrayBuffer());
equal(bytes.length, 5);
equal(bytes[0], 104);
URL.revokeObjectURL(`${objectUrl}#fragment`);
equal(globalThis.__andromeda_blob_store.get(objectUrl), undefined);

for (const suffix of ["", "#fragment"]) {
  const opaque = new URL(`data:space    ?test${suffix}`);
  opaque.searchParams.delete("test");
  equal(opaque.pathname, "space   %20");
  equal(opaque.href, `data:space   %20${suffix}`);
}

const firstIterator = params.entries();
const secondIterator = params.keys();
equal(Object.getPrototypeOf(firstIterator), Object.getPrototypeOf(secondIterator));
equal(Object.getPrototypeOf(Object.getPrototypeOf(firstIterator)), Iterator.prototype);
equal(Object.hasOwn(firstIterator, "next"), false);
equal(Object.hasOwn(firstIterator, Symbol.iterator), false);
equal(firstIterator[Symbol.iterator](), firstIterator);
throwsTypeError(() => firstIterator.next.call({}));
throwsTypeError(() => firstIterator.next.call(new URLSearchParams()));

const dictionaryReads = [];
new URLPattern(new Proxy({}, { get(target, key) { dictionaryReads.push(key); return undefined; } }));
equal(dictionaryReads.join(","), "baseURL,hash,hostname,password,pathname,port,protocol,search,username");
const dictionaryResult = new URLPattern({ pathname: "/:id" }).exec({ pathname: "/hello", protocol: "https" });
equal(Object.keys(dictionaryResult).join(","), "hash,hostname,inputs,password,pathname,port,protocol,search,username");
equal(Object.keys(dictionaryResult.pathname).join(","), "groups,input");
equal(Object.keys(dictionaryResult.inputs[0]).join(","), "pathname,protocol");

function customTarget(onPrototype) {
  const target = (function Target() {}).bind(undefined);
  Object.defineProperty(target, "prototype", { get: onPrototype });
  return target;
}
function throwsExactly(action, expected) {
  try { action(); } catch (error) { equal(error, expected); return; }
  throw new Error("Expected the original exception");
}
const prototypeFailure = {};
let constructorEvents = [];
const throwingTarget = customTarget(() => { constructorEvents.push("prototype"); throw prototypeFailure; });
throwsExactly(() => Reflect.construct(URL, [{ toString() { constructorEvents.push("url"); return "not a URL"; } }], throwingTarget), prototypeFailure);
equal(constructorEvents.join(","), "url,prototype");
constructorEvents = [];
const conversionFailure = {};
throwsExactly(() => Reflect.construct(URL, [{ toString() { constructorEvents.push("url"); throw conversionFailure; } }], throwingTarget), conversionFailure);
equal(constructorEvents.join(","), "url");
constructorEvents = [];
throwsExactly(() => Reflect.construct(URLSearchParams, [{
  get [Symbol.iterator]() {
    constructorEvents.push("iterator");
    return function* () { yield ["a", { toString() { constructorEvents.push("value"); return "1"; } }]; };
  },
}], throwingTarget), prototypeFailure);
equal(constructorEvents.join(","), "iterator,value,prototype");
constructorEvents = [];
throwsTypeError(() => Reflect.construct(URLSearchParams, [[["a"]]], throwingTarget));
equal(constructorEvents.length, 0);
constructorEvents = [];
throwsExactly(() => Reflect.construct(URLPattern, [{ get pathname() { constructorEvents.push("pathname"); return "("; } }, {
  get ignoreCase() { constructorEvents.push("options"); return true; },
}], throwingTarget), prototypeFailure);
equal(constructorEvents.join(","), "pathname,options,prototype");
const successPrototype = {};
let urlConversions = 0;
const urlArgument = { toString() { urlConversions++; return "https://example.test/"; } };
const successfulTarget = customTarget(() => {
  urlArgument.toString = () => { throw new Error("Repeated URL conversion"); };
  return successPrototype;
});
const customURL = Reflect.construct(URL, [urlArgument], successfulTarget);
equal(Object.getPrototypeOf(customURL), successPrototype);
equal(urlConversions, 1);
const originalArrayIterator = Array.prototype[Symbol.iterator];
try {
  const target = customTarget(() => {
    Array.prototype[Symbol.iterator] = () => { throw new Error("Repeated iterable conversion"); };
    return successPrototype;
  });
  const result = Reflect.construct(URLSearchParams, [[["a", "1"]]], target);
  equal(Object.getPrototypeOf(result), successPrototype);
} finally {
  Array.prototype[Symbol.iterator] = originalArrayIterator;
}
