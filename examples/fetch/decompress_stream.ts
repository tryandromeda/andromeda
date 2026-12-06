// Streaming gzip decompression: response.body yields decoded bytes as data arrives.
async function main() {
  const url = "https://httpbin.org/gzip";
  console.log(`GET ${url} (Content-Encoding: gzip, decoded while streaming)\n`);

  const res = await fetch(url, { cache: "no-store" });
  console.log(`  status ${res.status}`);
  console.log(`  Content-Encoding header on response: ${res.headers.get("content-encoding") ?? "(stripped — body is decoded)"}`);
  if (!res.body) {
    console.log("  no body");
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let chunks = 0;
  const start = Date.now();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks++;
    text += decoder.decode(value, { stream: true });
    console.log(`  +${Date.now() - start}ms  decoded chunk ${chunks} (+${value.length} bytes, ${text.length} total)`);
  }

  // httpbin reports gzipped:true in the body
  let gzipped = "?";
  try {
    gzipped = String((JSON.parse(text) as { gzipped?: boolean }).gzipped);
  } catch { /* ignore */ }
  console.log(`\nOK — decoded ${text.length} bytes of JSON incrementally (gzipped=${gzipped}).`);
}

main().catch((e) => {
  console.error("decompress_stream example failed:", e);
});
