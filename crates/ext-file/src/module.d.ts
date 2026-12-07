// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:file" {
  export type BlobPart = BufferSource | string | Blob;

  export interface BlobPropertyBag {
    type?: string;
    endings?: "transparent" | "native";
  }

  export interface FilePropertyBag extends BlobPropertyBag {
    lastModified?: number;
  }

  export type FormDataEntryValue = File | string;
  export interface File extends Blob {}

  /** Immutable raw binary data container following the W3C File API `Blob` interface. */
  export class Blob {
    /** Creates a new `Blob` from an optional array of parts and property bag. */
    constructor(blobParts?: Iterable<BlobPart>, options?: BlobPropertyBag);
    slice(start?: number, end?: number, contentType?: string): Blob;
    stream(): ReadableStream<Uint8Array>;
    textStream(): ReadableStream<string>;
    arrayBuffer(): Promise<ArrayBuffer>;
    bytes(): Promise<Uint8Array>;
    text(): Promise<string>;
    _bytes(): Uint8Array;
    readonly size: number;
    readonly type: string;
  }

  /** Named file-like `Blob` following the W3C File API `File` interface. */
  export class File {
    /** Creates a new `File` from parts, a file name, and optional metadata. */
    constructor(fileBits: Iterable<BlobPart>, fileName: string, options?: FilePropertyBag);
    /** Last modified timestamp in milliseconds since the Unix epoch. */
    readonly lastModified: number;
    /** Name of the file. */
    readonly name: string;
    /** Relative path when selected from a directory input. */
    readonly webkitRelativePath: string;
  }

  /** Ordered key-value list of form fields and files following the WHATWG `FormData` spec. */
  export class FormData {
    [Symbol.iterator](): IterableIterator<[string, FormDataEntryValue]>;
    /** Creates an empty `FormData` instance. */
    constructor(form?: unknown);
    /** Appends a new entry onto the end of the `FormData` list. */
    append(name: string, value: FormDataEntryValue | Blob, filename?: string): void;
    /** Deletes all entries matching `name`. */
    delete(name: string): void;
    /** Returns the first value matching `name`, or null. */
    get(name: string): FormDataEntryValue | null;
    /** Returns all values matching `name` in insertion order. */
    getAll(name: string): FormDataEntryValue[];
    /** Returns true if at least one entry matches `name`. */
    has(name: string): boolean;
    /** Replaces the first entry matching `name` in place and removes later duplicates, or appends. */
    set(name: string, value: FormDataEntryValue | Blob, filename?: string): void;
    /** Returns an iterator over `[name, value]` pairs in insertion order. */
    entries(): IterableIterator<[string, FormDataEntryValue]>;
    /** Returns an iterator over entry names in insertion order. */
    keys(): IterableIterator<string>;
    /** Returns an iterator over entry values in insertion order. */
    values(): IterableIterator<FormDataEntryValue>;
    /** Calls `callback(value, key, this)` for each entry in insertion order. */
    forEach(callback: (value: FormDataEntryValue, key: string, parent: FormData) => void, thisArg?: unknown): void;
  }
}
