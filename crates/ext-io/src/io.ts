// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const ERROR_NAMES = [
  "AddrInUse", "AddrNotAvailable", "AlreadyExists", "BadResource",
  "BrokenPipe", "Busy", "ConnectionAborted", "ConnectionRefused",
  "ConnectionReset", "FilesystemLoop", "Http", "Interrupted", "InvalidData",
  "IsADirectory", "NetworkUnreachable", "NotADirectory", "NotCapable",
  "NotConnected", "NotFound", "NotSupported", "PermissionDenied", "TimedOut",
  "UnexpectedEof", "WouldBlock", "WriteZero",
] as const;

type ErrorClass = new (message?: string, options?: ErrorOptions) => Error;

const errors: Record<string, ErrorClass> = {};
for (const name of ERROR_NAMES) {
  const ErrorKind = class extends Error {
    constructor(message?: string, options?: ErrorOptions) {
      super(message, options);
      this.name = name;
    }
  };
  // Its own `name` (`NotFound`, …), for stack traces and `constructor.name`.
  Object.defineProperty(ErrorKind, "name", { value: name });
  errors[name] = ErrorKind;
}

/** "<Kind>: message" (or an Error carrying it) → the matching error class. */
function ioError(error: unknown): Error {
  const text = error instanceof Error ? error.message : String(error);
  const colon = text.indexOf(": ");
  const kind = colon === -1 ? "" : text.slice(0, colon);
  const message = colon === -1 ? text : text.slice(colon + 2);
  if (kind in errors) return new errors[kind](message);
  if (kind === "TypeError") return new TypeError(message);
  if (error instanceof Error) return error;
  return new Error(kind === "Error" ? message : text);
}

/** A Uint8Array over exactly these bytes (the ops take whole arrays). */
function exactBytes(data: Uint8Array): Uint8Array {
  return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ?
    data :
    data.slice();
}

/** Attaches `using` support where the engine has `Symbol.dispose`. */
function disposable(klass: { prototype: { close(): void } }): void {
  const dispose = (Symbol as unknown as { dispose?: symbol }).dispose;
  if (typeof dispose === "symbol") {
    Object.defineProperty(klass.prototype, dispose, {
      value(this: { close(): void }) {
        this.close();
      },
      configurable: true,
      writable: true,
    });
  }
}

export { disposable, errors, exactBytes, ioError };
