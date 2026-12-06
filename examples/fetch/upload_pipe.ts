// Pipe one response's body straight into another request's body.
//
//   andromeda run examples/fetch/upload_pipe.ts

async function main() {
  const sourceUrl = "https://httpbin.org/robots.txt";
  const sinkUrl = "https://httpbin.org/anything";

  console.log(`GET  ${sourceUrl}`);
  const source = await fetch(sourceUrl, { cache: "no-store" });
  console.log(`  status ${source.status}, body is ${source.body ? "a ReadableStream" : "null"}`);
  if (!source.body) return;

  // Sent as chunked frames as bytes arrive
  console.log(`\nPOST ${sinkUrl}  (body = the source's live stream)`);
  const sink = await fetch(sinkUrl, {
    method: "POST",
    body: source.body,
    duplex: "half",
  } as any);

  // /anything echoes the request body back in `data`.
  const echoed = await sink.json() as { data?: string };
  const relayed = echoed.data ?? "";
  console.log(`  status ${sink.status}`);
  console.log(`  server received ${relayed.length} bytes:`);
  console.log("  " + relayed.split("\n").slice(0, 3).join("\n  "));

  if (relayed.length > 0) {
    console.log("\nOK — the source body streamed through to the destination without buffering.");
  } else {
    console.log("\nNote: the destination received an empty body.");
  }
}

main().catch((e) => {
  console.error("upload_pipe example failed:", e);
});
