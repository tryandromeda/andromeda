// Parse newline-delimited JSON as it streams in (same pattern as SSE).
//
//   andromeda run examples/fetch/stream_ndjson.ts

async function main() {
  const n = 8;
  const url = `https://httpbin.org/stream/${n}`;
  console.log(`Reading ${n} newline-delimited JSON records from /stream/${n}\n`);

  const res = await fetch(url, { cache: "no-store" });
  if (!res.body) {
    console.log("  no body");
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let count = 0;
  const start = Date.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // A partial trailing line stays buffered for the next chunk
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === "") continue;
      count++;
      const ms = Date.now() - start;
      let id: unknown = "?";
      try {
        id = JSON.parse(line).id;
      } catch {
        id = "(unparsed)";
      }
      console.log(`  +${ms}ms  record ${count}: id=${id} (${line.length} bytes)`);
    }
  }
  // Flush any trailing record with no final newline.
  if (buffer.trim() !== "") {
    count++;
    console.log(`  record ${count}: ${buffer.trim().length} bytes (no trailing newline)`);
  }

  console.log(`\nOK — parsed ${count} record(s) as they streamed in.`);
}

main().catch((e) => {
  console.error("stream_ndjson example failed:", e);
});
