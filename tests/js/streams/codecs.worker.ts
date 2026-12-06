async function run(): Promise<void> {
  const results: string[] = [];
  for (const format of ["gzip", "deflate", "deflate-raw", "brotli"]) {
    const source = ReadableStream.from(["worker ", "\ud83d", "\udc99"])
      .pipeThrough(new TextEncoderStream())
      .pipeThrough(new CompressionStream(format))
      .pipeThrough(new DecompressionStream(format))
      .pipeThrough(new TextDecoderStream());
    let result = "";
    for await (const chunk of source) result += chunk;
    results.push(result);
  }
  (globalThis as any).postMessage(results);
}
run().catch((error) =>
  (globalThis as any).postMessage({ failure: String(error) })
);
