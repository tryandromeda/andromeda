// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type WriteEntry = {
  value: any;
  size: number;
  result: Deferred;
  close?: boolean;
};
type Writer = { stream?: WriteState; ready: Deferred; closed: Deferred };
type WriteState = {
  state: "writable" | "erroring" | "errored" | "closed";
  error: any;
  started: boolean;
  hwm: number;
  size: (value: any) => number;
  total: number;
  queue: WriteEntry[];
  inFlight?: WriteEntry;
  closeRequest?: Deferred;
  sink: any;
  write?: Algorithm;
  close?: Algorithm;
  abort?: Algorithm;
  controller: WritableStreamDefaultController;
  abortController: AbortController;
  writer?: Writer;
  abortRequest?: { result: Deferred; reason: any; alreadyErroring: boolean };
};
const writeStates = new WeakMap<object, WriteState>();
const writers = new WeakMap<object, Writer>();
const writeControllers = new WeakMap<object, WriteState>();
function writePressure(state: WriteState): boolean {
  return state.total >= state.hwm;
}
function updatePressure(state: WriteState, previous: boolean): void {
  if (!state.writer || state.state !== "writable" || state.closeRequest) return;
  const pressure = writePressure(state);
  if (pressure === previous) return;
  if (pressure) state.writer.ready = deferred(true);
  else state.writer.ready.resolve();
}
function finishWriteError(state: WriteState): void {
  if (!state.started || state.inFlight || state.state !== "erroring") return;
  state.state = "errored";
  for (const entry of state.queue.splice(0)) {
    if (!entry.close) entry.result.reject(state.error);
  }
  state.total = 0;
  const finalize = () => {
    state.closeRequest?.reject(state.error);
    state.writer?.closed.reject(state.error);
  };
  const abort = state.abortRequest;
  if (abort) {
    state.abortRequest = undefined;
    if (abort.alreadyErroring) {
      abort.result.reject(state.error);
      finalize();
    } else {upon(call(state.abort, state.sink, [abort.reason]), () => {
        abort.result.resolve();
        finalize();
      }, (reason) => {
        abort.result.reject(reason);
        finalize();
      });}
  } else finalize();
  state.write = state.close = state.abort = undefined;
}
function errorWrite(state: WriteState, reason: unknown): void {
  if (state.state !== "writable") return;
  state.state = "erroring";
  state.error = reason;
  if (state.writer) replaceRejected(state.writer, "ready", reason);
  finishWriteError(state);
}
function advanceWrite(state: WriteState): void {
  if (!state.started || state.inFlight) return;
  if (state.state === "erroring") {
    finishWriteError(state);
    return;
  }
  if (state.state !== "writable" || !state.queue.length) return;
  const entry = state.inFlight = state.queue[0];
  const result = call(
    entry.close ? state.close : state.write,
    state.sink,
    entry.close ? [] : [entry.value, state.controller],
  );
  if (entry.close) state.write = state.close = state.abort = undefined;
  upon(result, () => {
    state.inFlight = undefined;
    state.queue.shift();
    if (entry.close) {
      state.state = "closed";
      state.error = undefined;
      entry.result.resolve();
      state.abortRequest?.result.resolve();
      state.abortRequest = undefined;
      state.writer?.closed.resolve();
    } else {
      entry.result.resolve();
      const previous = writePressure(state);
      state.total = Math.max(0, state.total - entry.size);
      updatePressure(state, previous);
      advanceWrite(state);
    }
  }, (reason) => {
    state.inFlight = undefined;
    state.queue.shift();
    entry.result.reject(reason);
    if (entry.close) {
      state.closeRequest = undefined;
      state.abortRequest?.result.reject(reason);
      state.abortRequest = undefined;
    }
    if (state.state === "writable") errorWrite(state, reason);
    else finishWriteError(state);
  });
}
function writeChunk(writer: Writer, value: any): Promise<void> {
  const state = writer.stream;
  if (!state) return failed(new TypeError("Writer lock was released"));
  let size: number;
  try {
    size = Number(apply(state.size, undefined, [value]));
  } catch (error) {
    errorWrite(state, error);
    size = 1;
  }
  if (writer.stream !== state) {
    return failed(new TypeError("Writer lock was released"));
  }
  if (state.state === "errored" || state.state === "erroring") {
    return failed(state.error);
  }
  if (state.state === "closed" || state.closeRequest) {
    return failed(new TypeError("WritableStream is closing or closed"));
  }
  if (!Number.isFinite(size) || size < 0) {
    const error = new RangeError("Invalid chunk size");
    errorWrite(state, error);
    return failed(error);
  }
  const result = deferred();
  const previous = writePressure(state);
  state.queue.push({ value, size, result });
  state.total += size;
  updatePressure(state, previous);
  advanceWrite(state);
  return result.promise;
}
function closeWrite(state: WriteState): Promise<void> {
  if (
    state.closeRequest || ["closed", "errored"].includes(state.state)
  ) return failed(new TypeError("WritableStream is closing or closed"));
  const result = state.closeRequest = deferred();
  state.queue.push({ value: undefined, size: 0, result, close: true });
  if (state.writer && writePressure(state) && state.state === "writable") {
    state.writer.ready.resolve();
  }
  advanceWrite(state);
  return result.promise;
}
function abortWrite(state: WriteState, reason: unknown): Promise<void> {
  if (["closed", "errored"].includes(state.state)) {
    return promiseResolve();
  }
  if (state.abortRequest) return state.abortRequest.result.promise;
  state.abortController.abort(reason);
  const reentrantAbort = (state as WriteState).abortRequest;
  if (reentrantAbort) return reentrantAbort.result.promise;
  if (["closed", "errored"].includes(state.state)) {
    return promiseResolve();
  }
  const result = deferred();
  const alreadyErroring = state.state === "erroring";
  state.abortRequest = { reason, result, alreadyErroring };
  if (alreadyErroring) finishWriteError(state);
  else errorWrite(state, reason);
  return result.promise;
}
function setupWriter(stream: WritableStream, receiver: object): void {
  const state = required(writeStates, stream);
  if (state.writer) throw new TypeError("WritableStream is locked");
  const writer: Writer = {
    stream: state,
    ready: deferred(true),
    closed: deferred(true),
  };
  if (state.state === "writable") {
    if (!writePressure(state) || state.closeRequest) {
      writer.ready.resolve();
    }
  }
  if (state.state === "closed") {
    writer.ready.resolve();
    writer.closed.resolve();
  }
  if (state.state === "erroring" || state.state === "errored") {
    writer.ready.reject(state.error);
  }
  if (state.state === "errored") writer.closed.reject(state.error);
  writers.set(receiver, writer);
  state.writer = writer;
}
function releaseWriter(writer: Writer): void {
  if (!writer.stream) return;
  const error = new TypeError("Writer lock was released");
  replaceRejected(writer, "ready", error);
  replaceRejected(writer, "closed", error);
  writer.stream.writer = undefined;
  writer.stream = undefined;
}
class WritableStreamDefaultController {
  constructor(..._args: unknown[]) {
    if (arguments[0] !== internal) throw new TypeError("Illegal constructor");
    writeControllers.set(this, arguments[1]);
  }
  get signal(): AbortSignal {
    return required(writeControllers, this).abortController.signal;
  }
  error(reason: unknown = undefined): void {
    errorWrite(required(writeControllers, this), reason);
  }
}
class WritableStreamDefaultWriter<W = any> {
  constructor(stream: WritableStream<W>) {
    setupWriter(stream, this);
  }
  get closed(): Promise<void> {
    try {
      const writer = required(writers, this);
      return retainStreamOperation(writer.closed.promise, writer);
    } catch (error) {
      return failed(error);
    }
  }
  get ready(): Promise<void> {
    try {
      const writer = required(writers, this);
      return retainStreamOperation(writer.ready.promise, writer);
    } catch (error) {
      return failed(error);
    }
  }
  get desiredSize(): number | null {
    const state = required(writers, this).stream;
    if (!state) throw new TypeError("Writer lock was released");
    return state.state === "errored" || state.state === "erroring"
      ? null
      : state.state === "closed"
      ? 0
      : state.hwm - state.total;
  }
  write(chunk: W = undefined as W): Promise<void> {
    try {
      const writer = required(writers, this);
      return retainStreamOperation(writeChunk(writer, chunk), writer);
    } catch (error) {
      return failed(error);
    }
  }
  close(): Promise<void> {
    try {
      const state = required(writers, this).stream;
      return state
        ? retainStreamOperation(closeWrite(state), state)
        : failed(new TypeError("Writer lock was released"));
    } catch (error) {
      return failed(error);
    }
  }
  abort(reason: unknown = undefined): Promise<void> {
    try {
      const state = required(writers, this).stream;
      return state
        ? retainStreamOperation(abortWrite(state, reason), state)
        : failed(new TypeError("Writer lock was released"));
    } catch (error) {
      return failed(error);
    }
  }
  releaseLock(): void {
    releaseWriter(required(writers, this));
  }
}
class WritableStream<W = any> {
  constructor(underlyingSink: any = undefined, strategy: any = undefined) {
    const strategyOptions = dictionary(strategy);
    const hwm = strategyOptions.highWaterMark;
    const size = method(strategyOptions, "size");
    const sink = dictionary(underlyingSink);
    const abort = method(sink, "abort");
    const close = method(sink, "close");
    const start = method(sink, "start");
    const type = sink.type;
    const write = method(sink, "write");
    if (type !== undefined) {
      throw new RangeError("WritableStream type must be undefined");
    }
    const state: WriteState = {
      state: "writable",
      error: undefined,
      started: false,
      hwm: highWaterMark(hwm, 1),
      size: size ?? (() => 1),
      total: 0,
      queue: [],
      sink,
      abort,
      close,
      write,
      controller: undefined!,
      abortController: new AbortController(),
    };
    state.controller = new WritableStreamDefaultController(internal, state);
    writeStates.set(this, state);
    const result = start === undefined
      ? undefined
      : apply(start, sink, [state.controller]);
    upon(promiseResolve(result), () => {
      state.started = true;
      advanceWrite(state);
    }, (error) => {
      state.started = true;
      if (state.state === "writable") errorWrite(state, error);
      else finishWriteError(state);
    });
  }
  get locked(): boolean {
    return !!required(writeStates, this).writer;
  }
  getWriter(): WritableStreamDefaultWriter<W> {
    required(writeStates, this);
    return new WritableStreamDefaultWriter(this);
  }
  abort(reason: unknown = undefined): Promise<void> {
    try {
      const state = required(writeStates, this);
      return state.writer
        ? failed(new TypeError("WritableStream is locked"))
        : abortWrite(state, reason);
    } catch (error) {
      return failed(error);
    }
  }
  close(): Promise<void> {
    try {
      const state = required(writeStates, this);
      return state.writer
        ? failed(new TypeError("WritableStream is locked"))
        : closeWrite(state);
    } catch (error) {
      return failed(error);
    }
  }
}
