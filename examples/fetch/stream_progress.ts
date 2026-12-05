// Download progress from Content-Length while the body streams in.
//
//   andromeda run examples/fetch/stream_progress.ts

async function main() {
  const total = 2048;
  const url = `https://httpbin.org/drip?numbytes=${total}&duration=3&delay=0`;
  console.log(`Downloading ${total} bytes from /drip over ~3s\n`);

  const res = await fetch(url, { cache: "no-store" });
  const contentLength = Number(res.headers.get("content-length")) || 0;
  console.log(`  status ${res.status}, Content-Length: ${contentLength || "(unknown)"}`);
  if (!res.body) {
    console.log("  no body");
    return;
  }

  const reader = res.body.getReader();
  let received = 0;
  let lastPct = -1;
  const start = Date.now();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    const pct = contentLength ? Math.floor((received / contentLength) * 100) : 0;
    // /drip sends a byte at a time, so only redraw every 5%
    if (pct !== lastPct && pct % 5 === 0) {
      lastPct = pct;
      const ms = Date.now() - start;
      const bar = "#".repeat(pct / 5).padEnd(20, ".");
      console.log(`  +${ms}ms  [${bar}] ${pct}%  (${received}/${contentLength} bytes)`);
    }
  }

  console.log(
    `\nOK — received ${received} bytes incrementally` +
      (received === contentLength ? " (matches Content-Length)." : "."),
  );
}

main().catch((e) => {
  console.error("stream_progress example failed:", e);
});
