function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function equal(actual: unknown, expected: unknown, message: string) { assert(Object.is(actual, expected), `${message}. Expected ${String(expected)}, got ${String(actual)}`); }
function throws(action: () => unknown, expected = TypeError) { let thrown = false; try { action(); } catch (error) { thrown = true; assert(error instanceof expected, "Unexpected exception"); } assert(thrown, "Expected an exception"); }

const iterable = new Blob(new Set(["ab", "cd"]));
equal(await iterable.text(), "abcd", "Blob accepts arbitrary iterables");
throws(() => new Blob(null as any));
throws(() => new Blob({ length: 1, 0: "wrong" } as any));
equal(new Blob(undefined).size, 0, "Undefined parts default to an empty sequence");
const sentinel = {};
let closed = false;
try { new Blob({ *[Symbol.iterator]() { try { yield { toString() { throw sentinel; } }; } finally { closed = true; } } } as any); } catch (error) { equal(error, sentinel, "Blob propagates conversion exceptions"); }
assert(closed, "Abrupt part conversion closes the iterator");
const buffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
equal(JSON.stringify([...await new Blob([new Uint16Array(buffer, 2, 1)]).bytes()]), "[3,4]", "TypedArray parts respect byteLength");
equal(JSON.stringify([...await new Blob([new DataView(buffer, 3, 2)]).bytes()]), "[4,5]", "DataView parts respect bounds");
equal(await new Blob(["\ufeffhello"]).text(), "hello", "Blob text decoding strips a UTF-8 BOM");
equal(new Blob(["abc"]).slice(0, null as any).size, 0, "Null slice end converts to zero");
equal(new Blob(["abc"]).slice(0, undefined, null as any).type, "null", "Null content type converts to a string");
new Blob([], { get lastModified() { throw new Error("Blob must ignore unknown options"); } } as any);
const order: string[] = [];
new Blob({ *[Symbol.iterator]() { order.push("parts"); yield { toString() { order.push("part-string"); return "x"; } }; } } as any, { get type() { order.push("type"); return "text/plain"; } });
equal(order.join(","), "parts,part-string,type", "Constructor conversions follow argument order");
const file = new File(["data"], "test.txt", { lastModified: 12.9 });
equal(file.lastModified, 12, "File lastModified uses integer conversion");
assert(file instanceof Blob, "File inherits Blob");
equal(await Blob.prototype.text.call(file), "data", "Borrowed Blob methods accept File payloads");
equal(Object.getPrototypeOf(File), Blob, "File constructor inherits Blob constructor");
const byob = new Blob([new Uint8Array([1, 2, 3])]).stream().getReader({ mode: "byob" });
const chunk = await byob.read(new Uint8Array(5));
equal(JSON.stringify([...chunk.value!]), "[1,2,3]", "Blob streams support BYOB reads");
assert((await byob.read(new Uint8Array(1))).done, "Blob byte streams close");
const fd = new FormData();
fd.append("file", file);
equal(fd.get("file"), file, "FormData retains File identity");
equal(fd.getAll("file")[0], file, "FormData getAll retains File identity");
const iter = fd.entries();
equal(iter.next().value![1], file, "FormData iteration retains File identity");
fd.append("later", "yes");
equal(iter.next().value![0], "later", "FormData iterators observe appends");
assert(iter.next().done, "Iterator completes");
fd.append("too-late", "no");
assert(iter.next().done, "Completed iterators stay completed");
const seen: string[] = [];
const live = new FormData(); live.append("a", "1");
live.forEach((value, key, owner) => { equal(owner, live, "forEach passes the original receiver"); seen.push(key); if (key === "a") live.append("b", "2"); });
equal(seen.join(","), "a,b", "forEach observes mutations");
fd.set("file", file, "renamed.txt");
assert(fd.get("file") !== file, "Explicit filename creates a new File");
equal((fd.get("file") as File).name, "renamed.txt", "Filename override is retained");
console.log("Native Blob, File and FormData checks passed");
throws(() => new FormData().append("name", "text", undefined));
throws(() => new FormData().set("name", "text", undefined));
equal(FormData.prototype[Symbol.iterator], FormData.prototype.entries, "Default iteration aliases entries");
const iteratorPrototype = Object.getPrototypeOf(new FormData().entries());
equal(Object.prototype.toString.call(new FormData().entries()), "[object FormData Iterator]", "Iterator tag follows WebIDL");
equal(Reflect.ownKeys(new FormData().entries()).length, 0, "Iterator methods live on the shared prototype");
equal(Object.getPrototypeOf(new FormData().entries()), iteratorPrototype, "FormData iterators share a prototype");
const decimal = new Blob(["abcd"]);
equal(await decimal.slice(1.5).text(), "cd", "Slice Clamp rounds halves to even");
equal(await decimal.slice(2.5).text(), "cd", "Slice Clamp uses even ties");
const detached = new Uint8Array([1, 2]);
structuredClone(detached.buffer, { transfer: [detached.buffer] });
equal(new Blob([detached]).size, 0, "Detached buffer parts contribute no bytes");
const textReader = new Blob(["text", " stream"]).textStream().getReader();
let streamedText = "";
while (true) { const result = await textReader.read(); if (result.done) break; streamedText += result.value; }
equal(streamedText, "text stream", "textStream emits UTF-8 text");
