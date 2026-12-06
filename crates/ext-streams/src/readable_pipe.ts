// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Piping owns both locks until shutdown algorithms finish.
function pipe(
  source: ReadableStream,
  destination: WritableStream,
  options: any,
  activation?: (() => void)[],
): Promise<void> {
  const sourceState = required(readStates, source);
  const destinationState = required(writeStates, destination);
  const settings = dictionary(options);
  const preventAbort = Boolean(settings.preventAbort);
  const preventCancel = Boolean(settings.preventCancel);
  const preventClose = Boolean(settings.preventClose);
  const signal = settings.signal;
  if (signal !== undefined) signalAborted(signal);
  if (sourceState.reader || destinationState.writer) {
    throw new TypeError("Cannot pipe locked streams");
  }
  const readerObject = new ReadableStreamDefaultReader(source);
  const writerObject = new WritableStreamDefaultWriter(destination);
  const reader = readers.get(readerObject)!;
  const writer = writers.get(writerObject)!;
  sourceState.disturbed = true;
  type Shutdown = { kind: string; reason: any };
  let waiting: Deferred | undefined;
  let shutdown: Shutdown | undefined;
  let reading = false;
  let sourceClosed = false;
  let currentWrite: Promise<void> = promiseResolve();
  const stopWith = (kind: string, reason: any = undefined) => {
    if (!shutdown) {
      shutdown = record({ kind, reason });
      const pending = waiting;
      if (pending) queueMicrotask(() => pending.resolve(shutdown));
    }
  };
  const wait = (promise: Promise<any>, kind: string) => {
    const pending = waiting = deferred();
    upon(
      mapped(promise, kind),
      (value) => pending.resolve(value),
      (reason) => pending.reject(reason),
    );
    if (shutdown) pending.resolve(shutdown);
    return pending.promise;
  };
  const abort = () => {
    if (!sourceClosed) stopWith("abort", signalReason(signal));
  };
  if (signal !== undefined && signalAborted(signal)) abort();
  else if (sourceState.state === "errored") {
    stopWith("source", sourceState.error);
  } else if (destinationState.state === "errored") {
    stopWith("destination", destinationState.error);
  } else if (sourceState.state === "closed") stopWith("close");
  else if (
    destinationState.closeRequest || destinationState.state === "closed"
  ) stopWith("destination", new TypeError("Destination is closing"));
  if (signal !== undefined && !shutdown) addAbortAlgorithm(signal, abort);
  upon(
    reader.closed.promise,
    () => {
      sourceClosed = true;
      if (!reading) stopWith("close");
    },
    (reason) => stopWith("source", reason),
  );
  upon(
    writer.closed.promise,
    () =>
      stopWith(
        "destination",
        new TypeError("Destination closed before piping finished"),
      ),
    (reason) => stopWith("destination", reason),
  );
  const run = async () => {
    try {
      try {
        while (!shutdown) {
          if (destinationState.hwm - destinationState.total <= 0) {
            const ready = await wait(writer.ready.promise, "ready");
            if (ready.kind !== "ready" || shutdown) break;
          }
          reading = true;
          const next = await wait(readDefault(reader), "read");
          reading = false;
          if (next.kind !== "read" || shutdown) break;
          if (next.result.done) {
            stopWith("close");
            break;
          }
          currentWrite = writeChunk(writer, next.result.value);
          if (sourceClosed) stopWith("close");
          upon(
            currentWrite,
            undefined,
            (reason) => stopWith("destination", reason),
          );
        }
      } catch (reason) {
        stopWith(
          destinationState.state === "errored" ||
            destinationState.state === "erroring"
            ? "destination"
            : "source",
          reason,
        );
      }
      const result = shutdown!;
      if (
        destinationState.state === "writable" && !destinationState.closeRequest
      ) {
        try {
          await currentWrite;
        } catch {}
      }
      const actions: Promise<any>[] = [];
      if (result.kind === "close" && !preventClose) {
        if (
          destinationState.state === "errored" ||
          destinationState.state === "erroring"
        ) actions.push(failed(destinationState.error));
        else if (
          !destinationState.closeRequest && destinationState.state !== "closed"
        ) actions.push(closeWrite(destinationState));
      }
      if (
        (result.kind === "source" ||
          (result.kind === "abort" && destinationState.state === "writable")) &&
        !preventAbort
      ) actions.push(abortWrite(destinationState, result.reason));
      if (
        (result.kind === "destination" ||
          (result.kind === "abort" && sourceState.state === "readable")) &&
        !preventCancel
      ) actions.push(cancelRead(sourceState, result.reason));
      await all(actions);
      if (result.kind !== "close") throw result.reason;
    } finally {
      releaseReader(reader);
      releaseWriter(writer);
      if (signal !== undefined) removeAbortAlgorithm(signal, abort);
    }
  };
  const result = deferred<void>();
  const start = () => upon(run(), result.resolve, result.reject);
  if (activation) activation.push(start);
  else start();
  return result.promise;
}
function tee(stream: ReadableStream): [ReadableStream, ReadableStream] {
  const source = required(readStates, stream);
  let readerObject: any = new ReadableStreamDefaultReader(stream);
  let reader = readers.get(readerObject)!;
  const controllers: any[] = [];
  const cancelled = [false, false];
  const reasons: any[] = [];
  const cancellation = deferred();
  let reading = false;
  let readAgain: number | undefined;
  let finished = false;
  const watch = (snapshot: Reader) => {
    upon(snapshot.closed.promise, undefined, (reason) => {
      if (!snapshot.stream || source.state !== "errored") return;
      finished = true;
      for (let i = 0; i < 2; i++) {
        if (!cancelled[i]) {
          errorRead(
            required(
              source.byte ? byteControllers : readControllers,
              controllers[i],
            ),
            reason,
          );
        }
      }
      if (!cancelled[0] || !cancelled[1]) cancellation.resolve();
    });
  };
  const pull = async (index: number) => {
    if (reading) {
      readAgain = index;
      return;
    }
    if (finished) return;
    reading = true;
    let intoRequest: ReadableStreamBYOBRequest | null = null;
    try {
      let result: any;
      if (source.byte) {
        intoRequest = controllers[index].byobRequest;
        const useBYOB = intoRequest !== null;
        if (reader.byob !== useBYOB) {
          releaseReader(reader);
          readerObject = useBYOB
            ? new ReadableStreamBYOBReader(stream)
            : new ReadableStreamDefaultReader(stream);
          reader = readers.get(readerObject)!;
          watch(reader);
        }
        result = useBYOB
          ? await readBYOB(reader, intoRequest!.view!, {})
          : await readDefault(reader);
      } else result = await readDefault(reader);
      readAgain = undefined;
      if (result.done) {
        finished = true;
        for (let i = 0; i < 2; i++) {
          if (!cancelled[i]) {
            closeRead(
              required(
                source.byte ? byteControllers : readControllers,
                controllers[i],
              ),
            );
            if (source.byte && controllers[i].byobRequest) {
              if (i === index && intoRequest && result.value !== undefined) {
                intoRequest.respondWithNewView(result.value);
              } else controllers[i].byobRequest.respond(0);
            }
          }
        }
        if (!cancelled[0] || !cancelled[1]) cancellation.resolve();
      } else if (source.byte) {
        const other = 1 - index;
        const clone = !cancelled[other]
          ? new Uint8Array(
            result.value.buffer,
            result.value.byteOffset,
            result.value.byteLength,
          ).slice()
          : undefined;
        if (!cancelled[index]) {
          if (intoRequest) intoRequest.respondWithNewView(result.value);
          else {enqueueBytes(
              required(byteControllers, controllers[index]),
              result.value,
            );}
        }
        if (!cancelled[other]) {
          enqueueBytes(required(byteControllers, controllers[other]), clone);
        }
      } else {
        for (let i = 0; i < 2; i++) {
          if (!cancelled[i]) {
            enqueueRead(
              required(readControllers, controllers[i]),
              result.value,
            );
          }
        }
      }
    } catch (reason) {
      finished = true;
      for (let i = 0; i < 2; i++) {
        if (!cancelled[i]) {
          errorRead(
            required(
              source.byte ? byteControllers : readControllers,
              controllers[i],
            ),
            reason,
          );
        }
      }
      if (!cancelled[0] || !cancelled[1]) cancellation.resolve();
    } finally {
      reading = false;
      if (readAgain !== undefined && !finished) {
        const next = readAgain;
        readAgain = undefined;
        upon(pull(next), undefined, noop);
      }
    }
  };
  const branches = [0, 1].map((index) =>
    new ReadableStream({
      type: source.byte ? "bytes" : undefined,
      autoAllocateChunkSize: undefined,
      start(controller: any) {
        controllers[index] = controller;
      },
      pull() {
        upon(pull(index), undefined, noop);
      },
      cancel(reason: unknown) {
        cancelled[index] = true;
        reasons[index] = reason;
        if (cancelled[0] && cancelled[1]) {
          upon(
            cancelRead(source, reasons),
            () => cancellation.resolve(),
            (error) => cancellation.reject(error),
          );
        }
        return cancellation.promise;
      },
    }, { highWaterMark: source.byte ? 0 : 1, size: undefined })
  );
  watch(reader);
  return branches as [ReadableStream, ReadableStream];
}
