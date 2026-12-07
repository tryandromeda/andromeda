function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function throws(action: () => unknown) {
  try { action(); } catch (error) { assert(error instanceof TypeError, "Expected TypeError"); return; }
  throw new Error("Expected TypeError");
}
const storage = sessionStorage;
storage.clear();
assert(storage === sessionStorage, "Storage must preserve identity");
assert(storage.getItem === storage.getItem, "Storage methods must preserve identity");
assert(storage.constructor === Storage, "Storage constructor property must be unchanged");
const getItem = storage.getItem;
throws(() => getItem("x"));
storage.setItem("first", "1"); storage.setItem("second", "2"); storage.setItem("first", "3");
assert(storage.key(0) === "first" && storage.key(1) === "second", "Updating a value must preserve key order");
assert(Storage.prototype.getItem.call(storage, "first") === "3", "Prototype calls must accept Storage receivers");
storage["\uD800"] = "\uDC00";
assert(storage.getItem("\uD800") === "\uDC00", "Storage must preserve UTF-16 code units");
assert(Object.keys(storage).includes("\uD800"), "Storage enumeration must preserve UTF-16 names");
storage.setItem("getItem", "hidden");
assert(typeof storage.getItem === "function", "Prototype operations must hide colliding names");
assert(Storage.prototype.getItem.call(storage, "getItem") === "hidden", "Colliding storage keys must remain accessible");
const symbol = Symbol("symbol");
(storage as any)[symbol] = 42;
assert(Reflect.ownKeys(storage).includes(symbol), "Own symbols must be enumerated");
assert((storage as any)[symbol] === 42, "Symbol properties must round-trip");
assert(delete (storage as any)[symbol] && !(symbol in storage), "Symbol properties must be deleted");
Object.defineProperty(storage, "defined", { value: "value", configurable: true });
assert(storage.getItem("defined") === "value", "DefineProperty must invoke the named setter");
Object.defineProperty(storage, "nonconfigurableRequest", { value: "stored" });
assert(storage.getItem("nonconfigurableRequest") === "stored", "Named setter must accept descriptor defaults");
assert(Object.getOwnPropertyDescriptor(storage, "nonconfigurableRequest")?.configurable === true, "Virtual storage properties remain configurable");
const other: Record<string, unknown> = {};
Reflect.set(storage, "forwarded", "other", other);
assert(other.forwarded === "other" && storage.getItem("forwarded") === null, "Set must honor a different receiver");
delete (storage as any).getItem;
assert(Storage.prototype.getItem.call(storage, "getItem") === "hidden", "Deleting a hidden named property must not remove its stored value");
assert(!Reflect.preventExtensions(storage), "Legacy Storage objects cannot be made non-extensible");
assert(storage.key(4294967296) === storage.key(0), "key must convert its index with ToUint32");
throws(() => (storage as any).setItem("x"));
throws(() => storage.setItem(Symbol() as any, "x"));
storage.clear();
console.log("Native Web Storage checks passed");
