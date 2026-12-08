// Web Streams ReadableStream + TransformStream + TextEncoder/TextDecoder pipeline benchmark.
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const chunk = encoder.encode("andromeda streams benchmark chunk 0123456789\n".repeat(8));

for (let i = 0; i < 10; i++) {
  let produced = 0;
  const readable = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (produced < 8) {
        controller.enqueue(chunk);
        produced++;
      } else {
        controller.close();
      }
    },
  });

  const upper = new TransformStream<Uint8Array, Uint8Array>({
    transform(buf, controller) {
      const text = decoder.decode(buf);
      controller.enqueue(encoder.encode(text.toUpperCase()));
    },
  });

  const reader = readable.pipeThrough(upper).getReader();
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.length;
  }
  if (totalBytes !== chunk.length * 8) throw new Error("streams byte count mismatch");
}
