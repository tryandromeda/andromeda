import { format, stack } from "andromeda:console-test";
function equal(actual, expected) {
  if (actual !== expected) throw new Error(`Expected ${expected}, received ${actual}`);
}
function throwsTypeError(action) {
  try { action(); } catch (error) { if (error instanceof TypeError) return; throw error; }
  throw new Error("Expected TypeError");
}
equal(format("%d %i", "12px", "-4.9"), "12 -4");
equal(format("%d", "0x10"), "0");
equal(format("%i", "1e3"), "1");
equal(format("%f", "1.25pixels"), "1.25");
equal(format("%d %f", "bad", "bad"), "NaN NaN");
equal(format("%f", "Infinitytail"), "Infinity");
equal(format("%s", Symbol("label")), "Symbol(label)");
equal(format("%d %f", Symbol(), Symbol()), "NaN NaN");
const parseIntBefore = globalThis.parseInt;
const parseFloatBefore = globalThis.parseFloat;
const stringBefore = globalThis.String;
try {
  globalThis.parseInt = globalThis.parseFloat = globalThis.String = () => { throw new Error("Public override invoked"); };
  equal(format("%d %f %s", "12px", "1.5tail", Symbol("safe")), "12 1.5 Symbol(safe)");
} finally {
  globalThis.parseInt = parseIntBefore;
  globalThis.parseFloat = parseFloatBefore;
  globalThis.String = stringBefore;
}
const marker = {};
let propagated = false;
try { format("%s", { toString() { throw marker; } }); } catch (error) { propagated = error === marker; }
equal(propagated, true);
equal(Object.getPrototypeOf(console) === Object.prototype, false);
equal(Object.getPrototypeOf(Object.getPrototypeOf(console)), Object.prototype);
equal(Object.keys(Object.getPrototypeOf(console)).length, 0);
equal(console.table.length, 0);
equal(console.dir.length, 0);
throwsTypeError(() => console.dir({}, true));
throwsTypeError(() => console.table([], null));
throwsTypeError(() => console.table([], "name"));
throwsTypeError(() => console.table([], { length: 1, 0: "name" }));
let closed = false;
throwsTypeError(() => console.table([], { *[Symbol.iterator]() { try { yield Symbol(); } finally { closed = true; } } }));
equal(closed, true);
let converted = false;
console.time("printer");
console.timeLog("printer", "%s", { toString() { converted = true; return "unexpected"; } });
console.timeEnd("printer");
equal(converted, false);

const large = format(new Uint8Array(10000));
equal(large.includes("9900 more items"), true);
equal(large.length < 1000, true);

function outerTrace() { return innerTrace(); }
function innerTrace() { return stack(); }
const trace = outerTrace();
equal(trace.includes("at innerTrace"), true);
equal(trace.includes("at outerTrace"), true);
equal(trace.includes("andromeda:console"), false);
