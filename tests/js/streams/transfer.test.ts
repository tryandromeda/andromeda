import { exit } from "andromeda:process";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
async function rejects(promise: Promise<unknown>, name?: string): Promise<any> {
  try {
    await promise;
  } catch (error) {
    if (name) {
      assert((error as Error).name === name, `Expected ${name}, got ${error}`);
    }
    return error;
  }
  throw new Error("Expected rejection");
}
function cloneError(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    assert(
      (error as Error).name === "DataCloneError",
      "Expected DataCloneError",
    );
    return;
  }
  throw new Error("Expected DataCloneError");
}
const delay = () => new Promise((resolve) => setTimeout(resolve, 10));
const watchdog = setTimeout(() => {
  console.error("Stream transfers timed out");
  exit(1);
}, 60000);
const worker = new Worker(new URL("./transfer.worker.ts", import.meta.url), {
  type: "module",
});
let receive: ((data: any) => void) | undefined;
worker.onmessage = (event: MessageEvent) => {
  const callback = receive;
  receive = undefined;
  if (!callback) {
    throw new Error("Unexpected public message from stream protocol");
  }
  callback(event.data);
};
worker.onerror = (event: ErrorEvent) => {
  throw new Error(event.message);
};
function request(
  kind: string,
  stream?: any,
  transfer = stream ? [stream] : [],
): Promise<any> {
  return new Promise((resolve, reject) => {
    receive = (data) =>
      data.failure ? reject(new Error(data.failure)) : resolve(data);
    worker.postMessage({ kind, stream }, { transfer });
  });
}
try {
  const source = new ReadableStream({
    start(c) {
      c.enqueue({ n: 1 });
      c.close();
    },
  });
  const { stream: simultaneousSink } = await request("duplex", source);
  const receipt = new Promise<any>((resolve) => {
    receive = resolve;
  });
  const simultaneousWriter = simultaneousSink.getWriter();
  await simultaneousWriter.write("opposite directions");
  assert(
    (await receipt).receipt === "opposite directions",
    "Transfers in opposite directions collided",
  );
  await simultaneousWriter.close();
  const result = await request("consume", ReadableStream.from([{ n: 1 }]));
  assert(result.chunks[0].n === 1, "Worker did not consume parent source");

  let slowPulls = 0;
  const slowSource = new ReadableStream({
    pull(controller) {
      controller.enqueue(++slowPulls);
      if (slowPulls === 5) controller.close();
    },
  }, { highWaterMark: 0 });
  const slowResult = request("slow-consume", slowSource);
  await delay();
  assert(slowPulls === 1, "Paused worker did not apply backpressure");
  assert((await slowResult).chunks.length === 5, "Resumed worker lost chunks");

  const wireBuffer = new Uint8Array([11, 12]).buffer;
  const wireEcho = request("echo", wireBuffer, new Set([wireBuffer]) as any);
  assert(
    wireBuffer.byteLength === 0,
    "Worker transfer did not detach ArrayBuffer",
  );
  assert(
    new Uint8Array((await wireEcho).stream)[1] === 12,
    "Worker buffer transfer changed bytes",
  );

  class CustomBytes extends Uint8Array {}
  const subclass = new ReadableStream({
    start(controller) {
      controller.enqueue(new CustomBytes([13]));
      controller.close();
    },
  });
  const subclassResult = await request("consume", subclass);
  assert(
    subclassResult.chunks[0] instanceof Uint8Array &&
      subclassResult.chunks[0][0] === 13,
    "Typed array subclass chunk lost its intrinsic type",
  );
  const localSubclassSource = new ReadableStream();
  const localSubclass = structuredClone({
    bytes: new CustomBytes([14]),
    stream: localSubclassSource,
  }, { transfer: [localSubclassSource] });
  assert(
    localSubclass.bytes instanceof Uint8Array && localSubclass.bytes[0] === 14,
    "Typed array subclass failed beside a transferred stream",
  );
  await localSubclass.stream.cancel();

  const entries: any[] = [];
  const sink = new WritableStream({
    write(value) {
      entries.push(value);
    },
  });
  await request("write", sink);
  assert(
    entries[0].value === 7 && entries[1] instanceof Uint8Array &&
      entries[1][1] === 9,
    "Transferred sink lost chunks",
  );

  const { stream: childSource } = await request("create");
  const reader = childSource.getReader();
  assert(
    (await reader.read()).value === "worker" && (await reader.read()).done,
    "Worker source did not close",
  );

  const { stream: transform } = await request("transform");
  assert(transform instanceof TransformStream, "Transform branding lost");
  const transformed = transform.readable.getReader();
  const writer = transform.writable.getWriter();
  await writer.write(4);
  assert(
    (await transformed.read()).value === 12,
    "Worker transform did not run",
  );
  await writer.close();
  assert((await transformed.read()).done, "Worker transform did not close");

  let cancelled: any;
  await request(
    "cancel",
    new ReadableStream({
      cancel(reason) {
        cancelled = reason;
      },
    }),
  );
  await delay();
  assert(
    cancelled.cancelled === true,
    "Cancellation did not cross worker boundary",
  );
  let aborted: any;
  await request(
    "abort",
    new WritableStream({
      abort(reason) {
        aborted = reason;
      },
    }),
  );
  await delay();
  assert(aborted.aborted === true, "Abort did not cross worker boundary");

  const { stream: failingSource } = await request("source-error");
  assert(
    (await rejects(failingSource.getReader().read())).message ===
      "source failed",
    "Source error lost",
  );
  const { stream: failingSink } = await request("sink-error");
  const failingWriter = failingSink.getWriter();
  failingWriter.closed.catch(() => {});
  await failingWriter.write(1);
  assert(
    (await rejects(failingWriter.closed)).message === "sink failed",
    "Sink error lost",
  );

  const bytes = new ReadableStream({
    type: "bytes",
    start(c) {
      c.enqueue(new Uint8Array([1, 2]));
      c.close();
    },
  });
  const { stream: echoed } = await request("echo", bytes);
  const echoReader = echoed.getReader();
  assert(
    (await echoReader.read()).value[1] === 2 && (await echoReader.read()).done,
    "Retransfer lost bytes",
  );

  let pulls = 0;
  const paced = new ReadableStream({
    pull(c) {
      c.enqueue(++pulls);
    },
  }, { highWaterMark: 0 });
  const pacedClone = structuredClone(paced, { transfer: [paced] });
  await delay();
  assert(
    paced.locked && pulls === 1,
    "Transfer must relieve one chunk of backpressure",
  );
  await pacedClone.cancel();

  const original = { object: true };
  const local = new ReadableStream({
    start(c) {
      c.enqueue(original);
      c.close();
    },
  });
  const pair = structuredClone([local, local], { transfer: [local] });
  assert(
    pair[0] === pair[1],
    "Repeated transferred reference changed identity",
  );
  const value = (await pair[0].getReader().read()).value;
  assert(
    value !== original && value.object,
    "Transferred chunk was not cloned",
  );
  const badChunk = new ReadableStream({
    start(c) {
      c.enqueue(() => {});
    },
  });
  const badClone = structuredClone(badChunk, { transfer: [badChunk] });
  await rejects(badClone.getReader().read(), "DataCloneError");

  const unlisted = new ReadableStream();
  cloneError(() => structuredClone(unlisted));
  const locked = new ReadableStream();
  locked.getReader();
  const buffer = new ArrayBuffer(3);
  cloneError(() => worker.postMessage({ buffer, locked }, [buffer, locked]));
  assert(
    buffer.byteLength === 3,
    "Invalid stream transfer detached unrelated buffer",
  );
  const overlap = new TransformStream();
  cloneError(() =>
    structuredClone(overlap, { transfer: [overlap, overlap.readable] })
  );
  assert(
    !overlap.readable.locked && !overlap.writable.locked,
    "Invalid transform transfer locked a component",
  );
  const unlocked = new ReadableStream();
  cloneError(() =>
    structuredClone({
      get lock() {
        unlocked.getReader();
        return 1;
      },
    }, { transfer: [unlocked] })
  );

  const second = new Worker(new URL("./transfer.worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    const { stream: forwarded } = await request("create");
    const consumed = new Promise<any>((resolve) => {
      second.onmessage = (event: MessageEvent) => resolve(event.data);
    });
    second.postMessage({ kind: "consume", stream: forwarded }, [forwarded]);
    assert(
      (await consumed).chunks[0] === "worker",
      "Transfer between distinct workers failed",
    );
  } finally {
    second.terminate();
  }

  let locksSeen = false;
  const later = new ReadableStream();
  const reentrant = new ReadableStream({
    pull() {
      locksSeen = later.locked;
    },
  }, { highWaterMark: 0 });
  await delay();
  const transferred = structuredClone([reentrant, later], {
    transfer: [reentrant, later],
  });
  assert(
    locksSeen,
    "User source callback ran before all transfer locks were acquired",
  );
  await transferred[0].cancel();
  await transferred[1].cancel();

  let parentTransformRan = false;
  const parentTransform = new TransformStream({
    transform(value, controller) {
      parentTransformRan = true;
      controller.enqueue(value + 1);
    },
  });
  const { stream: returnedTransform } = await request("echo", parentTransform);
  const returnedReader = returnedTransform.readable.getReader();
  const returnedWriter = returnedTransform.writable.getWriter();
  await returnedWriter.write(6);
  assert(
    (await returnedReader.read()).value === 7 && parentTransformRan,
    "Retransferred transform did not run in its original realm",
  );
  await returnedWriter.close();
  assert(
    (await returnedReader.read()).done,
    "Retransferred transform did not close",
  );

  let lifetimeController: ReadableStreamDefaultController;
  const lifetimeSource = new ReadableStream({
    start(controller) {
      lifetimeController = controller;
    },
  }, { highWaterMark: 0 });
  function pendingReadOnly(): Promise<any> {
    return structuredClone(lifetimeSource, { transfer: [lifetimeSource] })
      .getReader().read().then((result) => result);
  }
  const lifetimeRead = pendingReadOnly();
  for (let i = 0; i < 12; i++) {
    const garbage = [];
    for (let j = 0; j < 10000; j++) garbage.push({ j, text: "temporary" + j });
    await delay();
  }
  lifetimeController!.enqueue(17);
  lifetimeController!.close();
  assert(
    (await lifetimeRead).value === 17,
    "Pending read promise lost its transferred connection during collection",
  );

  const { stream: pending } = await request("pending");
  const pendingReader = pending.getReader();
  const pendingRead = pendingReader.read();
  pendingReader.closed.catch(() => {});
  worker.terminate();
  await rejects(pendingRead, "TypeError");

  const stopping = new Worker(
    new URL("./transfer.worker.ts", import.meta.url),
    { type: "module" },
  );
  let sourceCancelled = false;
  const survivingSource = new ReadableStream({
    cancel() {
      sourceCancelled = true;
    },
  });
  stopping.postMessage({ kind: "close", stream: survivingSource }, [
    survivingSource,
  ]);
  for (let i = 0; i < 100 && !sourceCancelled; i++) await delay();
  assert(
    sourceCancelled,
    "Worker self-close did not cancel an exported source",
  );
  const afterExit = new ReadableStream();
  stopping.postMessage(afterExit, [afterExit]);
  assert(
    !afterExit.locked,
    "Posting to an exited worker leaked a stream transfer",
  );
  stopping.terminate();
  console.log("Stream transfers passed");
} finally {
  worker.terminate();
  clearTimeout(watchdog);
}
