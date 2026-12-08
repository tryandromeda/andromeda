// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// deno-lint-ignore-file no-explicit-any

const consumeArrayBuffer = (globalThis as any).consumeArrayBuffer;
const consumeBlob = (globalThis as any).consumeBlob;
const consumeBytes = (globalThis as any).consumeBytes;
const consumeFormData = (globalThis as any).consumeFormData;
const consumeJson = (globalThis as any).consumeJson;
const consumeText = (globalThis as any).consumeText;
const _InnerBody = (globalThis as any).InnerBody;

const BODY_SYMBOL = Symbol("body");
const CONTENT_TYPE_SYMBOL = Symbol("contentType");
// Marks a raw ReadableStream body (`duplex: "half"`) to be sent as chunked frames
const STREAMING_UPLOAD_SYMBOL = Symbol("streamingUpload");
// Set once a consume method runs, since the stream can't report "disturbed" after releasing its lock
const DISTURBED_SYMBOL = Symbol("bodyDisturbed");

/**
 * The Body mixin provides methods for reading body content.
 * This is implemented by both Request and Response.
 *
 * @see https://fetch.spec.whatwg.org/#body-mixin
 */
interface Body {
  /**
   * A boolean indicating whether the body has been read.
   * @see https://fetch.spec.whatwg.org/#dom-body-bodyused
   */
  readonly bodyUsed: boolean;

  /**
   * Returns a promise that resolves with an ArrayBuffer.
   * @see https://fetch.spec.whatwg.org/#dom-body-arraybuffer
   */
  arrayBuffer(): Promise<ArrayBuffer>;

  /**
   * Returns a promise that resolves with a Blob.
   * @see https://fetch.spec.whatwg.org/#dom-body-blob
   */
  blob(): Promise<Blob>;

  /**
   * Returns a promise that resolves with a Uint8Array.
   * This is a non-standard extension for easier access to raw bytes.
   */
  bytes(): Promise<Uint8Array>;

  /**
   * Returns a promise that resolves with FormData.
   * @see https://fetch.spec.whatwg.org/#dom-body-formdata
   */
  formData(): Promise<FormData>;

  /**
   * Returns a promise that resolves with the result of parsing JSON.
   * @see https://fetch.spec.whatwg.org/#dom-body-json
   */
  json<T = unknown>(): Promise<T>;

  /**
   * Returns a promise that resolves with text.
   * @see https://fetch.spec.whatwg.org/#dom-body-text
   */
  text(): Promise<string>;
}

/**
 * Helper class that implements the Body mixin methods.
 * This can be used by Request and Response to provide body functionality.
 */
class BodyMixin implements Body {
  constructor(body: any, contentType?: string | null) {
    (this as any)[BODY_SYMBOL] = body;
    (this as any)[CONTENT_TYPE_SYMBOL] = contentType || null;
    (this as any)[DISTURBED_SYMBOL] = false;
  }

  /**
   * Checks if the body has been used (consumed or locked).
   * @see https://fetch.spec.whatwg.org/#dom-body-bodyused
   */
  get bodyUsed(): boolean {
    if ((this as any)[DISTURBED_SYMBOL]) {
      return true;
    }
    if (!(this as any)[BODY_SYMBOL]) {
      return false;
    }
    return (this as any)[BODY_SYMBOL].unusable();
  }

  /** Whether this body is null. A null body reads as empty instead of throwing. */
  protected isNullBody(): boolean {
    return !(this as any)[BODY_SYMBOL];
  }

  /**
   * Gets the inner body (for internal use) and marks the body disturbed.
   * Throws if the body was already consumed or is locked.
   */
  protected getBody(): any {
    if (!(this as any)[BODY_SYMBOL]) {
      throw new TypeError("Body is null");
    }
    if ((this as any)[DISTURBED_SYMBOL]) {
      throw new TypeError("Body has already been consumed");
    }
    if ((this as any)[BODY_SYMBOL].unusable()) {
      throw new TypeError("Body is unusable");
    }
    // Mark disturbed up front so a second consume call rejects even before the first resolves
    (this as any)[DISTURBED_SYMBOL] = true;
    return (this as any)[BODY_SYMBOL];
  }

  /**
   * Returns a promise that resolves with an ArrayBuffer.
   */
  async arrayBuffer(): Promise<ArrayBuffer> {
    if (this.isNullBody()) return new ArrayBuffer(0);
    return await consumeArrayBuffer(this.getBody());
  }

  /**
   * Returns a promise that resolves with a Blob.
   */
  async blob(): Promise<Blob> {
    if (this.isNullBody()) {
      return new Blob([], {
        type: (this as any)[CONTENT_TYPE_SYMBOL] || "",
      });
    }
    return await consumeBlob(
      this.getBody(),
      (this as any)[CONTENT_TYPE_SYMBOL],
    );
  }

  /**
   * Returns a promise that resolves with a Uint8Array.
   * @see https://fetch.spec.whatwg.org/#dom-body-bytes
   */
  async bytes(): Promise<Uint8Array> {
    if (this.isNullBody()) return new Uint8Array(0);
    return await consumeBytes(this.getBody());
  }

  /**
   * Returns a promise that resolves with FormData.
   */
  async formData(): Promise<FormData> {
    const contentType = (this as any).headers.get("content-type");
    const body = this.isNullBody() ? { consume: async () => new Uint8Array(0) } : this.getBody();
    return await consumeFormData(body, contentType);
  }

  /**
   * Returns a promise that resolves with the result of parsing JSON.
   */
  async json<T = unknown>(): Promise<T> {
    // A null body parses empty input, so SyntaxError like browsers
    if (this.isNullBody()) return JSON.parse("") as T;
    return await consumeJson(this.getBody()) as Promise<T>;
  }

  /**
   * Returns a promise that resolves with text.
   */
  async text(): Promise<string> {
    if (this.isNullBody()) return "";
    return await consumeText(this.getBody());
  }
}

// Export to globalThis for use in other files
(globalThis as any).BodyMixin = BodyMixin;
(globalThis as any).BODY_SYMBOL = BODY_SYMBOL;
(globalThis as any).CONTENT_TYPE_SYMBOL = CONTENT_TYPE_SYMBOL;
(globalThis as any).STREAMING_UPLOAD_SYMBOL = STREAMING_UPLOAD_SYMBOL;

const cacheBodyApply = Reflect.apply;
const cacheBodyConsume = _InnerBody.prototype.consume;
const cacheBodyUnusable = _InnerBody.prototype.unusable;
(globalThis as any).__andromeda__?.internal_cache_register?.("body", (action: string, value: any) => {
  const inner = value[BODY_SYMBOL];
  const unusable = !!inner && (value[DISTURBED_SYMBOL] || cacheBodyApply(cacheBodyUnusable, inner, []));
  if (action === "state") return { hasBody: !!inner, used: !!unusable };
  return (async () => {
    if (unusable) throw new TypeError("Response body is already used or locked");
    if (!inner) return new ArrayBuffer(0);
    value[DISTURBED_SYMBOL] = true;
    const bytes = await cacheBodyApply(cacheBodyConsume, inner, []);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  })();
});
