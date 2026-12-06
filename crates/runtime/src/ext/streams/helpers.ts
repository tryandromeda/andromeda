// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type Deferred<T = any> = {
  promise: Promise<T>;
  resolve(value?: T): void;
  reject(reason: unknown): void;
  settled: boolean;
};
type Algorithm = ((...args: any[]) => any) | undefined;

const NativePromise = Promise;
const promiseThen = Promise.prototype.then;
const apply = Reflect.apply;
const promiseResolve = Promise.resolve.bind(Promise);
const promiseReject = Promise.reject.bind(Promise);
const transferBuffer = __andromeda__.internal_transfer_array_buffer;
const detachedBuffer = __andromeda__.internal_is_detached_array_buffer;
const signalAborted = __andromeda__.internal_abort_signal_aborted;
const signalReason = __andromeda__.internal_abort_signal_reason;
const addAbortAlgorithm = __andromeda__.internal_abort_signal_add;
const removeAbortAlgorithm = __andromeda__.internal_abort_signal_remove;
// Pending operations stay live when callers retain only chained promises.
const pendingStreamPromises = new WeakSet<Promise<any>>();
const pendingStreamOperations = new Map<Promise<any>, object>();
function retainStreamOperation<T>(
  promise: Promise<T>,
  owner: object,
): Promise<T> {
  if (pendingStreamPromises.has(promise)) {
    pendingStreamOperations.set(promise, owner);
  }
  return promise;
}
const internal = {};
const noop = () => {};

function upon(
  promise: Promise<any>,
  fulfilled: Algorithm,
  rejected: Algorithm = noop,
): void {
  promiseThen.call(promise, fulfilled, rejected);
}

function deferred<T = any>(handled = false): Deferred<T> {
  let resolve!: (value: any) => void;
  let reject!: (reason: unknown) => void;
  const result: Deferred<T> = {
    promise: new NativePromise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    }),
    resolve(value?: T) {
      result.settled = true;
      pendingStreamPromises.delete(result.promise);
      pendingStreamOperations.delete(result.promise);
      resolve(value);
    },
    reject(reason: unknown) {
      result.settled = true;
      pendingStreamPromises.delete(result.promise);
      pendingStreamOperations.delete(result.promise);
      reject(reason);
    },
    settled: false,
  };
  pendingStreamPromises.add(result.promise);
  if (handled) upon(result.promise, undefined, noop);
  return result;
}

function failed(reason: unknown): Promise<never> {
  return promiseReject(reason);
}
function object(value: any): boolean {
  return value !== null &&
    (typeof value === "object" || typeof value === "function");
}
function dictionary(value: any): any {
  if (value == null) return {};
  if (!object(value)) throw new TypeError("Expected a dictionary");
  return value;
}
function method(value: any, name: string | symbol): Algorithm {
  const callback = value[name];
  if (callback === undefined) return undefined;
  if (typeof callback !== "function") {
    throw new TypeError(String(name) + " must be callable");
  }
  return callback;
}
function call(
  callback: Algorithm,
  receiver: any,
  args: any[] = [],
): Promise<any> {
  try {
    return promiseResolve(
      callback === undefined ? undefined : apply(callback, receiver, args),
    );
  } catch (error) {
    return failed(error);
  }
}
function highWaterMark(value: any, fallback: number): number {
  const number = value === undefined ? fallback : Number(value);
  if (Number.isNaN(number) || number < 0) {
    throw new RangeError("Invalid high water mark");
  }
  return number;
}
function integer(value: any): number {
  const number = Number(value);
  if (
    !Number.isFinite(number) || number < 0 || number > Number.MAX_SAFE_INTEGER
  ) throw new TypeError("Invalid byte count");
  return Math.floor(number);
}
function enumString(value: any, allowed: string[]): string {
  if (typeof value === "symbol") {
    throw new TypeError("Invalid enumeration value");
  }
  const string = String(value);
  if (!allowed.includes(string)) {
    throw new TypeError("Invalid enumeration value");
  }
  return string;
}
function required<T>(map: WeakMap<object, T>, receiver: any): T {
  const state = object(receiver) ? map.get(receiver) : undefined;
  if (!state) throw new TypeError("Incompatible stream receiver");
  return state;
}
function replaceRejected(state: any, key: string, reason: unknown): void {
  if (state[key].settled) state[key] = deferred(true);
  state[key].reject(reason);
}
function all(promises: Promise<any>[]): Promise<void> {
  const result = deferred<void>();
  let pending = promises.length;
  if (!pending) result.resolve();
  promises.forEach((promise) =>
    upon(promise, () => {
      if (--pending === 0) result.resolve();
    }, (reason) => result.reject(reason))
  );
  return result.promise;
}

function record<T extends object>(value: T): T {
  return Object.assign(Object.create(null), value);
}
function mapped(promise: Promise<any>, kind: string): Promise<any> {
  const result = deferred();
  upon(
    promise,
    (value) => result.resolve(record({ kind, result: value })),
    (reason) => result.reject(reason),
  );
  return result.promise;
}
