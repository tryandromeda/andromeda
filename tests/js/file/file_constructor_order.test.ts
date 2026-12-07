function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function same(actual: unknown, expected: unknown, message: string) { assert(Object.is(actual, expected), `${message}. Expected ${String(expected)}, received ${String(actual)}`); }
const order: string[] = [];
const bytes = new Uint8Array([65]);
const next = (function() {}).bind(null);
Object.defineProperty(next, "prototype", { get() { order.push("prototype"); bytes[0] = 66; return Blob.prototype; } });
const blob = Reflect.construct(Blob, [{ *[Symbol.iterator]() { order.push("iterator"); yield bytes; yield { toString() { order.push("part"); return "!"; } }; } }, { get type() { order.push("options"); return "TEXT/PLAIN"; } }], next);
same(order.join(","), "iterator,part,options,prototype", "Blob converts arguments before prototype lookup");
same(await blob.text(), "B!", "Buffer bytes are copied after prototype lookup");
same(blob.type, "text/plain", "Blob options are normalized");
const sentinel = {};
let protoRead = false;
const throwingTarget = (function() {}).bind(null);
Object.defineProperty(throwingTarget, "prototype", { get() { protoRead = true; throw new Error("Prototype should not run"); } });
try { Reflect.construct(Blob, [[{ toString() { throw sentinel; } }]], throwingTarget); throw new Error("Expected conversion failure"); } catch (error) { same(error, sentinel, "Part conversion fails before prototype lookup"); }
same(protoRead, false, "Failed conversion does not read the new target prototype");
const fileOrder: string[] = [];
const source = new Uint8Array([67]);
const fileTarget = (function() {}).bind(null);
Object.defineProperty(fileTarget, "prototype", { get() { fileOrder.push("prototype"); source[0] = 68; return File.prototype; } });
const file = Reflect.construct(File, [{ *[Symbol.iterator]() { fileOrder.push("parts"); yield source; } }, { toString() { fileOrder.push("name"); return "data.txt"; } }, { get lastModified() { fileOrder.push("modified"); return 1.9; }, get type() { fileOrder.push("type"); return "TEXT/PLAIN"; } }], fileTarget);
same(fileOrder.join(","), "parts,name,modified,type,prototype", "File converts parts, name and options before prototype lookup");
same(await file.text(), "D", "File copies bytes after prototype lookup");
same(file.lastModified, 1, "File timestamp conversion is preserved");
console.log("Blob and File constructor ordering checks passed");
