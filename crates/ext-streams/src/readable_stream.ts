// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Readable streams retain values in their realm, including object identities.
type ReadRequest = Deferred<{ value: any; done: boolean }>;
function readRequest(publicResult: boolean, state: ReadState): ReadRequest {
  const request = deferred();
  const resolve = request.resolve;
  request.resolve = (value) => {
    const settle = () => resolve(publicResult ? value : record(value));
    if (state.settlements) state.settlements.push(settle);
    else settle();
  };
  return request;
}
type Reader = {
  stream?: ReadState;
  byob: boolean;
  requests: ReadRequest[];
  closed: Deferred;
};
type PullInto = {
  buffer: ArrayBuffer;
  bufferLength: number;
  offset: number;
  capacity: number;
  filled: number;
  minimum: number;
  element: number;
  construct: (
    buffer: ArrayBuffer,
    offset: number,
    bytes: number,
  ) => ArrayBufferView;
  request: ReadRequest;
  kind: "default" | "byob" | "none";
};
type ReadState = {
  state: "readable" | "closed" | "errored";
  error: any;
  byte: boolean;
  disturbed: boolean;
  closeRequested: boolean;
  started: boolean;
  pulling: boolean;
  pullAgain: boolean;
  hwm: number;
  size: (value: any) => number;
  total: number;
  queue: { value: any; size: number }[];
  source: any;
  pull?: Algorithm;
  cancel?: Algorithm;
  controller: any;
  reader?: Reader;
  autoAllocate?: number;
  into: PullInto[];
  byobRequest?: ReadableStreamBYOBRequest;
  settlements?: (() => void)[];
};
const readStates = new WeakMap<object, ReadState>();
const readers = new WeakMap<object, Reader>();
const readControllers = new WeakMap<object, ReadState>();
const byteControllers = new WeakMap<object, ReadState>();
const byobRequests = new WeakMap<
  object,
  { stream: ReadState; view: Uint8Array | null }
>();

function desiredRead(state: ReadState): number | null {
  return state.state === "errored"
    ? null
    : state.state === "closed"
    ? 0
    : state.hwm - state.total;
}
function invalidateBYOB(state: ReadState): void {
  if (state.byobRequest) byobRequests.get(state.byobRequest)!.view = null;
  state.byobRequest = undefined;
}
function clearReadAlgorithms(state: ReadState): void {
  state.pull = state.cancel = undefined;
}
function finishRead(state: ReadState): void {
  state.state = "closed";
  state.reader?.closed.resolve();
  if (state.reader && !state.reader.byob) {
    for (const request of state.reader.requests.splice(0)) {
      request.resolve({ value: undefined, done: true });
    }
  }
}
function errorRead(state: ReadState, reason: unknown): void {
  if (state.state !== "readable") return;
  state.state = "errored";
  state.error = reason;
  state.queue = [];
  state.total = 0;
  state.into = [];
  invalidateBYOB(state);
  clearReadAlgorithms(state);
  if (state.reader) {
    state.reader.closed.reject(reason);
    for (const request of state.reader.requests.splice(0)) {
      request.reject(reason);
    }
  }
}
function pullRead(state: ReadState): void {
  if (!state.started || state.state !== "readable" || state.closeRequested) {
    return;
  }
  if (!state.reader?.requests.length && desiredRead(state)! <= 0) return;
  if (state.pulling) {
    state.pullAgain = true;
    return;
  }
  state.pulling = true;
  upon(call(state.pull, state.source, [state.controller]), () => {
    state.pulling = false;
    if (state.pullAgain) {
      state.pullAgain = false;
      pullRead(state);
    }
  }, (error) => errorRead(state, error));
}
function checkReadable(state: ReadState): void {
  if (state.state !== "readable" || state.closeRequested) {
    throw new TypeError("Stream cannot accept data");
  }
}
function closeRead(state: ReadState): void {
  checkReadable(state);
  state.closeRequested = true;
  if (!state.queue.length) {
    if (
      state.byte && state.into[0] &&
      state.into[0].filled % state.into[0].element !== 0
    ) {
      const reason = new TypeError(
        "Byte stream ended with an incomplete element",
      );
      errorRead(state, reason);
      throw reason;
    }
    clearReadAlgorithms(state);
    finishRead(state);
  }
}
function enqueueRead(state: ReadState, value: any): void {
  checkReadable(state);
  if (state.reader && !state.reader.byob && state.reader.requests.length) {
    state.reader.requests.shift()!.resolve({ value, done: false });
  } else {
    let size: number;
    try {
      size = Number(apply(state.size, undefined, [value]));
      if (!Number.isFinite(size) || size < 0) {
        throw new RangeError("Invalid chunk size");
      }
    } catch (error) {
      errorRead(state, error);
      throw error;
    }
    state.queue.push({ value, size });
    state.total += size;
  }
  pullRead(state);
}
function cancelRead(state: ReadState, reason: unknown): Promise<void> {
  state.disturbed = true;
  if (state.state === "closed") return promiseResolve();
  if (state.state === "errored") return failed(state.error);
  state.queue = [];
  state.total = 0;
  finishRead(state);
  if (state.reader?.byob) {
    for (const request of state.reader.requests.splice(0)) {
      request.resolve({ value: undefined, done: true });
    }
  }
  state.into = [];
  invalidateBYOB(state);
  const result = call(state.cancel, state.source, [reason]);
  clearReadAlgorithms(state);
  return (async () => {
    await result;
  })();
}
function setupReader(
  stream: ReadableStream,
  receiver: object,
  byob: boolean,
): void {
  const state = required(readStates, stream);
  if (state.reader) throw new TypeError("ReadableStream is locked");
  if (byob && !state.byte) throw new TypeError("BYOB requires a byte stream");
  const reader: Reader = {
    stream: state,
    byob,
    requests: [],
    closed: deferred(true),
  };
  if (state.state === "closed") reader.closed.resolve();
  if (state.state === "errored") reader.closed.reject(state.error);
  state.reader = reader;
  readers.set(receiver, reader);
}
function releaseReader(reader: Reader): void {
  if (!reader.stream) return;
  const state = reader.stream;
  const reason = new TypeError("Reader lock was released");
  replaceRejected(reader, "closed", reason);
  for (const request of reader.requests.splice(0)) request.reject(reason);
  if (state.into.length) {
    state.into[0].kind = "none";
    state.into.splice(1);
  }
  state.reader = undefined;
  reader.stream = undefined;
}
function readDefault(
  reader: Reader,
  publicResult = false,
): Promise<{ value: any; done: boolean }> {
  const state = reader.stream;
  if (!state) return failed(new TypeError("Reader lock was released"));
  state.disturbed = true;
  if (state.state === "closed") {
    return promiseResolve(
      publicResult
        ? { value: undefined, done: true }
        : record({ value: undefined, done: true }),
    );
  }
  if (state.state === "errored") return failed(state.error);
  if (state.queue.length) {
    const entry = state.queue.shift()!;
    state.total = Math.max(0, state.total - entry.size);
    if (state.closeRequested && !state.queue.length) {
      clearReadAlgorithms(state);
      finishRead(state);
    } else pullRead(state);
    return promiseResolve(
      publicResult
        ? { value: entry.value, done: false }
        : record({ value: entry.value, done: false }),
    );
  }
  const request: ReadRequest = readRequest(publicResult, state);
  reader.requests.push(request);
  if (state.byte && state.autoAllocate !== undefined) {
    try {
      state.into.push({
        buffer: new ArrayBuffer(state.autoAllocate),
        bufferLength: state.autoAllocate,
        offset: 0,
        capacity: state.autoAllocate,
        filled: 0,
        minimum: 1,
        element: 1,
        construct: (b, o, n) => new Uint8Array(b, o, n),
        request,
        kind: "default",
      });
    } catch (error) {
      reader.requests.pop();
      request.reject(error);
      return request.promise;
    }
  }
  pullRead(state);
  return request.promise;
}
function viewInfo(
  view: any,
): { element: number; construct: PullInto["construct"] } {
  if (!ArrayBuffer.isView(view) || !(view.buffer instanceof ArrayBuffer)) {
    throw new TypeError("Expected an ArrayBuffer view");
  }
  if (
    detachedBuffer(view.buffer) || view.byteLength === 0 ||
    view.buffer.byteLength === 0
  ) throw new TypeError("View must have a nonempty attached buffer");
  if (view instanceof DataView) {
    return {
      element: 1,
      construct: (b, o, n) => new DataView(b, o, n),
    };
  }
  const constructors = [
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
    BigInt64Array,
    BigUint64Array,
  ];
  const Constructor = constructors.find((c) => view instanceof c)!;
  const element = Constructor.BYTES_PER_ELEMENT;
  return {
    element,
    construct: (b, o, n) => new Constructor(b, o, n / element),
  };
}
function removeReadRequest(state: ReadState, request: ReadRequest): void {
  const list = state.reader?.requests;
  const index = list?.indexOf(request) ?? -1;
  if (index >= 0) list!.splice(index, 1);
}
function commitInto(state: ReadState, into: PullInto, done = false): void {
  invalidateBYOB(state);
  if (state.into[0] === into) state.into.shift();
  const aligned = into.filled - into.filled % into.element;
  if (into.filled > aligned) {
    const bytes = new Uint8Array(
      into.buffer,
      into.offset + aligned,
      into.filled - aligned,
    ).slice();
    state.queue.unshift({ value: bytes, size: bytes.byteLength });
    state.total += bytes.byteLength;
  }
  if (into.kind === "none") {
    if (aligned) {
      const bytes = new Uint8Array(into.buffer, into.offset, aligned);
      state.queue.unshift({ value: bytes, size: aligned });
      state.total += aligned;
    }
    return;
  }
  removeReadRequest(state, into.request);
  into.request.resolve({
    value: into.construct(into.buffer, into.offset, aligned),
    done,
  });
}
function processBytes(state: ReadState): void {
  const previous = state.settlements;
  if (!previous) state.settlements = [];
  try {
    if (state.reader && !state.reader.byob) {
      while (state.queue.length && state.reader.requests.length) {
        if (state.into[0]?.kind === "default") {
          state.into.shift();
          invalidateBYOB(state);
        }
        const entry = state.queue.shift()!;
        state.total = Math.max(0, state.total - entry.size);
        state.reader.requests.shift()!.resolve({
          value: entry.value,
          done: false,
        });
      }
    }
    while (state.into.length && state.queue.length) {
      const into = state.into[0];
      if (detachedBuffer(into.buffer)) {
        errorRead(state, new TypeError("Pending BYOB buffer is detached"));
        return;
      }
      invalidateBYOB(state);
      const available = into.filled +
        Math.min(state.total, into.capacity - into.filled);
      const aligned = available - available % into.element;
      const target = aligned >= into.minimum ? aligned : available;
      while (state.queue.length && into.filled < target) {
        const entry = state.queue[0];
        const bytes: Uint8Array = entry.value;
        const count = Math.min(bytes.byteLength, target - into.filled);
        new Uint8Array(into.buffer, into.offset + into.filled, count).set(
          bytes.subarray(0, count),
        );
        into.filled += count;
        state.total = Math.max(0, state.total - count);
        if (count === bytes.byteLength) state.queue.shift();
        else {
          entry.value = bytes.subarray(count);
          entry.size -= count;
        }
      }
      if (into.filled >= into.minimum) commitInto(state, into);
      else break;
    }
    if (!state.into.length && state.reader && !state.reader.byob) {
      while (state.queue.length && state.reader.requests.length) {
        const entry = state.queue.shift()!;
        state.total = Math.max(0, state.total - entry.size);
        state.reader.requests.shift()!.resolve({
          value: entry.value,
          done: false,
        });
      }
    }
    if (
      state.closeRequested && !state.queue.length && state.state === "readable"
    ) {
      if (state.into[0]?.filled % state.into[0]?.element) {
        errorRead(
          state,
          new TypeError("Byte stream ended with an incomplete element"),
        );
        return;
      }
      clearReadAlgorithms(state);
      finishRead(state);
    }
  } finally {
    if (!previous) {
      const settlements = state.settlements!;
      state.settlements = undefined;
      for (const settle of settlements) settle();
    }
  }
}
function readBYOB(
  reader: Reader,
  view: ArrayBufferView,
  options: any,
  publicResult = false,
): Promise<any> {
  try {
    const info = viewInfo(view);
    const minimum = options.min === undefined ? 1 : integer(options.min);
    if (!minimum) throw new TypeError("Minimum read size must be positive");
    if (minimum * info.element > view.byteLength) {
      throw new RangeError("Minimum read size exceeds the view");
    }
    const state = reader.stream;
    if (!state) throw new TypeError("Reader lock was released");
    state.disturbed = true;
    if (state.state === "errored") return failed(state.error);
    const offset = view.byteOffset;
    const capacity = view.byteLength;
    const bufferLength = view.buffer.byteLength;
    const buffer = transferBuffer(view.buffer);
    if (state.state === "closed") {
      return promiseResolve({
        value: info.construct(buffer, offset, 0),
        done: true,
      });
    }
    const request: ReadRequest = readRequest(publicResult, state);
    reader.requests.push(request);
    state.into.push({
      buffer,
      bufferLength,
      offset,
      capacity,
      filled: 0,
      minimum: minimum * info.element,
      ...info,
      request,
      kind: "byob",
    });
    processBytes(state);
    pullRead(state);
    return request.promise;
  } catch (error) {
    return failed(error);
  }
}
function enqueueBytes(state: ReadState, chunk: any): void {
  viewInfo(chunk);
  checkReadable(state);
  if (state.into[0] && detachedBuffer(state.into[0].buffer)) {
    throw new TypeError("Pending BYOB buffer is detached");
  }
  const offset = chunk.byteOffset;
  const length = chunk.byteLength;
  const buffer = transferBuffer(chunk.buffer);
  if (state.into[0]?.kind === "none") {
    const into = state.into.shift()!;
    invalidateBYOB(state);
    if (into.filled) {
      const bytes = new Uint8Array(into.buffer, into.offset, into.filled)
        .slice();
      state.queue.push({ value: bytes, size: bytes.byteLength });
      state.total += bytes.byteLength;
    }
  }
  if (state.into[0]) {
    state.into[0].buffer = transferBuffer(state.into[0].buffer);
    invalidateBYOB(state);
  }
  state.queue.push({
    value: new Uint8Array(buffer, offset, length),
    size: length,
  });
  state.total += length;
  processBytes(state);
  pullRead(state);
}
function respondBYOB(
  request: ReadableStreamBYOBRequest,
  value: any,
  replacement?: ArrayBufferView,
): void {
  const data = required(byobRequests, request);
  if (!data.view) throw new TypeError("BYOB request is no longer active");
  const state = data.stream;
  const into = state.into[0];
  let count: number;
  if (replacement !== undefined) {
    if (
      !ArrayBuffer.isView(replacement) ||
      !(replacement.buffer instanceof ArrayBuffer) ||
      detachedBuffer(replacement.buffer)
    ) throw new TypeError("Invalid replacement view");
    count = replacement.byteLength;
    if (state.state === "readable" && count === 0) {
      throw new TypeError("Replacement view is empty");
    }
    if (
      replacement.byteOffset !== into.offset + into.filled ||
      replacement.buffer.byteLength !== into.bufferLength ||
      count > into.capacity - into.filled
    ) throw new RangeError("Replacement view does not match the request");
    into.buffer = replacement.buffer;
  } else {
    count = integer(value);
    if (detachedBuffer(into.buffer)) {
      throw new TypeError("BYOB buffer is detached");
    }
  }
  if (state.state === "closed" ? count !== 0 : count === 0) {
    throw new TypeError("Invalid response for stream state");
  }
  if (count > into.capacity - into.filled) {
    throw new RangeError("Response exceeds the request view");
  }
  into.buffer = transferBuffer(into.buffer);
  into.filled += count;
  invalidateBYOB(state);
  if (state.state === "closed") {
    while (state.into.length) commitInto(state, state.into[0], true);
  } else if (into.filled >= into.minimum || into.kind === "none") {
    commitInto(state, into);
    processBytes(state);
  }
  pullRead(state);
}

class ReadableStreamDefaultController<R = any> {
  constructor(..._args: unknown[]) {
    if (arguments[0] !== internal) throw new TypeError("Illegal constructor");
    readControllers.set(this, arguments[1]);
  }
  get desiredSize(): number | null {
    return desiredRead(required(readControllers, this));
  }
  close(): void {
    closeRead(required(readControllers, this));
  }
  enqueue(chunk: R = undefined as R): void {
    enqueueRead(required(readControllers, this), chunk);
  }
  error(reason: unknown = undefined): void {
    errorRead(required(readControllers, this), reason);
  }
}
class ReadableByteStreamController {
  constructor(..._args: unknown[]) {
    if (arguments[0] !== internal) throw new TypeError("Illegal constructor");
    byteControllers.set(this, arguments[1]);
  }
  get desiredSize(): number | null {
    return desiredRead(required(byteControllers, this));
  }
  get byobRequest(): ReadableStreamBYOBRequest | null {
    const state = required(byteControllers, this);
    const into = state.into[0];
    if (!into) return null;
    if (!state.byobRequest) {
      const request = new ReadableStreamBYOBRequest(
        internal,
        state,
        new Uint8Array(
          into.buffer,
          into.offset + into.filled,
          into.capacity - into.filled,
        ),
      );
      state.byobRequest = request;
    }
    return state.byobRequest;
  }
  close(): void {
    closeRead(required(byteControllers, this));
  }
  enqueue(chunk: ArrayBufferView): void {
    enqueueBytes(required(byteControllers, this), chunk);
  }
  error(reason: unknown = undefined): void {
    errorRead(required(byteControllers, this), reason);
  }
}
class ReadableStreamBYOBRequest {
  constructor(..._args: unknown[]) {
    if (arguments[0] !== internal) throw new TypeError("Illegal constructor");
    byobRequests.set(this, { stream: arguments[1], view: arguments[2] });
  }
  get view(): Uint8Array | null {
    return required(byobRequests, this).view;
  }
  respond(bytesWritten: number): void {
    respondBYOB(this, bytesWritten);
  }
  respondWithNewView(view: ArrayBufferView): void {
    if (arguments.length === 0) throw new TypeError("A view is required");
    respondBYOB(this, undefined, view);
  }
}
function requiredReader(receiver: unknown, byob: boolean): Reader {
  const reader = required(readers, receiver);
  if (reader.byob !== byob) throw new TypeError("Incompatible reader type");
  return reader;
}
class ReadableStreamDefaultReader<R = any> {
  constructor(stream: ReadableStream<R>) {
    setupReader(stream, this, false);
  }
  get closed(): Promise<void> {
    try {
      const reader = requiredReader(this, false);
      return retainStreamOperation(reader.closed.promise, reader);
    } catch (error) {
      return failed(error);
    }
  }
  read(): Promise<any> {
    try {
      const reader = requiredReader(this, false);
      return retainStreamOperation(readDefault(reader, true), reader);
    } catch (error) {
      return failed(error);
    }
  }
  cancel(reason: unknown = undefined): Promise<void> {
    try {
      const reader = requiredReader(this, false);
      return reader.stream
        ? cancelRead(reader.stream, reason)
        : failed(new TypeError("Reader lock was released"));
    } catch (error) {
      return failed(error);
    }
  }
  releaseLock(): void {
    releaseReader(requiredReader(this, false));
  }
}
class ReadableStreamBYOBReader {
  constructor(stream: ReadableStream) {
    setupReader(stream, this, true);
  }
  get closed(): Promise<void> {
    try {
      const reader = requiredReader(this, true);
      return retainStreamOperation(reader.closed.promise, reader);
    } catch (error) {
      return failed(error);
    }
  }
  read(view: ArrayBufferView, options: any = undefined): Promise<any> {
    try {
      const reader = requiredReader(this, true);
      return retainStreamOperation(
        readBYOB(reader, view, dictionary(options), true),
        reader,
      );
    } catch (error) {
      return failed(error);
    }
  }
  cancel(reason: unknown = undefined): Promise<void> {
    try {
      const reader = requiredReader(this, true);
      return reader.stream
        ? cancelRead(reader.stream, reason)
        : failed(new TypeError("Reader lock was released"));
    } catch (error) {
      return failed(error);
    }
  }
  releaseLock(): void {
    releaseReader(requiredReader(this, true));
  }
}
class ReadableStream<R = any> {
  constructor(underlyingSource: any = undefined, strategy: any = undefined) {
    const strategyOptions = dictionary(strategy);
    const hwm = strategyOptions.highWaterMark;
    const size = method(strategyOptions, "size");
    if (underlyingSource === null) {
      throw new TypeError("Underlying source cannot be null");
    }
    const source = dictionary(underlyingSource);
    const autoValue = source.autoAllocateChunkSize;
    const cancel = method(source, "cancel");
    const pull = method(source, "pull");
    const start = method(source, "start");
    const sourceType = source.type;
    const type = sourceType === undefined
      ? undefined
      : enumString(sourceType, ["bytes"]);
    const byte = type === "bytes";
    if (byte && size) {
      throw new RangeError("Byte streams cannot have a size algorithm");
    }
    const autoAllocate = autoValue === undefined
      ? undefined
      : integer(autoValue);
    if (autoAllocate === 0) {
      throw new TypeError("Auto allocation size must be positive");
    }
    const state: ReadState = {
      state: "readable",
      error: undefined,
      byte,
      disturbed: false,
      closeRequested: false,
      started: false,
      pulling: false,
      pullAgain: false,
      hwm: highWaterMark(hwm, byte ? 0 : 1),
      size: size ?? (() => 1),
      total: 0,
      queue: [],
      source,
      pull,
      cancel,
      controller: undefined,
      autoAllocate,
      into: [],
    };
    state.controller = byte
      ? new ReadableByteStreamController(internal, state)
      : new ReadableStreamDefaultController(internal, state);
    readStates.set(this, state);
    const result = start === undefined
      ? undefined
      : apply(start, source, [state.controller]);
    upon(promiseResolve(result), () => {
      state.started = true;
      pullRead(state);
    }, (error) => errorRead(state, error));
  }
  get locked(): boolean {
    return !!required(readStates, this).reader;
  }
  cancel(reason: unknown = undefined): Promise<void> {
    try {
      const state = required(readStates, this);
      return state.reader
        ? failed(new TypeError("ReadableStream is locked"))
        : cancelRead(state, reason);
    } catch (error) {
      return failed(error);
    }
  }
  getReader(
    options: any = undefined,
  ): ReadableStreamDefaultReader<R> | ReadableStreamBYOBReader {
    required(readStates, this);
    const mode = dictionary(options).mode;
    if (mode !== undefined) enumString(mode, ["byob"]);
    return mode === undefined
      ? new ReadableStreamDefaultReader(this)
      : new ReadableStreamBYOBReader(this);
  }
  pipeTo(
    destination: WritableStream<R>,
    options: any = undefined,
  ): Promise<void> {
    try {
      return retainStreamOperation(pipe(this, destination, options), {
        source: this,
        destination,
      });
    } catch (error) {
      return failed(error);
    }
  }
  pipeThrough<T>(
    pair: { readable: ReadableStream<T>; writable: WritableStream<R> },
    options: any = undefined,
  ): ReadableStream<T> {
    required(readStates, this);
    if (!object(pair)) throw new TypeError("Expected a readable/writable pair");
    const readable = pair.readable;
    required(readStates, readable);
    const writable = pair.writable;
    required(writeStates, writable);
    const result = pipe(this, writable, options);
    upon(result, undefined, noop);
    return readable;
  }
  tee(): [ReadableStream<R>, ReadableStream<R>] {
    return tee(this);
  }
  values(options: any = undefined): AsyncIterableIterator<R> {
    const preventCancel = Boolean(dictionary(options).preventCancel);
    const readerObject = new ReadableStreamDefaultReader(this);
    const reader = readers.get(readerObject)!;
    const iterator = Object.create(streamIteratorPrototype);
    iterators.set(iterator, {
      reader,
      preventCancel,
      ongoing: undefined,
      finished: false,
    });
    return iterator;
  }
  [Symbol.asyncIterator](options: any = undefined): AsyncIterableIterator<R> {
    return ReadableStream.prototype.values.call(this, options);
  }
  static from<T>(iterable: Iterable<T> | AsyncIterable<T>): ReadableStream<T> {
    if (!object(iterable)) throw new TypeError("Expected an iterable object");
    const asyncValue = (iterable as any)[Symbol.asyncIterator];
    const asyncMethod = asyncValue == null
      ? undefined
      : method({ value: asyncValue }, "value");
    const callback = asyncMethod ?? method(iterable, Symbol.iterator as any);
    if (!callback) throw new TypeError("Expected an iterable");
    const iterator = apply(callback, iterable, []);
    if (!object(iterator)) throw new TypeError("Iterator must be an object");
    const next = iterator.next;
    return new ReadableStream<T>({
      async pull(controller: ReadableStreamDefaultController<T>) {
        const result: any = await apply(next, iterator, []);
        if (!object(result)) {
          throw new TypeError("Iterator result must be an object");
        }
        if (result.done) controller.close();
        else {controller.enqueue(
            asyncMethod ? result.value : await result.value,
          );}
      },
      async cancel(reason: unknown) {
        const callback = method(iterator, "return");
        if (callback && !object(await apply(callback, iterator, [reason]))) {
          throw new TypeError("Iterator result must be an object");
        }
      },
    }, { highWaterMark: 0 });
  }
}

type IteratorState = {
  reader: Reader;
  preventCancel: boolean;
  ongoing?: Promise<any>;
  finished: boolean;
};
const iterators = new WeakMap<object, IteratorState>();
function iteratorOperation(
  state: IteratorState,
  operation: () => Promise<any>,
): Promise<any> {
  const previous = state.ongoing;
  const result = previous
    ? (async () => {
      try {
        await previous;
      } catch {}
      return await operation();
    })()
    : operation();
  pendingStreamOperations.set(result, state);
  state.ongoing = result;
  const clear = () => {
    pendingStreamOperations.delete(result);
    if (state.ongoing === result) state.ongoing = undefined;
  };
  upon(result, clear, clear);
  return result;
}
const streamIteratorPrototype = {
  next() {
    try {
      const state = required(iterators, this);
      return iteratorOperation(state, async () => {
        if (state.finished) return { value: undefined, done: true };
        try {
          const result = await readDefault(state.reader);
          if (result.done) {
            state.finished = true;
            releaseReader(state.reader);
          }
          return { value: result.value, done: result.done };
        } catch (error) {
          state.finished = true;
          releaseReader(state.reader);
          throw error;
        }
      });
    } catch (error) {
      return failed(error);
    }
  },
  return(value: any) {
    try {
      const state = required(iterators, this);
      return iteratorOperation(state, () => {
        let cancellation = promiseResolve();
        if (!state.finished) {
          state.finished = true;
          if (!state.preventCancel) {
            cancellation = cancelRead(state.reader.stream!, value);
          }
          releaseReader(state.reader);
        }
        return (async () => {
          await cancellation;
          return { value, done: true };
        })();
      });
    } catch (error) {
      return failed(error);
    }
  },
};
Object.setPrototypeOf(
  streamIteratorPrototype,
  Object.getPrototypeOf(
    Object.getPrototypeOf(Object.getPrototypeOf((async function* () {})())),
  ),
);
Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
  value: ReadableStream.prototype.values,
  writable: true,
  configurable: true,
  enumerable: true,
});
