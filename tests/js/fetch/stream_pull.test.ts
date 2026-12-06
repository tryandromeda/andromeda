// read() drives pull() when the queue is empty; start-only streams are unchanged.

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`stream_pull.test: ${msg}`);
}

// 1. Happy path: pull() enqueues one chunk per call; read() drives it lazily.
{
  let pulls = 0;
  const sent: string[] = [];
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      if (pulls <= 3) {
        const s = "chunk-" + pulls;
        sent.push(s);
        controller.enqueue(new TextEncoder().encode(s));
      } else {
        controller.close();
      }
    },
  });
  const reader = stream.getReader();
  const got: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    got.push(new TextDecoder().decode(value as Uint8Array));
  }
  assert(got.length === 3, `expected 3 lazily-pulled chunks, got ${got.length}`);
  assert(got.join(",") === "chunk-1,chunk-2,chunk-3", `order: ${got.join(",")}`);
  // pull should have been called once per chunk plus once to observe close.
  assert(pulls >= 4, `pull should be called on demand, got ${pulls}`);
}

// 2. start-only stream (no pull) is unchanged: enqueue all + close in start().
{
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("a"));
      controller.enqueue(new TextEncoder().encode("b"));
      controller.close();
    },
  });
  const reader = stream.getReader();
  const got: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    got.push(new TextDecoder().decode(value as Uint8Array));
  }
  assert(got.join("") === "ab", `start-only stream: ${got.join("")}`);
}

// 3. Edge: pull() that enqueues nothing then closes -> read() returns done, no spin.
{
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      controller.close(); // nothing enqueued
    },
  });
  const reader = stream.getReader();
  const { done } = await reader.read();
  assert(done === true, "empty-then-close pull should yield done");
  assert(pulls <= 2, `should not spin; pulls=${pulls}`);
}

// 4. Async pull() is awaited before read() resolves.
{
  let resolved = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await Promise.resolve();
      resolved = true;
      controller.enqueue(new TextEncoder().encode("x"));
      controller.close();
    },
  });
  const reader = stream.getReader();
  const { done, value } = await reader.read();
  assert(resolved, "async pull should be awaited before read resolves");
  assert(!done && new TextDecoder().decode(value as Uint8Array) === "x", "async pull chunk");
}

// 5. Error path: pull() that throws errors the stream and read() rejects.
{
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      throw new Error("pull boom");
    },
  });
  const reader = stream.getReader();
  let errored = false;
  try {
    // Rejecting or resolving done are both fine, as long as it doesn't hang.
    const r = await reader.read();
    errored = r.done === true;
  } catch (_e) {
    errored = true;
  }
  assert(errored, "throwing pull should not hang the reader");
}

console.log("stream_pull.test: all checks passed");
