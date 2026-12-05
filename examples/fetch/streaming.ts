// Response body streaming: chunks are read as they arrive off the socket.
//
//   andromeda run examples/fetch/streaming.ts

async function readStream(label: string, url: string) {
  console.log(`\n${label}: ${url}`);
  const start = Date.now();
  const res = await fetch(url, { cache: "no-store" });
  console.log(`  status ${res.status}, body is ${res.body ? "a ReadableStream" : "null"}`);
  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let chunks = 0;
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks++;
    totalBytes += value.length;
    const ms = Date.now() - start;
    const preview = decoder.decode(value).replace(/\s+/g, " ").slice(0, 60);
    console.log(`  +${ms}ms  chunk ${chunks} (${value.length} bytes): ${preview}`);
  }
  console.log(`  done: ${chunks} chunk(s), ${totalBytes} bytes total`);
}

async function main() {
  // 10 JSON lines, usually in several chunks
  await readStream("stream", "https://httpbin.org/stream/10");

  // /drip spreads `numbytes` over `duration` seconds
  await readStream(
    "drip",
    "https://httpbin.org/drip?numbytes=20&duration=2&delay=0",
  );

  console.log(
    "\nOK — chunks were read incrementally from the socket as they arrived.",
  );
}

main().catch((e) => {
  console.error("streaming example failed:", e);
});
