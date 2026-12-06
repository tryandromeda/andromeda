import { exit } from "andromeda:process";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
async function collect<T>(stream: ReadableStream<T>): Promise<T[]> {
  const result = [];
  for await (const chunk of stream) result.push(chunk);
  return result;
}
async function bytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks = await collect(stream);
  const result = new Uint8Array(
    chunks.reduce((size, chunk) => size + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
async function rejects(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert(error instanceof TypeError, "Expected a TypeError");
    return;
  }
  throw new Error("Expected a rejection");
}
const watchdog = setTimeout(() => {
  console.error("Codec stream tests timed out");
  exit(1);
}, 60000);
try {
  for (const format of ["gzip", "deflate", "deflate-raw", "brotli"]) {
    const compressed = await bytes(
      ReadableStream.from(["Hello ", "\ud83d", "", "\udc99"])
        .pipeThrough(new TextEncoderStream()).pipeThrough(
          new CompressionStream(format),
        ),
    );
    const input = Array.from(compressed, (byte) => new Uint8Array([byte]));
    const output = await collect(
      ReadableStream.from(input).pipeThrough(new DecompressionStream(format))
        .pipeThrough(new TextDecoderStream()),
    );
    assert(
      output.join("") === "Hello 💙",
      `${format} lost state across input chunks`,
    );
    const trailing = new Uint8Array(compressed.length + 1);
    trailing.set(compressed);
    await rejects(
      collect(
        ReadableStream.from([trailing]).pipeThrough(
          new DecompressionStream(format),
        ),
      ),
    );
    await rejects(
      collect(
        ReadableStream.from([compressed.slice(0, -1)]).pipeThrough(
          new DecompressionStream(format),
        ),
      ),
    );
    await rejects(
      collect(
        ReadableStream.from([new Uint8Array()]).pipeThrough(
          new DecompressionStream(format),
        ),
      ),
    );
    await rejects(
      collect(
        ReadableStream.from([new SharedArrayBuffer(1)]).pipeThrough(
          new CompressionStream(format),
        ),
      ),
    );
    const empty = await bytes(
      ReadableStream.from([]).pipeThrough(new CompressionStream(format)),
    );
    assert(
      (await bytes(
        ReadableStream.from([empty]).pipeThrough(
          new DecompressionStream(format),
        ),
      )).length === 0,
      `${format} did not encode an empty stream`,
    );
  }
  const badChecksum = await bytes(
    ReadableStream.from([new Uint8Array([65, 66, 67])]).pipeThrough(
      new CompressionStream("deflate"),
    ),
  );
  badChecksum[badChecksum.length - 4] ^= 1;
  const invalidDecoder = new DecompressionStream("deflate");
  const invalidReader = invalidDecoder.readable.getReader();
  const invalidWriter = invalidDecoder.writable.getWriter();
  await Promise.all([
    rejects(invalidReader.read()),
    rejects(invalidWriter.write(badChecksum)),
  ]);

  const shadowed = new Uint8Array([65]).buffer;
  Object.defineProperty(shadowed, "byteLength", {
    get() {
      throw new Error("Shadowed byteLength was read");
    },
  });
  assert(
    (await collect(
      ReadableStream.from([shadowed]).pipeThrough(new TextDecoderStream()),
    )).join("") === "A",
    "Decoder used a shadowed buffer length",
  );
  const shadowedCompressed = await bytes(
    ReadableStream.from([shadowed]).pipeThrough(new CompressionStream("gzip")),
  );
  assert(
    (await collect(
      ReadableStream.from([shadowedCompressed]).pipeThrough(
        new DecompressionStream("gzip"),
      ).pipeThrough(new TextDecoderStream()),
    )).join("") === "A",
    "Compression used a shadowed buffer length",
  );
  const large = new Uint8Array(200000);
  for (let i = 0; i < large.length; i++) large[i] = i % 251;
  for (const format of ["gzip", "deflate", "deflate-raw", "brotli"]) {
    const compressed = await bytes(
      ReadableStream.from([large]).pipeThrough(new CompressionStream(format)),
    );
    assert(compressed.length < large.length, "Large input was not compressed");
    const restored = await bytes(
      ReadableStream.from([compressed]).pipeThrough(
        new DecompressionStream(format),
      ),
    );
    assert(
      restored.length === large.length &&
        restored.every((value, i) => value === large[i]),
      "Large codec output was truncated",
    );
  }
  const lone = await bytes(
    ReadableStream.from(["\ud800", "", "a", "\udc00", "\ud800"])
      .pipeThrough(new TextEncoderStream()),
  );
  assert(
    new TextDecoder().decode(lone) === "\ufffda\ufffd\ufffd",
    "Unpaired surrogates did not become replacement characters",
  );
  const utf8 = [
    new Uint8Array([0xef]),
    new Uint8Array([0xbb]),
    new Uint8Array([0xbf, 0x61, 0xef, 0xbb, 0xbf]),
  ];
  assert(
    (await collect(
      ReadableStream.from(utf8).pipeThrough(new TextDecoderStream()),
    )).join("") === "a\ufeff",
    "Decoder did not handle a split initial BOM",
  );
  assert(
    (await collect(
      ReadableStream.from(utf8).pipeThrough(
        new TextDecoderStream("utf-8", { ignoreBOM: true }),
      ),
    )).join("") === "\ufeffa\ufeff",
    "ignoreBOM did not preserve BOMs",
  );
  await rejects(
    collect(
      ReadableStream.from([new Uint8Array([0xf0, 0x9f])]).pipeThrough(
        new TextDecoderStream("utf-8", { fatal: true }),
      ),
    ),
  );
  assert(
    (await collect(
      ReadableStream.from([new Uint8Array([0xf0, 0x9f])]).pipeThrough(
        new TextDecoderStream(),
      ),
    )).join("") === "\ufffd",
    "Decoder did not flush a partial character",
  );
  assert(
    (await collect(
      ReadableStream.from([new Uint8Array([0x90]), new Uint8Array([0x85])])
        .pipeThrough(new TextDecoderStream("Shift_JIS")),
    )).join("") === "水",
    "Legacy decoder lost incremental state",
  );
  const shared = new Uint8Array(new SharedArrayBuffer(1));
  shared[0] = 65;
  assert(
    (await collect(
      ReadableStream.from([shared]).pipeThrough(new TextDecoderStream()),
    )).join("") === "A",
    "Decoder rejected shared buffer input",
  );
  const encoder = new TextEncoderStream();
  const writer = encoder.writable.getWriter();
  let converted = false;
  const write = writer.write({
    toString() {
      converted = true;
      return "A";
    },
  } as any);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(!converted, "Encoder converted a chunk before readable demand");
  const reader = encoder.readable.getReader();
  assert(
    (await reader.read()).value![0] === 65 && converted,
    "Encoder did not resume after readable demand",
  );
  await write;
  await writer.close();
  assert((await reader.read()).done, "Encoder did not close");
  const worker = new Worker(new URL("./codecs.worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    const results = await new Promise<string[]>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent) => resolve(event.data);
      worker.onerror = (event: ErrorEvent) => reject(new Error(event.message));
    });
    assert(
      results.length === 4 && results.every((result) => result === "worker 💙"),
      "Codec streams did not work in a worker",
    );
  } finally {
    worker.terminate();
  }
  console.log("Codec streams passed");
} finally {
  clearTimeout(watchdog);
}
