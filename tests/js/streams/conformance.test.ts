import { exit } from "andromeda:process";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function rejects(promise: Promise<unknown>, reason: unknown) {
  try {
    await promise;
  } catch (error) {
    assert(error === reason, "Rejection must preserve the original reason");
    return;
  }
  throw new Error("Expected rejection");
}

async function tick() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const tests: [string, () => Promise<void>][] = [
  ["default streams preserve arbitrary chunks", async () => {
    const object = { value: 1 };
    const values = [object, undefined, null, "text", 42];
    const stream = new ReadableStream({
      start(controller) {
        for (const value of values) controller.enqueue(value);
        controller.close();
      },
    });
    const reader = new ReadableStreamDefaultReader(stream);
    for (const value of values) {
      const result = await reader.read();
      assert(!result.done && result.value === value, "Chunk identity changed");
    }
    assert((await reader.read()).done, "Stream must finish after draining");
    await reader.closed;
  }],
  ["open streams wait for asynchronous producers", async () => {
    let controller: ReadableStreamDefaultController<number>;
    const stream = new ReadableStream<number>({
      start(c) {
        controller = c;
      },
    });
    const reader = stream.getReader();
    let settled = false;
    const read = reader.read().then((result) => {
      settled = true;
      return result;
    });
    let closed = false;
    reader.closed.then(() => {
      closed = true;
    });
    await tick();
    assert(!settled && !closed, "Open empty stream must remain pending");
    controller!.enqueue(7);
    assert((await read).value === 7, "Pending read lost its chunk");
    controller!.close();
    await reader.closed;
  }],
  [
    "read errors preserve identity and release rejects pending reads",
    async () => {
      const reason = { failure: true };
      let controller: ReadableStreamDefaultController;
      const stream = new ReadableStream({
        start(c) {
          controller = c;
        },
      });
      const reader = stream.getReader();
      const readError = rejects(reader.read(), reason);
      const closedError = rejects(reader.closed, reason);
      controller!.error(reason);
      await Promise.all([readError, closedError]);
      const pending = new ReadableStream().getReader();
      const read = pending.read().then(
        () => false,
        (e) => e instanceof TypeError,
      );
      pending.releaseLock();
      assert(await read, "Releasing a reader must reject pending reads");
    },
  ],
  [
    "readable strategies measure chunks and reject locked cancellation",
    async () => {
      let controller: ReadableStreamDefaultController<string>;
      const stream = new ReadableStream<string>({
        start(c) {
          controller = c;
        },
      }, {
        highWaterMark: 3,
        size(chunk) {
          return chunk.length;
        },
      });
      controller!.enqueue("abcd");
      assert(
        controller!.desiredSize === -1,
        "Queue must use the size algorithm",
      );
      const reader = stream.getReader();
      assert(
        await stream.cancel().then(() => false, (e) => e instanceof TypeError),
        "Locked cancellation must reject",
      );
      await reader.cancel();
      assert(
        controller!.desiredSize === 0,
        "Closed stream desired size must be zero",
      );
    },
  ],
  ["BYOB fills views and transfers buffers", async () => {
    let request: ReadableStreamBYOBRequest | null = null;
    const stream = new ReadableStream({
      type: "bytes",
      pull(controller) {
        request = controller.byobRequest;
        assert(request !== null && request.view !== null, "Missing BYOB view");
        new Uint8Array(request.view.buffer, request.view.byteOffset, 2).set([
          17,
          29,
        ]);
        request.respond(2);
        assert(request.view === null, "Responded request must be invalidated");
        controller.close();
      },
    });
    const reader = new ReadableStreamBYOBReader(stream);
    const buffer = new ArrayBuffer(8);
    const read = reader.read(new Uint8Array(buffer, 2, 4));
    assert(buffer.byteLength === 0, "BYOB input buffer must be detached");
    const result = await read;
    assert(
      !result.done && result.value.byteOffset === 2 &&
        result.value.length === 2,
      "Wrong BYOB result view",
    );
    assert(
      result.value[0] === 17 && result.value[1] === 29,
      "Wrong BYOB bytes",
    );
    const end = await reader.read(new Uint8Array(2));
    assert(
      end.done && end.value.byteLength === 0,
      "Closed BYOB read must return an empty view",
    );
  }],
  ["BYOB minimum counts elements and preserves unread bytes", async () => {
    let pulls = 0;
    const stream = new ReadableStream({
      type: "bytes",
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array([1, 2]));
        if (pulls === 3) controller.close();
      },
    });
    const reader = stream.getReader({ mode: "byob" });
    const first = await reader.read(new Uint16Array(4), { min: 2 });
    assert(
      !first.done && first.value.length === 2,
      "BYOB min must count typed-array elements",
    );
    const second = await reader.read(new Uint8Array(8));
    assert(
      !second.done && second.value.byteLength === 2,
      "BYOB must retain remaining data",
    );
    assert(
      (await reader.read(new Uint8Array(1))).done,
      "BYOB stream must close",
    );
  }],
  ["byte streams support auto allocation and replacement views", async () => {
    const stream = new ReadableStream({
      type: "bytes",
      autoAllocateChunkSize: 8,
      pull(controller) {
        const request = controller.byobRequest!;
        const view = request.view!;
        new Uint8Array(view.buffer, view.byteOffset, 1)[0] = 91;
        request.respondWithNewView(
          new Uint8Array(view.buffer, view.byteOffset, 1),
        );
        controller.close();
      },
    });
    const result = await stream.getReader().read();
    assert(
      !result.done && result.value.byteLength === 1 && result.value[0] === 91,
      "Auto-allocated read failed",
    );
    let rejected = false;
    try {
      new ReadableStream().getReader({ mode: "byob" });
    } catch (error) {
      rejected = error instanceof TypeError;
    }
    assert(rejected, "Default streams must reject BYOB readers");
  }],
  ["byte tee branches own independent buffers", async () => {
    const stream = new ReadableStream({
      type: "bytes",
      start(controller) {
        controller.enqueue(new Uint8Array([5, 6]));
        controller.close();
      },
    });
    const [left, right] = stream.tee();
    const a = await left.getReader({ mode: "byob" }).read(new Uint8Array(4));
    a.value[0] = 99;
    const b = await right.getReader().read();
    assert(
      b.value[0] === 5 && b.value[1] === 6,
      "Byte tee branches share mutable buffers",
    );
  }],
  ["writers serialize writes and implement backpressure", async () => {
    const calls: number[] = [];
    const completions: (() => void)[] = [];
    const stream = new WritableStream<number>({
      write(value) {
        calls.push(value);
        return new Promise<void>((resolve) => completions.push(resolve));
      },
    }, { highWaterMark: 1 });
    const writer = new WritableStreamDefaultWriter(stream);
    let ready = false;
    const first = writer.write(1);
    const second = writer.write(2);
    writer.ready.then(() => {
      ready = true;
    });
    await tick();
    assert(
      calls.length === 1 && !ready && writer.desiredSize === -1,
      "Writes must queue and apply backpressure",
    );
    completions.shift()!();
    await first;
    await tick();
    assert(
      calls.length === 2 && !ready,
      "Second write started early or pressure lifted early",
    );
    completions.shift()!();
    await second;
    await writer.ready;
    let closed = false;
    writer.closed.then(() => {
      closed = true;
    });
    await tick();
    assert(!closed, "Writer closed resolved before close");
    await writer.close();
    await writer.closed;
  }],
  ["sink errors propagate through write close and closed", async () => {
    const reason = { sink: "failed" };
    const stream = new WritableStream({
      write() {
        return Promise.reject(reason);
      },
    });
    const writer = stream.getWriter();
    const closed = rejects(writer.closed, reason);
    await rejects(writer.write("x"), reason);
    await closed;
    assert(
      await writer.close().then(
        () => false,
        (error) => error instanceof TypeError,
      ),
      "Closing an errored writer must reject",
    );
    const closing = new WritableStream({
      close() {
        throw reason;
      },
    });
    await rejects(closing.close(), reason);
  }],
  ["writable controller exposes abort signal", async () => {
    const reason = { cancelled: true };
    let signal: AbortSignal;
    let abortReason: unknown;
    const stream = new WritableStream({
      start(controller) {
        signal = controller.signal;
      },
      abort(value) {
        abortReason = value;
      },
    });
    await stream.abort(reason);
    assert(
      signal!.aborted && signal!.reason === reason && abortReason === reason,
      "Abort reason was lost",
    );
  }],
  ["transforms await start transform and flush", async () => {
    const events: string[] = [];
    const transform = new TransformStream<number, number>({
      async start() {
        await tick();
        events.push("start");
      },
      async transform(value, controller) {
        await tick();
        events.push("transform");
        controller.enqueue(value * 2);
      },
      async flush(controller) {
        await tick();
        events.push("flush");
        controller.enqueue(99);
      },
    });
    const values: number[] = [];
    const pipe = transform.readable.pipeTo(
      new WritableStream({
        write(value) {
          values.push(value);
        },
      }),
    );
    const writer = transform.writable.getWriter();
    await writer.write(3);
    await writer.close();
    await pipe;
    assert(
      events.join() === "start,transform,flush",
      "Transformer lifecycle ran out of order",
    );
    assert(values.join() === "6,99", "Transform output was lost");
  }],
  ["transform errors reject both sides", async () => {
    const reason = { transform: "failed" };
    const transform = new TransformStream({
      transform() {
        throw reason;
      },
    });
    const reader = transform.readable.getReader();
    const writer = transform.writable.getWriter();
    const closedRead = rejects(reader.closed, reason);
    const closedWrite = rejects(writer.closed, reason);
    const read = rejects(reader.read(), reason);
    await rejects(writer.write(1), reason);
    await Promise.all([read, closedRead, closedWrite]);
  }],
  ["pipe abort cancels source and aborts destination", async () => {
    const reason = { abort: "pipe" };
    let cancelled: unknown;
    let aborted: unknown;
    const controller = new AbortController();
    const source = new ReadableStream({
      cancel(value) {
        cancelled = value;
      },
    });
    const destination = new WritableStream({
      abort(value) {
        aborted = value;
      },
    });
    const pipe = rejects(
      source.pipeTo(destination, { signal: controller.signal }),
      reason,
    );
    controller.abort(reason);
    await pipe;
    assert(
      cancelled === reason && aborted === reason,
      "Pipe abort did not propagate",
    );
    assert(!source.locked && !destination.locked, "Pipe left streams locked");
  }],
  ["from and iteration preserve values and cancellation", async () => {
    const object = {};
    const values = [];
    for await (const value of ReadableStream.from([object, undefined])) {
      values.push(value);
    }
    assert(
      values.length === 2 && values[0] === object && values[1] === undefined,
      "from changed values",
    );
    let cancelled = false;
    const stream = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const iterator = stream.values({ preventCancel: true });
    await iterator.return!();
    assert(
      !cancelled && !stream.locked,
      "preventCancel iteration must release without cancelling",
    );
    await stream.cancel();
  }],
  ["queuing strategy getters have standard behavior", async () => {
    const count = new CountQueuingStrategy({ highWaterMark: 2 });
    const bytes = new ByteLengthQueuingStrategy({ highWaterMark: 4 });
    assert(
      count.size === new CountQueuingStrategy({ highWaterMark: 1 }).size,
      "Count size function identity changed",
    );
    assert(
      count.size(undefined) === 1 && bytes.size(new Uint8Array(3)) === 3,
      "Wrong strategy size",
    );
    assert(
      Object.getOwnPropertyDescriptor(
        CountQueuingStrategy.prototype,
        "highWaterMark",
      )!.get !== undefined,
      "highWaterMark must be a getter",
    );
  }],
];

const watchdog = setTimeout(() => {
  console.error("Streams tests timed out");
  exit(1);
}, 15000);

try {
  for (const [name, test] of tests) {
    await test();
    console.log("PASS " + name);
  }
  console.log("Streams conformance checks passed " + tests.length);
} finally {
  clearTimeout(watchdog);
}
