async function fetchEncoded(label: string, url: string) {
  const res = await fetch(url, { cache: "no-store" });
  // Content-Encoding is stripped once the body is decoded
  const ce = res.headers.get("content-encoding") ?? "(stripped)";
  const body = await res.json() as Record<string, unknown>;
  const flag = Object.keys(body).find((k) => k.endsWith("ed")); // gzipped/deflated/brotli
  console.log(
    `  ${label.padEnd(8)} status ${res.status}  Content-Encoding: ${ce.padEnd(10)}  ` +
      `decoded JSON ok (${flag ? `${flag}=${String(body[flag])}` : "parsed"})`,
  );
}

async function main() {
  console.log("Fetching the same JSON under three different Content-Encodings:\n");
  await fetchEncoded("gzip", "https://httpbin.org/gzip");
  await fetchEncoded("deflate", "https://httpbin.org/deflate");
  await fetchEncoded("brotli", "https://httpbin.org/brotli");
  console.log(
    "\nOK — gzip/deflate/brotli were all decoded transparently by the same code.",
  );
}

main().catch((e) => {
  console.error("decompress_encodings example failed:", e);
});
