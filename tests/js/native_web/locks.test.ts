function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
async function rejects(promise: Promise<unknown>, expected: unknown) {
  try { await promise; } catch (error) {
    assert(error === expected || (error as Error).name === expected, `Unexpected rejection ${error}`);
    return;
  }
  throw new Error("Expected rejection");
}
const manager = navigator.locks;
let synchronous = true;
const first = manager.request("native-order", () => assert(!synchronous, "Lock callbacks must be asynchronous"));
synchronous = false;
await first;
const order: number[] = [];
let unlock!: () => void;
const held = manager.request("native-fairness", () => new Promise<void>(resolve => unlock = resolve));
await new Promise(resolve => setTimeout(resolve, 0));
const pending = manager.request("native-fairness", () => order.push(1));
const shared = manager.request("native-fairness", { mode: "shared" }, () => order.push(2));
unlock();
await Promise.all([held, pending, shared]);
assert(order.join() === "1,2", "An exclusive waiter must not be bypassed");
const reason = { exact: "reason" };
const controller = new AbortController();
let release!: () => void;
const blocker = manager.request("native-abort", () => new Promise<void>(resolve => release = resolve));
await new Promise(resolve => setTimeout(resolve, 0));
let called = false;
const aborted = manager.request("native-abort", { signal: controller.signal }, () => called = true);
controller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
controller.abort(reason);
await rejects(aborted, reason);
assert(!called, "Aborted requests must not call their callback");
release();
await blocker;
const thrown = {};
await rejects(manager.request("native-getter", { get mode() { throw thrown; } }, () => {}), thrown);
await rejects(manager.request("native-signal", { signal: {} as AbortSignal }, () => {}), "TypeError");
await rejects(manager.request("native-signal", { signal: null as unknown as AbortSignal }, () => {}), "TypeError");
const weirdName = "native-\uD800";
await manager.request(weirdName, lock => assert(lock?.name === weirdName, "Lock names must preserve lone surrogates"));
let releaseStolen!: () => void;
const stolen = manager.request("native-steal", () => new Promise<void>(resolve => releaseStolen = resolve));
const stolenChecked = rejects(stolen, "AbortError");
await new Promise(resolve => setTimeout(resolve, 0));
await manager.request("native-steal", { steal: true }, () => {});
await stolenChecked;
releaseStolen();
const options: string[] = [];
await manager.request("native-options", {
  get ifAvailable() { options.push("ifAvailable"); return 1 as unknown as boolean; },
  get mode() { options.push("mode"); return "exclusive"; },
  get signal() { options.push("signal"); return undefined; },
  get steal() { options.push("steal"); return false; },
}, lock => assert(lock !== null, "Boolean options must use truthiness"));
assert(options.join() === "ifAvailable,mode,signal,steal", "Dictionary conversion must follow member order");
console.log("Native Web Locks checks passed");
