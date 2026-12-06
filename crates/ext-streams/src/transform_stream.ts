// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

type TransformState = {
  readable: ReadableStream;
  writable: WritableStream;
  read: ReadState;
  write: WriteState;
  transform?: Algorithm;
  flush?: Algorithm;
  cancel?: Algorithm;
  controller: TransformStreamDefaultController;
  pressure: boolean;
  pressureChange: Deferred;
  finished: boolean;
  finishKind?: "close" | "cancel";
  finishResult?: Deferred;
};
const transforms = new WeakMap<object, TransformState>();
const transformControllers = new WeakMap<object, TransformState>();
function transformPressure(state: TransformState, pressure: boolean): void {
  if (state.pressure === pressure) return;
  state.pressureChange.resolve();
  state.pressureChange = deferred();
  state.pressure = pressure;
}
function errorTransform(state: TransformState, reason: unknown): void {
  errorRead(state.read, reason);
  errorWrite(state.write, reason);
  transformPressure(state, false);
  state.transform = state.flush = undefined;
}
class TransformStreamDefaultController<O = any> {
  constructor(..._args: unknown[]) {
    if (arguments[0] !== internal) throw new TypeError("Illegal constructor");
    transformControllers.set(this, arguments[1]);
  }
  get desiredSize(): number | null {
    return desiredRead(required(transformControllers, this).read);
  }
  enqueue(chunk: O = undefined as O): void {
    const state = required(transformControllers, this);
    checkReadable(state.read);
    try {
      enqueueRead(state.read, chunk);
    } catch (reason) {
      errorTransform(state, reason);
      throw state.read.state === "errored" ? state.read.error : reason;
    }
    if (desiredRead(state.read)! <= 0) transformPressure(state, true);
  }
  error(reason: unknown = undefined): void {
    errorTransform(required(transformControllers, this), reason);
  }
  terminate(): void {
    const state = required(transformControllers, this);
    if (state.read.state === "readable" && !state.read.closeRequested) {
      closeRead(state.read);
    }
    const reason = new TypeError("TransformStream was terminated");
    errorWrite(state.write, reason);
    transformPressure(state, false);
    state.transform = state.flush = undefined;
  }
}
class TransformStream<I = any, O = any> {
  constructor(
    transformer: any = undefined,
    writableStrategy: any = undefined,
    readableStrategy: any = undefined,
  ) {
    const writableSettings = dictionary(writableStrategy);
    const whwm = writableSettings.highWaterMark;
    const wsize = method(writableSettings, "size");
    const readableSettings = dictionary(readableStrategy);
    const rhwm = readableSettings.highWaterMark;
    const rsize = method(readableSettings, "size");
    const target = dictionary(transformer);
    const cancel = method(target, "cancel");
    const flush = method(target, "flush");
    const readableType = target.readableType;
    const start = method(target, "start");
    const transform = method(target, "transform");
    const writableType = target.writableType;
    if (readableType !== undefined || writableType !== undefined) {
      throw new RangeError("Transform stream types must be undefined");
    }
    const startResult = deferred();
    const state = {
      transform,
      flush,
      cancel,
      pressure: true,
      pressureChange: deferred(),
      finished: false,
    } as TransformState;
    state.controller = new TransformStreamDefaultController(internal, state);
    const finish = (reason: unknown, fromReadable: boolean): Promise<void> => {
      if (state.finished) {
        return state.finishKind === "close"
          ? promiseResolve()
          : state.finishResult!.promise;
      }
      state.finished = true;
      state.finishKind = "cancel";
      const result = state.finishResult = deferred(true);
      const hasCancel = state.cancel !== undefined;
      const cancellation = call(state.cancel, target, [reason]);
      state.transform = state.flush = state.cancel = undefined;
      upon(cancellation, () => {
        if (
          hasCancel && fromReadable &&
          (state.write.state === "erroring" || state.write.state === "errored")
        ) {
          result.reject(state.write.error);
        } else if (
          hasCancel && !fromReadable && state.read.state === "errored"
        ) {
          result.reject(state.read.error);
        } else {
          errorTransform(state, reason);
          result.resolve();
        }
      }, (error) => {
        errorTransform(state, error);
        result.reject(error);
      });
      return result.promise;
    };
    state.readable = new ReadableStream<O>({
      start() {
        return startResult.promise;
      },
      pull() {
        transformPressure(state, false);
        return state.pressureChange.promise;
      },
      cancel: (reason: unknown) => finish(reason, true),
    }, { highWaterMark: highWaterMark(rhwm, 0), size: rsize });
    state.read = readStates.get(state.readable)!;
    state.writable = new WritableStream<I>({
      start() {
        return startResult.promise;
      },
      async write(chunk: I) {
        if (state.pressure) await state.pressureChange.promise;
        if (
          state.write.state === "erroring" || state.write.state === "errored"
        ) throw state.write.error;
        try {
          if (state.transform) {
            await call(state.transform, target, [chunk, state.controller]);
          } else state.controller.enqueue(chunk as unknown as O);
        } catch (error) {
          errorTransform(state, error);
          throw error;
        }
      },
      async close() {
        if (state.finished) {
          await state.finishResult!.promise;
          return;
        }
        state.finished = true;
        state.finishKind = "close";
        state.finishResult = deferred(true);
        try {
          await call(state.flush, target, [state.controller]);
          state.transform = state.flush = undefined;
          if (state.read.state === "errored") throw state.read.error;
          if (state.read.state === "readable" && !state.read.closeRequested) {
            closeRead(state.read);
          }
          state.finishResult.resolve();
        } catch (error) {
          errorTransform(state, error);
          state.finishResult.reject(error);
          throw error;
        }
      },
      abort: (reason: unknown) => finish(reason, false),
    }, { highWaterMark: highWaterMark(whwm, 1), size: wsize });
    state.write = writeStates.get(state.writable)!;
    transforms.set(this, state);
    const result = start === undefined
      ? undefined
      : apply(start, target, [state.controller]);
    startResult.resolve(result);
  }
  get readable(): ReadableStream<O> {
    return required(transforms, this).readable;
  }
  get writable(): WritableStream<I> {
    return required(transforms, this).writable;
  }
}
