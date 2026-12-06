// Cancelling a streamed body early, with reader.cancel() and with an AbortSignal.
//
//   andromeda run examples/fetch/stream_cancel.ts
//
// A cancelled partial stream closes its connection instead of pooling it.

const G = globalThis as any;

async function readNThenCancel(origin: string) {
  console.log("1) reader.cancel() after 3 chunks:");
  const res = await fetch(
    `${origin}/drip?numbytes=40&duration=4&delay=0`,
    { cache: "no-store" },
  );
  const reader = res.body!.getReader();
  for (let i = 0; i < 3; i++) {
    const { done } = await reader.read();
    if (done) break;
    console.log(`     read chunk ${i + 1}`);
  }
  await reader.cancel();
  console.log("     cancelled — stopped without reading the rest");
}

async function abortMidStream(origin: string) {
  console.log("\n2) AbortController.abort() mid-stream:");
  const controller = new AbortController();
  const res = await fetch(
    `${origin}/drip?numbytes=40&duration=4&delay=0`,
    { cache: "no-store", signal: controller.signal },
  );
  const reader = res.body!.getReader();
  await reader.read();
  console.log("     read first chunk, then abort()");
  controller.abort();
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }
  } catch (e) {
    console.log(`     stream errored as expected: ${(e as Error).name || e}`);
  }
}

async function main() {
  const origin = "https://httpbin.org:443";
  G.__poolClear?.();

  await readNThenCancel(origin);
  await abortMidStream(origin);

  const pooled = G.__poolSize ? G.__poolSize(origin) : "(n/a)";
  console.log(
    `\nOK — idle pooled connections for origin = ${pooled} ` +
      "(cancelled/aborted partial streams close their connection, not pool it).",
  );
}

main().catch((e) => {
  console.error("stream_cancel example failed:", e);
});
