import { exit } from "andromeda:process";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const tests: [string, () => Promise<void>][] = [
  ["BYOB leaves unconsumed bytes in their original queue entry", async () => {
    const source = new ReadableStream({
      type: "bytes",
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
    });
    const byob = source.getReader({ mode: "byob" });
    const first = await byob.read(new Uint16Array(2));
    assert(first.value!.byteLength === 2, "BYOB must return complete elements");
    byob.releaseLock();
    const reader = source.getReader();
    const tail = await reader.read();
    assert(
      tail.value!.byteOffset === 2 && tail.value!.buffer.byteLength === 3,
      "Unconsumed byte was copied instead of retained",
    );
    assert(tail.value![0] === 3, "Unconsumed byte changed");
    await reader.cancel();
  }],
  [
    "byte tee propagates idle source errors after switching readers",
    async () => {
      let controller: ReadableByteStreamController;
      const source = new ReadableStream({
        type: "bytes",
        start(value) {
          controller = value;
        },
      });
      const [left, right] = source.tee();
      const byob = left.getReader({ mode: "byob" });
      const reader = right.getReader();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const pending = byob.read(new Uint8Array(1));
      const request = controller!.byobRequest!;
      request.view![0] = 7;
      request.respond(1);
      await pending;
      const reason = { source: "failed" };
      let rejected = false;
      reader.closed.then(() => {}, (error) => {
        rejected = error === reason;
      });
      byob.closed.catch(() => {});
      controller!.error(reason);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert(rejected, "Idle tee branch did not receive its source error");
    },
  ],
  ["invalid transfer lists do not detach earlier buffers", async () => {
    const valid = new ArrayBuffer(2);
    const detached = new ArrayBuffer(2);
    structuredClone(detached, { transfer: [detached] });
    let rejected = false;
    try {
      structuredClone({}, { transfer: [valid, detached] });
    } catch (error) {
      rejected = error instanceof DOMException &&
        error.name === "DataCloneError";
    }
    assert(rejected, "Detached transfer entry must reject");
    assert(
      valid.byteLength === 2,
      "Invalid transfer list detached a valid buffer",
    );
  }],
  ["reader methods reject the other reader type", async () => {
    const bytes = new ReadableStream({
      type: "bytes",
      start(controller) {
        controller.enqueue(new Uint8Array([7]));
      },
    });
    const byob = bytes.getReader({ mode: "byob" });
    const wrongRead = ReadableStreamDefaultReader.prototype.read.call(byob);
    assert(
      await wrongRead.then(() => false, (error) => error instanceof TypeError),
      "Default reader method accepted a BYOB reader",
    );
    let rejected = false;
    try {
      ReadableStreamDefaultReader.prototype.releaseLock.call(byob);
    } catch (error) {
      rejected = error instanceof TypeError;
    }
    assert(rejected && bytes.locked, "Wrong reader prototype released a lock");
    assert(
      (await byob.read(new Uint8Array(1))).value![0] === 7,
      "Wrong reader method consumed data",
    );
    await byob.cancel();
  }],
  ["synthetic abort events do not cancel pipes", async () => {
    const abort = new AbortController();
    let controller: ReadableStreamDefaultController;
    const source = new ReadableStream({
      start(value) {
        controller = value;
      },
    });
    const destination = new WritableStream();
    let settled = false;
    const pipe = source.pipeTo(destination, { signal: abort.signal });
    pipe.then(() => {
      settled = true;
    }, () => {
      settled = true;
    });
    abort.signal.dispatchEvent(new Event("abort"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert(!settled, "Synthetic abort event cancelled a pipe");
    controller!.close();
    await pipe;
  }],
  ["event listeners cannot suppress pipe cancellation", async () => {
    const abort = new AbortController();
    abort.signal.addEventListener(
      "abort",
      (event) => event.stopImmediatePropagation(),
    );
    const reason = { cancel: "pipe" };
    let rejection: unknown;
    const source = new ReadableStream();
    const destination = new WritableStream();
    const pipe = source.pipeTo(destination, { signal: abort.signal });
    pipe.catch((error) => {
      rejection = error;
    });
    abort.abort(reason);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert(rejection === reason, "An event listener suppressed cancellation");
    assert(
      !source.locked && !destination.locked,
      "Cancelled pipe retained its locks",
    );
  }],
  ["pipe cancellation does not call public listener methods", async () => {
    const abort = new AbortController();
    abort.signal.addEventListener = () => {
      throw new Error("Public listener method called");
    };
    abort.signal.removeEventListener = () => {
      throw new Error("Public listener method called");
    };
    let controller: ReadableStreamDefaultController;
    const source = new ReadableStream({
      start(value) {
        controller = value;
      },
    });
    const destination = new WritableStream();
    const pipe = source.pipeTo(destination, { signal: abort.signal });
    controller!.close();
    await pipe;
    assert(!source.locked && !destination.locked, "Pipe retained its locks");
  }],
  ["ReadableStream.from applies WebIDL async sequence conversion", async () => {
    let rejected = false;
    try {
      ReadableStream.from("a😀b");
    } catch (error) {
      rejected = error instanceof TypeError;
    }
    assert(rejected, "Primitive strings must reject during WebIDL conversion");
    const values: string[] = [];
    for await (const value of ReadableStream.from(Object("a😀b"))) {
      values.push(value);
    }
    assert(
      values.join("|") === "a|😀|b",
      "String iterable did not preserve code points",
    );
  }],
];

let failures = 0;
const deadline = setTimeout(() => exit(1), 10000);
try {
  for (const [name, test] of tests) {
    try {
      await test();
      console.log("PASS " + name);
    } catch (error) {
      failures++;
      console.error("FAIL " + name + " " + String(error));
    }
  }
} finally {
  clearTimeout(deadline);
}
if (failures) throw new Error("Stream edge cases failed " + failures);
console.log("Stream edge cases passed");
