// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

for (
  const Constructor of [
    CompressionStream,
    DecompressionStream,
    TextEncoderStream,
    TextDecoderStream,
    ReadableStream,
    ReadableStreamDefaultReader,
    ReadableStreamBYOBReader,
    ReadableStreamDefaultController,
    ReadableByteStreamController,
    ReadableStreamBYOBRequest,
    WritableStream,
    WritableStreamDefaultWriter,
    WritableStreamDefaultController,
    TransformStream,
    TransformStreamDefaultController,
    CountQueuingStrategy,
    ByteLengthQueuingStrategy,
  ]
) {
  for (const key of Reflect.ownKeys(Constructor.prototype)) {
    if (key === "constructor" || key === Symbol.asyncIterator) continue;
    const descriptor = Object.getOwnPropertyDescriptor(
      Constructor.prototype,
      key,
    )!;
    Object.defineProperty(Constructor.prototype, key, {
      ...descriptor,
      enumerable: true,
    });
  }
  Object.defineProperty(Constructor.prototype, Symbol.toStringTag, {
    value: Constructor.name,
    configurable: true,
  });
  Object.defineProperty(globalThis, Constructor.name, {
    value: Constructor,
    writable: true,
    configurable: true,
  });
}
