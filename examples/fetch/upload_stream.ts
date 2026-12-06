// Streaming request body: a ReadableStream body is sent as HTTP/1.1 chunked frames.
//
//   andromeda run examples/fetch/upload_stream.ts

async function main() {
  // A body produced lazily, one piece at a time.
  const pieces = ["alpha ", "beta ", "gamma ", "delta"];
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < pieces.length) {
        console.log(`  streaming piece ${i + 1}/${pieces.length}: "${pieces[i]}"`);
        controller.enqueue(new TextEncoder().encode(pieces[i++]));
      } else {
        controller.close();
      }
    },
  });

  console.log("POST https://httpbin.org/post with a streamed (chunked) body\n");
  const res = await fetch("https://httpbin.org/post", {
    method: "POST",
    body,
    // Required by the Fetch standard for a ReadableStream upload body.
    duplex: "half",
  } as any);

  const json = await res.json() as { data?: string; headers?: Record<string, string> };
  const sent = pieces.join("");
  console.log(`\n  status ${res.status}`);
  console.log(`  server received data: ${JSON.stringify(json.data)}`);
  console.log(`  server saw Transfer-Encoding: ${json.headers?.["Transfer-Encoding"] ?? "(none)"}`);

  if (json.data === sent) {
    console.log("\nOK — the streamed body arrived intact as chunked frames.");
  } else {
    console.log(`\nMismatch: expected ${JSON.stringify(sent)}.`);
  }
}

main().catch((e) => {
  console.error("upload_stream example failed:", e);
});
