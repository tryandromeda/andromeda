// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const collectedCodecs = new FinalizationRegistry<number>((id) =>
  __andromeda__.internal_stream_codec_release(id)
);
type CodecStreams = { readable: ReadableStream; writable: WritableStream };
const compressionStreams = new WeakMap<object, CodecStreams>();
const decompressionStreams = new WeakMap<object, CodecStreams>();
const encoderStreams = new WeakMap<object, CodecStreams>();
const decoderStreams = new WeakMap<
  object,
  CodecStreams & { encoding: string; fatal: boolean; ignoreBOM: boolean }
>();

function streamString(value: any): string {
  if (typeof value === "symbol") {
    throw new TypeError("Cannot convert a Symbol to a string");
  }
  return String(value);
}
const codecTypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const codecTypedBuffer = Object.getOwnPropertyDescriptor(
  codecTypedArrayPrototype,
  "buffer",
)!.get!;
const codecTypedOffset = Object.getOwnPropertyDescriptor(
  codecTypedArrayPrototype,
  "byteOffset",
)!.get!;
const codecTypedLength = Object.getOwnPropertyDescriptor(
  codecTypedArrayPrototype,
  "byteLength",
)!.get!;
const codecDataBuffer = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  "buffer",
)!.get!;
const codecDataOffset = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  "byteOffset",
)!.get!;
const codecDataLength = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  "byteLength",
)!.get!;
const codecBufferLength = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)!.get!;
const codecSharedLength = Object.getOwnPropertyDescriptor(
  SharedArrayBuffer.prototype,
  "byteLength",
)!.get!;
function codecBufferInfo(value: unknown): [number, boolean] {
  try {
    return [apply(codecBufferLength, value, []), false];
  } catch {
    return [apply(codecSharedLength, value, []), true];
  }
}
function codecInput(value: any, allowShared: boolean): ArrayBuffer {
  let buffer: ArrayBufferLike;
  let offset = 0;
  let info: [number, boolean];
  let length: number;
  try {
    info = codecBufferInfo(value);
    buffer = value;
    length = info[0];
  } catch {
    let dataView = false;
    try {
      buffer = apply(codecTypedBuffer, value, []);
    } catch {
      buffer = apply(codecDataBuffer, value, []);
      dataView = true;
    }
    info = codecBufferInfo(buffer);
    if (!info[1] && detachedBuffer(buffer)) return new ArrayBuffer(0);
    offset = apply(dataView ? codecDataOffset : codecTypedOffset, value, []);
    length = apply(dataView ? codecDataLength : codecTypedLength, value, []);
  }
  if (info[1] && !allowShared) {
    throw new TypeError("Shared buffers are not allowed");
  }
  if (!info[1] && detachedBuffer(buffer)) return new ArrayBuffer(0);
  return new Uint8Array(new Uint8Array(buffer, offset, length)).buffer;
}

function codecTransform(
  kind: "compress" | "decompress" | "decode",
  format: string,
  fatal = false,
  ignoreBOM = false,
): CodecStreams {
  const handle = {
    id: __andromeda__.internal_stream_codec_create(
      kind,
      format,
      fatal,
      ignoreBOM,
    ),
  };
  collectedCodecs.register(handle, handle.id, handle);
  const release = () => {
    if (handle.id) __andromeda__.internal_stream_codec_release(handle.id);
    handle.id = 0;
    collectedCodecs.unregister(handle);
  };
  const process = (
    input: ArrayBuffer,
    finish: boolean,
    controller: TransformStreamDefaultController,
  ) => {
    try {
      const [output, invalid] = __andromeda__.internal_stream_codec_process(
        handle.id,
        input,
        finish,
      );
      if (output.length) controller.enqueue(output);
      if (invalid) {
        throw new TypeError(
          kind === "decode"
            ? "Invalid encoded data"
            : "Invalid compressed data",
        );
      }
    } catch (reason) {
      release();
      throw reason;
    } finally {
      if (finish) release();
    }
  };
  return new TransformStream({
    transform(chunk: unknown, controller: TransformStreamDefaultController) {
      try {
        process(codecInput(chunk, kind === "decode"), false, controller);
      } catch (reason) {
        release();
        throw reason;
      }
    },
    flush(controller: TransformStreamDefaultController) {
      process(new ArrayBuffer(0), true, controller);
    },
    cancel() {
      release();
    },
  });
}
function compressionFormat(value: any): string {
  const format = streamString(value);
  if (!["gzip", "deflate", "deflate-raw", "brotli"].includes(format)) {
    throw new TypeError("Unsupported compression format");
  }
  return format;
}
class CompressionStream {
  constructor(format: string) {
    if (arguments.length === 0) {
      throw new TypeError("Compression format is required");
    }
    compressionStreams.set(
      this,
      codecTransform("compress", compressionFormat(format)),
    );
  }
  get readable(): ReadableStream<Uint8Array> {
    return required(compressionStreams, this).readable;
  }
  get writable(): WritableStream<BufferSource> {
    return required(compressionStreams, this).writable;
  }
}
class DecompressionStream {
  constructor(format: string) {
    if (arguments.length === 0) {
      throw new TypeError("Compression format is required");
    }
    decompressionStreams.set(
      this,
      codecTransform("decompress", compressionFormat(format)),
    );
  }
  get readable(): ReadableStream<Uint8Array> {
    return required(decompressionStreams, this).readable;
  }
  get writable(): WritableStream<BufferSource> {
    return required(decompressionStreams, this).writable;
  }
}
class TextDecoderStream {
  constructor(label: string = "utf-8", options: any = undefined) {
    const name = streamString(label);
    const settings = dictionary(options);
    const fatal = Boolean(settings.fatal);
    const ignoreBOM = Boolean(settings.ignoreBOM);
    const encoding = __andromeda__.internal_stream_encoding(name);
    const stream = codecTransform("decode", encoding, fatal, ignoreBOM);
    decoderStreams.set(this, {
      readable: stream.readable,
      writable: stream.writable,
      encoding,
      fatal,
      ignoreBOM,
    });
  }
  get encoding(): string {
    return required(decoderStreams, this).encoding;
  }
  get fatal(): boolean {
    return required(decoderStreams, this).fatal;
  }
  get ignoreBOM(): boolean {
    return required(decoderStreams, this).ignoreBOM;
  }
  get readable(): ReadableStream<string> {
    return required(decoderStreams, this).readable;
  }
  get writable(): WritableStream<AllowSharedBufferSource> {
    return required(decoderStreams, this).writable;
  }
}
class TextEncoderStream {
  constructor() {
    let pending: number | undefined;
    const stream = new TransformStream({
      transform(chunk: unknown, controller: TransformStreamDefaultController) {
        let input = streamString(chunk);
        if (pending !== undefined) {
          input = String.fromCharCode(pending) + input;
          pending = undefined;
        }
        const bytes: number[] = [];
        for (let i = 0; i < input.length; i++) {
          let point = input.charCodeAt(i);
          if (point >= 0xd800 && point <= 0xdbff) {
            if (i + 1 === input.length) {
              pending = point;
              break;
            }
            const next = input.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
              point = 0x10000 + ((point - 0xd800) << 10) + next - 0xdc00;
              i++;
            } else point = 0xfffd;
          } else if (point >= 0xdc00 && point <= 0xdfff) point = 0xfffd;
          if (point < 0x80) bytes.push(point);
          else if (point < 0x800) {
            bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
          } else if (point < 0x10000) {
            bytes.push(
              0xe0 | (point >> 12),
              0x80 | ((point >> 6) & 0x3f),
              0x80 | (point & 0x3f),
            );
          } else {bytes.push(
              0xf0 | (point >> 18),
              0x80 | ((point >> 12) & 0x3f),
              0x80 | ((point >> 6) & 0x3f),
              0x80 | (point & 0x3f),
            );}
        }
        if (bytes.length) controller.enqueue(new Uint8Array(bytes));
      },
      flush(controller: TransformStreamDefaultController) {
        if (pending !== undefined) {
          controller.enqueue(new Uint8Array([0xef, 0xbf, 0xbd]));
        }
        pending = undefined;
      },
    });
    encoderStreams.set(this, stream);
  }
  get encoding(): string {
    required(encoderStreams, this);
    return "utf-8";
  }
  get readable(): ReadableStream<Uint8Array> {
    return required(encoderStreams, this).readable;
  }
  get writable(): WritableStream<string> {
    return required(encoderStreams, this).writable;
  }
}
