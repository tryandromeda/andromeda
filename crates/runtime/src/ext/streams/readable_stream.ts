// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// deno-lint-ignore-file no-async-promise-executor require-await

interface QueuingStrategy<R = unknown> {
  highWaterMark?: number;
  size?(chunk: R): number;
}

interface PipeOptions {
  preventClose?: boolean;
  preventAbort?: boolean;
  preventCancel?: boolean;
  signal?: AbortSignal;
}

interface ReadableStreamUnderlyingSource<R = unknown> {
  start?(
    controller: ReadableStreamDefaultController<R>,
  ): void | Promise<void>;
  pull?(controller: ReadableStreamDefaultController<R>): void | Promise<void>;
  cancel?(reason?: unknown): void | Promise<void>;
  type?: undefined;
}

interface ReadableStreamUnderlyingByteSource {
  start?(controller: ReadableByteStreamController): void | Promise<void>;
  pull?(controller: ReadableByteStreamController): void | Promise<void>;
  cancel?(reason?: unknown): void | Promise<void>;
  type: "bytes";
  autoAllocateChunkSize?: number;
}

interface ReadableStreamReadResult<T> {
  done: boolean;
  value: T;
}

const symbolForSetReader = Symbol("[[setReader]]");
// Lets a reader drive the underlying source's pull() on demand
const symbolForPull = Symbol("[[pull]]");
const symbolForCancel = Symbol("[[cancel]]");

// The value each errored stream was errored with. Native only keeps a message, but reads
// must reject with the error itself.
const storedErrors = new Map<string, unknown>();

/** A native read, rethrowing the stream's own stored error if it has one. */
function nativeRead(streamId: string): unknown {
  try {
    return __andromeda__.internal_readable_stream_read(streamId);
  } catch (error) {
    throw storedErrors.has(streamId) ? storedErrors.get(streamId) : error;
  }
}

/**
 * ReadableStreamDefaultController
 */
class ReadableStreamDefaultController<R = unknown> {
  #streamId: string;
  #stream: ReadableStream;

  constructor(streamId: string, stream: ReadableStream) {
    this.#streamId = streamId;
    this.#stream = stream;
  }

  get desiredSize(): number | null {
    try {
      const desiredSizeResult = __andromeda__.internal_stream_get_desired_size(
        this.#streamId,
      );
      const desiredSize = parseInt(desiredSizeResult, 10);

      if (isNaN(desiredSize)) {
        const state = __andromeda__.internal_stream_get_state(this.#streamId);
        const [readableState, , , chunkCount] = state.split(":");

        if (readableState === "closed" || readableState === "errored") {
          return 0;
        }

        const chunks = parseInt(chunkCount, 10) || 0;
        const highWaterMark = 1; // Default from spec
        return Math.max(0, highWaterMark - chunks);
      }

      return desiredSize;
    } catch {
      return 1;
    }
  }

  close(): void {
    __andromeda__.internal_readable_stream_close(this.#streamId);
  }

  enqueue(chunk?: R): void {
    if (chunk === undefined) return;

    // Fast path: pass a Uint8Array chunk straight to the native bytes op
    if (chunk instanceof Uint8Array) {
      __andromeda__.internal_readable_stream_enqueue_bytes(this.#streamId, chunk);
      return;
    }

    // Other chunks: encode to bytes first
    const bytes = typeof chunk === "string"
      ? new TextEncoder().encode(chunk)
      : new TextEncoder().encode(String(chunk));
    __andromeda__.internal_readable_stream_enqueue_bytes(this.#streamId, bytes);
  }

  error(e?: unknown): void {
    const errorMessage = e instanceof Error ?
      e.message :
      String(e || "Stream error");
    if (!storedErrors.has(this.#streamId)) storedErrors.set(this.#streamId, e);
    __andromeda__.internal_readable_stream_error(this.#streamId, errorMessage);
  }
}

/**
 * ReadableStreamDefaultReader implementation
 */
class ReadableStreamDefaultReader<R = unknown> {
  #streamId: string;
  #stream: ReadableStream;
  #closed: Promise<undefined>;

  constructor(streamId: string, stream: ReadableStream) {
    this.#streamId = streamId;
    this.#stream = stream;
    this.#closed = new Promise((resolve) => {
      // TODO Properly handle closed promise resolution
      setTimeout(() => resolve(undefined), 0);
    });
  }

  get closed(): Promise<undefined> {
    return this.#closed;
  }

  async cancel(reason?: unknown): Promise<void> {
    // Run the source's cancel() (e.g. close a socket) before cancelling the backing stream
    (this.#stream as unknown as {
      [symbolForCancel]: (reason?: unknown) => void;
    })[symbolForCancel](reason);
    __andromeda__.internal_readable_stream_cancel(this.#streamId);
  }

  async read(): Promise<ReadableStreamReadResult<R>> {
    let result = nativeRead(this.#streamId);

    // The op returns "" when the stream is open but empty. Drive the source's pull()
    // and re-read, bounded so a pull that never enqueues can't spin forever.
    let emptyPulls = 0;
    while (result === "") {
      const pulled = await (this.#stream as unknown as {
        [symbolForPull]: () => Promise<boolean>;
      })[symbolForPull]();
      if (!pulled) break; // no pull source, or stream closed/errored
      result = nativeRead(this.#streamId);
      if (result === "") {
        if (++emptyPulls >= 1024) break; // defensive: source not progressing
      } else {
        emptyPulls = 0;
      }
    }

    // Sentinels are strings, data chunks are Uint8Arrays
    if (result === "done" || result === "" || result === undefined) {
      return { done: true, value: undefined as unknown as R };
    }

    // Don't decode to text here: it corrupts binary and split UTF-8 chunks
    return { done: false, value: result as unknown as R };
  }

  // Synchronous read method for testing
  readSync(): ReadableStreamReadResult<R> {
    const result = nativeRead(this.#streamId);

    if (result === "done" || result === "" || result === undefined) {
      return { done: true, value: undefined as unknown as R };
    }

    // result is the chunk bytes as a Uint8Array
    return { done: false, value: result as unknown as R };
  }

  releaseLock(): void {
    try {
      __andromeda__.internal_readable_stream_unlock(this.#streamId);
      // Clear the reader reference in the stream
      this.#stream[symbolForSetReader](null);
    } catch {
      // Ignore errors when releasing lock
    }
  }
}

/**
 * ReadableStream
 */
class ReadableStream<R = unknown> {
  #streamId: string;
  #controller: ReadableStreamDefaultController<R> | null = null;
  #reader: ReadableStreamDefaultReader<R> | null = null;
  // The source's pull(), and the in-flight pull promise shared by concurrent reads
  #pull: ((controller: any) => unknown) | null = null;
  #pullPromise: Promise<void> | null = null;
  // The source's cancel(), run at most once when the stream is cancelled
  #cancel: ((reason?: unknown) => unknown) | null = null;
  #cancelled = false;

  constructor(
    underlyingSource?:
      | ReadableStreamUnderlyingSource<R>
      | ReadableStreamUnderlyingByteSource,
    strategy?: QueuingStrategy<R>,
  ) {
    // Check if this is a byte stream
    const isByteStream = underlyingSource?.type === "bytes";

    if (isByteStream) {
      // Create BYOB stream
      const autoAllocateChunkSize =
        (underlyingSource as ReadableStreamUnderlyingByteSource)
          .autoAllocateChunkSize || 1024;
      this.#streamId = __andromeda__.internal_readable_stream_create_byob(
        autoAllocateChunkSize.toString(),
      );
    } else {
      // Create regular stream
      this.#streamId = __andromeda__.internal_readable_stream_create();
    }

    // Set up desired size based on strategy
    if (strategy?.highWaterMark !== undefined) {
      try {
        __andromeda__.internal_stream_set_desired_size(
          this.#streamId,
          strategy.highWaterMark,
        );
      } catch {
        // Ignore errors in setting desired size
      }
    }

    if (isByteStream) {
      // For byte streams, we don't create a default controller here
      // The controller will be created when needed
      this.#controller = null;
    } else {
      this.#controller = new ReadableStreamDefaultController<R>(
        this.#streamId,
        this,
      );
  // Keep the source's pull(), bound to the source, so read() can drive it
      const src = underlyingSource as ReadableStreamUnderlyingSource<R> | undefined;
      if (src && typeof src.pull === "function") {
        this.#pull = src.pull.bind(src);
      }
      if (src && typeof (src as any).cancel === "function") {
        this.#cancel = (src as any).cancel.bind(src);
      }
    }

    if (underlyingSource?.start) {
      try {
        const controller = isByteStream ?
          new ReadableByteStreamController(this.#streamId, this) :
          this.#controller!;
        // deno-lint-ignore no-explicit-any
        const result = underlyingSource.start(controller as any);
        if (result instanceof Promise) {
          result.catch((error) => {
            if (isByteStream) {
              new ReadableByteStreamController(this.#streamId, this).error(
                error,
              );
            } else {
              this.#controller?.error(error);
            }
          });
        }
      } catch (error) {
        if (isByteStream) {
          new ReadableByteStreamController(this.#streamId, this).error(error);
        } else {
          this.#controller?.error(error);
        }
      }
    }
  }

  [symbolForSetReader](reader: ReadableStreamDefaultReader<R> | null): void {
    this.#reader = reader;
  }

  // Called by a reader when its queue is empty. Returns false if there's no pull source
  // or the pull failed (which errors the stream). Concurrent reads share one pull.
  async [symbolForPull](): Promise<boolean> {
    if (!this.#pull) return false;
    if (this.#pullPromise) {
      // A pull is already in flight, so await it
      try {
        await this.#pullPromise;
      } catch {
        return false;
      }
      return true;
    }
    const controller = this.#controller;
    this.#pullPromise = (async () => {
      await this.#pull!(controller);
    })();
    try {
      await this.#pullPromise;
    } catch (error) {
      this.#controller?.error(error);
      this.#pullPromise = null;
      return false;
    }
    this.#pullPromise = null;
    return true;
  }

  // Run the source's cancel() exactly once. Errors from it are swallowed.
  [symbolForCancel](reason?: unknown): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    if (!this.#cancel) return;
    try {
      const result = this.#cancel(reason);
      if (result instanceof Promise) result.catch(() => {});
    } catch {
      // A throwing cancel() must not break stream cancellation
    }
  }

  get locked(): boolean {
    try {
      const state = __andromeda__.internal_stream_get_state(this.#streamId);
      const [, , locked] = state.split(":");
      return locked === "true";
    } catch {
      return false;
    }
  }

  cancel(reason?: unknown): Promise<void> {
    return new Promise((resolve) => {
      this[symbolForCancel](reason);
      __andromeda__.internal_readable_stream_cancel(this.#streamId);
      resolve();
    });
  }

  getReader(
    options?: { mode?: "byob"; },
  ): ReadableStreamDefaultReader<R> | ReadableStreamBYOBReader {
    if (this.locked) {
      throw new TypeError("ReadableStream is already locked");
    }

    // Lock the stream in the backend
    try {
      __andromeda__.internal_readable_stream_lock(this.#streamId);
    } catch (_) {
      throw new TypeError("Failed to lock ReadableStream");
    }

    if (options?.mode === "byob") {
      const byobReader = new ReadableStreamBYOBReader(this.#streamId, this);
      // deno-lint-ignore no-explicit-any
      this.#reader = byobReader as any;
      return byobReader;
    } else {
      this.#reader = new ReadableStreamDefaultReader<R>(this.#streamId, this);
      return this.#reader;
    }
  }

  pipeThrough<T>(
    transform: { readable: ReadableStream<T>; writable: WritableStream<R>; },
    options?: PipeOptions,
  ): ReadableStream<T> {
    const {
      preventClose = false,
      preventAbort = false,
      preventCancel = false,
      signal,
    } = options || {};

    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    // Instead of using backend operations, implement pipe through manually
    // This ensures compatibility and proper functionality
    (async () => {
      try {
        const reader = this.getReader();
        const writer = transform.writable.getWriter();

        // Handle abort signal
        const abortHandler = () => {
          if (!preventCancel) {
            this.cancel(signal?.reason);
          }
          if (!preventAbort) {
            transform.writable.abort(signal?.reason);
          }
        };

        if (signal) {
          signal.addEventListener("abort", abortHandler);
        }

        // Pipe data from this stream to the transform writable
        let result;
        // deno-lint-ignore no-explicit-any
        while (!(result = await (reader as any).read()).done) {
          await writer.write(result.value);
        }

        // Close the writer unless prevented
        if (!preventClose) {
          await writer.close();
        }

        reader.releaseLock();
        writer.releaseLock();

        // Clean up abort handler
        if (signal) {
          signal.removeEventListener("abort", abortHandler);
        }
      } catch (error) {
        // Handle pipe errors
        if (!preventAbort) {
          transform.writable.abort(error);
        }
        if (!preventCancel) {
          this.cancel(error);
        }
      }
    })();

    return transform.readable;
  }

  pipeTo(
    destination: WritableStream<R>,
    options?: PipeOptions,
  ): Promise<void> {
    const {
      preventClose = false,
      preventAbort = false,
      preventCancel = false,
      signal,
    } = options || {};

    return new Promise(async (resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }

      try {
        const reader = this.getReader();
        const writer = destination.getWriter();

        // Handle abort signal
        const abortHandler = () => {
          if (!preventCancel) {
            this.cancel(signal?.reason);
          }
          if (!preventAbort) {
            destination.abort(signal?.reason);
          }
          reject(new DOMException("Aborted", "AbortError"));
        };

        if (signal) {
          signal.addEventListener("abort", abortHandler);
        }

        let result;
        // deno-lint-ignore no-explicit-any
        while (!(result = await (reader as any).read()).done) {
          await writer.write(result.value);
        }

        if (!preventClose) {
          await writer.close();
        }

        reader.releaseLock();
        writer.releaseLock();

        if (signal) {
          signal.removeEventListener("abort", abortHandler);
        }

        resolve();
      } catch (error) {
        try {
          if (!preventAbort) {
            await destination.abort(error);
          }
          if (!preventCancel) {
            await this.cancel(error);
          }
        } catch {
          // Ignore cleanup errors
        }
        reject(error);
      }
    });
  }

  tee(): [ReadableStream<R>, ReadableStream<R>] {
    // WHATWG "tee a readable stream": one reader feeds both branches, and the source
    // is cancelled only once both branches are.
    if (this.locked) {
      throw new TypeError("ReadableStream is already locked");
    }

    const reader = this.getReader() as ReadableStreamDefaultReader<R>;
    let c1: any = null;
    let c2: any = null;
    let sourceReading = false;
    let closed = false;
    let canceled1 = false;
    let canceled2 = false;
    let reason1: unknown;
    let reason2: unknown;
    // Per-branch waiters: a branch's pull() resolves only once it actually has a chunk
    // (or is closed/errored), so overlapping reads don't resolve empty.
    const waiters1: Array<() => void> = [];
    const waiters2: Array<() => void> = [];
    const wake = (arr: Array<() => void>) => {
      while (arr.length) {
        const r = arr.shift();
        try {
          r?.();
        } catch (_e) { /* ignore */ }
      }
    };

    // Read at most one chunk from the source and give it to both branches
    const pumpOnce = async (): Promise<void> => {
      if (sourceReading || closed) return;
      sourceReading = true;
      let result: ReadableStreamReadResult<R>;
      try {
        result = await reader.read();
      } catch (error) {
        closed = true;
        sourceReading = false;
        if (!canceled1) c1?.error(error);
        if (!canceled2) c2?.error(error);
        wake(waiters1);
        wake(waiters2);
        return;
      }
      if (result.done) {
        closed = true;
        sourceReading = false;
        if (!canceled1) c1?.close();
        if (!canceled2) c2?.close();
        wake(waiters1);
        wake(waiters2);
        return;
      }
      if (!canceled1) c1?.enqueue(result.value);
      if (!canceled2) c2?.enqueue(result.value);
      sourceReading = false;
      // Both branches have the chunk, wake any waiters
      wake(waiters1);
      wake(waiters2);
    };

    const branchPull = (waiters: Array<() => void>): Promise<void> => {
      return new Promise<void>((resolve) => {
        if (closed) {
          resolve();
          return;
        }
        waiters.push(resolve);
        pumpOnce();
      });
    };

    const maybeCancelSource = () => {
      if (canceled1 && canceled2) {
        // Stop pumping and cancel the source once both branches gave up
        closed = true;
        try {
          reader.cancel(reason1 !== undefined ? reason1 : reason2);
        } catch (_e) { /* ignore */ }
      }
    };

    const branch1 = new ReadableStream<R>({
      // deno-lint-ignore no-explicit-any
      start(controller: any) {
        c1 = controller;
      },
      pull() {
        return branchPull(waiters1);
      },
      cancel(reason?: unknown) {
        canceled1 = true;
        reason1 = reason;
        wake(waiters1);
        maybeCancelSource();
      },
    });
    const branch2 = new ReadableStream<R>({
      // deno-lint-ignore no-explicit-any
      start(controller: any) {
        c2 = controller;
      },
      pull() {
        return branchPull(waiters2);
      },
      cancel(reason?: unknown) {
        canceled2 = true;
        reason2 = reason;
        wake(waiters2);
        maybeCancelSource();
      },
    });

    return [branch1, branch2];
  }

  [Symbol.asyncIterator](): AsyncIterator<R> {
    const reader = this.getReader();

    return {
      async next(): Promise<IteratorResult<R>> {
        const result = await reader.read();
        if (result.done) {
          return { done: true, value: undefined };
        }
        return { done: false, value: result.value };
      },

      async return(): Promise<IteratorResult<R>> {
        await reader.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  get _streamId(): string {
    return this.#streamId;
  }

  /**
   * Internal method to get the number of chunks queued in the stream
   */
  _getChunkCount(): number {
    try {
      const chunkCountResult = __andromeda__.internal_stream_get_chunk_count(
        this.#streamId,
      );
      return parseInt(chunkCountResult, 10) || 0;
    } catch {
      return 0;
    }
  }

  /**
   * Internal method to set the desired size for backpressure handling
   */
  _setDesiredSize(desiredSize: number): void {
    try {
      __andromeda__.internal_stream_set_desired_size(
        this.#streamId,
        desiredSize,
      );
    } catch {
      // Ignore errors
    }
  }
}

/**
 * ReadableByteStreamController implementation
 */
class ReadableByteStreamController {
  #streamId: string;
  #stream: ReadableStream;

  constructor(streamId: string, stream: ReadableStream) {
    this.#streamId = streamId;
    this.#stream = stream;
  }

  get byobRequest(): ReadableStreamBYOBRequest | null {
    try {
      const state = __andromeda__.internal_stream_get_state(this.#streamId);
      const [readableState] = state.split(":");

      if (readableState === "readable") {
        return new ReadableStreamBYOBRequest(this.#streamId);
      }
      return null;
    } catch {
      return null;
    }
  }

  get desiredSize(): number | null {
    try {
      const desiredSizeResult = __andromeda__.internal_stream_get_desired_size(
        this.#streamId,
      );
      const desiredSize = parseInt(desiredSizeResult, 10);

      if (isNaN(desiredSize)) {
        const state = __andromeda__.internal_stream_get_state(this.#streamId);
        const [readableState, , , chunkCount] = state.split(":");

        if (readableState === "closed" || readableState === "errored") {
          return 0;
        }

        const chunks = parseInt(chunkCount, 10) || 0;
        return Math.max(0, 1 - chunks);
      }

      return desiredSize;
    } catch {
      return 1;
    }
  }

  close(): void {
    __andromeda__.internal_readable_stream_close(this.#streamId);
  }

  enqueue(chunk: ArrayBufferView): void {
    if (!chunk || !chunk.buffer) {
      throw new TypeError("chunk must be an ArrayBufferView");
    }

    const bytes = new Uint8Array(
      chunk.buffer,
      chunk.byteOffset,
      chunk.byteLength,
    );
    const bytesString = Array.from(bytes).join(",");

    __andromeda__.internal_readable_stream_enqueue(this.#streamId, bytesString);
  }

  error(e?: unknown): void {
    const errorMessage = e instanceof Error ?
      e.message :
      String(e || "Byte stream error");
    if (!storedErrors.has(this.#streamId)) storedErrors.set(this.#streamId, e);
    __andromeda__.internal_readable_stream_error(this.#streamId, errorMessage);
  }
}

class ReadableStreamBYOBRequest {
  #streamId: string;
  #view: ArrayBufferView | null;

  constructor(streamId: string, view?: ArrayBufferView) {
    this.#streamId = streamId;
    this.#view = view || null;
  }

  get view(): ArrayBufferView | null {
    return this.#view;
  }

  respond(bytesWritten: number): void {
    if (bytesWritten < 0) {
      throw new RangeError("bytesWritten must be non-negative");
    }

    if (!this.#view) {
      throw new TypeError("Cannot respond with null view");
    }

    try {
      __andromeda__.internal_readable_stream_pull_into(
        this.#streamId,
        JSON.stringify(
          Array.from(
            new Uint8Array(
              this.#view.buffer,
              this.#view.byteOffset,
              bytesWritten,
            ),
          ),
        ),
        this.#view.byteOffset.toString(),
        bytesWritten.toString(),
      );
    } catch (error) {
      throw new Error(`Failed to respond: ${error}`);
    }
  }

  respondWithNewView(view: ArrayBufferView): void {
    if (!view || !view.buffer) {
      throw new TypeError("view must be an ArrayBufferView");
    }

    try {
      __andromeda__.internal_readable_stream_pull_into(
        this.#streamId,
        JSON.stringify(
          Array.from(
            new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
          ),
        ),
        view.byteOffset.toString(),
        view.byteLength.toString(),
      );
      this.#view = view;
    } catch (error) {
      throw new Error(`Failed to respond with new view: ${error}`);
    }
  }
}

class ReadableStreamBYOBReader {
  #streamId: string;
  #stream: ReadableStream;
  #closed: Promise<undefined>;

  constructor(streamId: string, stream: ReadableStream) {
    this.#streamId = streamId;
    this.#stream = stream;
    this.#closed = new Promise((resolve) => {
      // TODO Properly handle closed promise resolution
      setTimeout(() => resolve(undefined), 0);
    });
  }

  get closed(): Promise<undefined> {
    return this.#closed;
  }

  async cancel(reason?: unknown): Promise<void> {
    __andromeda__.internal_readable_stream_cancel(this.#streamId);
  }

  async read<T extends ArrayBufferView>(
    view: T,
  ): Promise<ReadableStreamReadResult<T>> {
    if (!view || !view.buffer) {
      throw new TypeError("read() requires a view argument");
    }

    const getElementSize = (v: ArrayBufferView): number => {
      if ("BYTES_PER_ELEMENT" in v && typeof v.BYTES_PER_ELEMENT === "number") {
        return v.BYTES_PER_ELEMENT;
      }
      return 1;
    };

    const bufferInfo = JSON.stringify({
      byteLength: view.byteLength,
      byteOffset: view.byteOffset,
      elementSize: getElementSize(view),
    });

    const result = __andromeda__.internal_readable_stream_byob_reader_read(
      this.#streamId,
      bufferInfo,
    );

    if (result === "done") {
      return { done: true, value: view };
    }

    if (result === "error") {
      throw new Error("Stream is in error state");
    }

    try {
      const response = JSON.parse(result);
      const bytesRead = response.bytesRead;
      const data = response.data;

      if (bytesRead === 0) {
        return { done: true, value: view };
      }

      const sourceArray = new Uint8Array(data);
      const targetArray = new Uint8Array(
        view.buffer,
        view.byteOffset,
        Math.min(bytesRead, view.byteLength),
      );
      targetArray.set(sourceArray.slice(0, targetArray.length));

      const ViewConstructor = view.constructor as new(
        buffer: ArrayBufferLike,
        byteOffset?: number,
        length?: number,
      ) => T;
      const resultView = new ViewConstructor(
        view.buffer,
        view.byteOffset,
        Math.floor(bytesRead / getElementSize(view)),
      );

      return { done: false, value: resultView };
    } catch (error) {
      throw new Error(`Failed to read from BYOB reader: ${error}`);
    }
  }

  releaseLock(): void {
    try {
      __andromeda__.internal_readable_stream_unlock(this.#streamId);
      // deno-lint-ignore no-explicit-any
      (this.#stream as any)[symbolForSetReader](null);
    } catch {
      // Ignore errors when releasing lock
    }
  }
}

function createReadableStreamFrom<T>(
  asyncIterable: AsyncIterable<T> | Iterable<T>,
): ReadableStream<T> {
  if (
    asyncIterable &&
    typeof (asyncIterable as AsyncIterable<T>)[Symbol.asyncIterator] ===
      "function"
  ) {
    return new ReadableStream<T>({
      async start(controller: ReadableStreamDefaultController<T>) {
        try {
          for await (const chunk of asyncIterable as AsyncIterable<T>) {
            controller.enqueue(chunk);
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
  }

  if (
    asyncIterable &&
    typeof (asyncIterable as Iterable<T>)[Symbol.iterator] === "function"
  ) {
    return new ReadableStream<T>({
      start(controller: ReadableStreamDefaultController<T>) {
        try {
          for (const chunk of asyncIterable as Iterable<T>) {
            controller.enqueue(chunk);
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
  }

  throw new TypeError(
    "createReadableStreamFrom() requires an iterable or async iterable",
  );
}

// @ts-ignore globalThis is not readonly
globalThis.ReadableStream = ReadableStream;
// @ts-ignore globalThis is not readonly
globalThis.ReadableByteStreamController = ReadableByteStreamController;
// @ts-ignore globalThis is not readonly
globalThis.ReadableStreamDefaultController = ReadableStreamDefaultController;
// @ts-ignore globalThis is not readonly
globalThis.ReadableStreamDefaultReader = ReadableStreamDefaultReader;
// @ts-ignore globalThis is not readonly
globalThis.ReadableStreamBYOBReader = ReadableStreamBYOBReader;
// @ts-ignore globalThis is not readonly
globalThis.ReadableStreamBYOBRequest = ReadableStreamBYOBRequest;
